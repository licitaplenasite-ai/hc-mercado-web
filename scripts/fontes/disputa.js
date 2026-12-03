// Onde a disputa acontece, para avisos lidos em diário oficial (pedido do dono, 03/12/2026: "o cliente tem de ir
// sempre para a página onde a licitação acontece"). O diário só traz o texto da publicação; aqui:
//   1. camposDisputa: do texto, o portal citado (Licitanet, BLL, BNC, Portal de Compras Públicas, Compras.gov...),
//      o link do processo/portal, o CNPJ do órgão e "número/ano";
//   2. vincularLinhas: a mesma compra no PNCP (busca pública por "número/ano" na UF, conferida por município ou
//      CNPJ + número + ano + família da modalidade). Achou: o aviso ganha o número de controle do PNCP (itens,
//      arquivos e link no painel) e o link do processo no portal que o próprio órgão cadastrou no PNCP;
//   3. aplicarDisputa: grava no dado portal, link_disputa, numero e o linkSistemaOrigem final (ordem em
//      portal-origem.js#destinoDisputa), que o painel, o CRM e o boletim por e-mail já leem.
// Quem usa: coletar_diarios_am.js (e o dos municipais), coletar_diarios_oficiais.js e backfill_diarios_disputa.js.
const PortalOrigem = require("../../portal-origem");
const { extrairLinks, normalizar, familia } = require("./diario_extracao");
const { mascararCpf } = require("./comum");

const MAX_TEXTO_DIARIO = 6000;
const BUSCA_PNCP = "https://pncp.gov.br/api/search/";
const DETALHE_PNCP = "https://pncp.gov.br/api/consulta/v1/orgaos";

// CNPJ com os dígitos verificadores certos (o texto do diário também traz CNPJ de empresa contratada; o primeiro
// válido do aviso costuma ser o do órgão, que abre o texto).
function cnpjValido(d) {
  if (!/^\d{14}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const dv = (base) => {
    let soma = 0;
    for (let i = 0, peso = base.length - 7; i < base.length; i++, peso = peso === 2 ? 9 : peso - 1) soma += Number(base[i]) * peso;
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(d.slice(0, 12)) === Number(d[12]) && dv(d.slice(0, 13)) === Number(d[13]);
}
function cnpjNoTexto(texto) {
  for (const m of String(texto ?? "").matchAll(/(?<!\d)(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})(?!\d)/g)) {
    const d = m[1].replace(/\D/g, "");
    if (cnpjValido(d)) return d;
  }
  return null;
}

// Só a página inicial de um site ("https://www.licitanet.com.br"): serve de portal, não de processo.
const ehPaginaInicial = (url) => {
  try {
    const u = new URL(url);
    return (u.pathname === "/" || u.pathname === "") && !u.search;
  } catch {
    return true;
  }
};

// Texto do aviso -> { portal, link_disputa, cnpjOrgao, uasg }. O link vale se for do portal citado ou de um portal conhecido.
function camposDisputa(texto) {
  const t = String(texto ?? "");
  const { urlDisputa } = extrairLinks(t);
  const portal = PortalOrigem.portalNoTexto(t) || (urlDisputa && PortalOrigem.portalNoTexto(urlDisputa)) || null;
  const uasg = /\bUASG\s*(?:n[º°o.]*)?\s*:?\s*(\d{5,6})\b/i.exec(t);
  return { portal, link_disputa: PortalOrigem.linkDisputa(urlDisputa), cnpjOrgao: cnpjNoTexto(t), uasg: uasg ? uasg[1] : null };
}

// dado (formato de comum.js#paraLinha) + texto do aviso -> dado novo com portal, link_disputa, numero, texto do
// diário e o linkSistemaOrigem/usuarioNome que o resto do sistema usa. Não muda o vínculo com o PNCP já feito.
function aplicarDisputa(dado, texto) {
  const c = camposDisputa(texto);
  const portal = c.portal || dado.portal || null;
  const novo = {
    ...dado,
    portal,
    link_disputa: c.link_disputa || dado.link_disputa || null,
    numero: dado.numeroCompra && dado.anoCompra ? `${dado.numeroCompra}/${dado.anoCompra}` : dado.numero || null,
    cnpjOrgao: dado.cnpjOrgao || c.cnpjOrgao,
    // UASG do Compras.gov: monta o link da compra no Compras.gov (portal-origem.js#buscaComprasGov).
    codigoUnidade: dado.codigoUnidade || c.uasg,
    textoDiario: texto ? mascararCpf(String(texto)).slice(0, MAX_TEXTO_DIARIO) : dado.textoDiario || null,
    // O selo "Portal:" do cartão era o nome do diário; agora é o portal da disputa (ou nada, se o aviso não diz).
    usuarioNome: portal,
  };
  return { ...novo, linkSistemaOrigem: PortalOrigem.destinoDisputa(novo).url };
}

// ---------- Ligação com o PNCP ----------

const digitos = (v) => Number((String(v ?? "").split("/")[0].match(/\d+/g) || []).join("")) || null;
const ehCamara = (nome) => /\bcamara\b/.test(normalizar(nome));

// Item da busca do PNCP é a mesma compra do aviso? Mesma UF e ano, mesmo número, mesmo órgão (CNPJ, ou município e
// Câmara x Prefeitura) e, quando os dois dizem, a mesma família de modalidade.
function casaComPncp(alvo, item) {
  if (!item || item.cancelado || item.uf !== alvo.uf || Number(item.ano) !== Number(alvo.ano)) return false;
  if (digitos(item.numero) !== digitos(alvo.numero)) return false;
  if (alvo.cnpj) {
    if (item.orgao_cnpj !== alvo.cnpj) return false;
  } else if (!alvo.municipio || normalizar(item.municipio_nome) !== normalizar(alvo.municipio) || ehCamara(item.orgao_nome) !== ehCamara(alvo.orgao)) return false;
  const [fa, fi] = [familia(alvo.modalidade || ""), familia(item.modalidade_licitacao_nome || "")];
  return !alvo.modalidade || !item.modalidade_licitacao_nome || fa === fi;
}

// Uma compra do PNCP para o aviso, ou null (nenhuma ou mais de uma candidata: na dúvida, não liga).
// json(url) -> objeto (o cliente educado de comum.js). Pesquisa "40/2026" e "040/2026": o PNCP guarda como o órgão digitou.
async function acharNoPncp(alvo, json) {
  const n = digitos(alvo.numero);
  if (!n || !alvo.ano || !alvo.uf || (!alvo.cnpj && !alvo.municipio)) return null;
  const achados = new Map();
  for (const q of [...new Set([`${n}/${alvo.ano}`, `${String(n).padStart(3, "0")}/${alvo.ano}`])]) {
    const p = new URLSearchParams({ q, tipos_documento: "edital", ordenacao: "-data", pagina: "1", tam_pagina: "50", status: "todos", ufs: alvo.uf });
    const resp = await json(`${BUSCA_PNCP}?${p}`);
    for (const item of (resp && resp.items) || []) if (casaComPncp(alvo, item)) achados.set(item.numero_controle_pncp, item);
  }
  return achados.size === 1 ? [...achados.values()][0] : null;
}

// Linhas (de comum.js#paraLinha) -> as mesmas linhas, com vínculo ao PNCP quando achado. Orçamento: até max
// buscas e enquanto houver tempo; falha de rede numa linha não para as outras (a próxima rodada tenta de novo).
async function vincularLinhas(linhas, { cliente, max = 80, tempoRestanteMs = () => Infinity }) {
  let buscas = 0;
  let ligadas = 0;
  const saida = [];
  for (const linha of linhas) {
    const d = linha.dado;
    if (d.numeroControlePncpVinculado || buscas >= max || tempoRestanteMs() < 60000) { saida.push(linha); continue; }
    buscas += 1;
    try {
      const item = await acharNoPncp({ uf: d.uf, municipio: d.municipio, orgao: d.orgao, cnpj: d.cnpjOrgao, modalidade: d.modalidadeNome, numero: d.numeroCompra, ano: d.anoCompra }, cliente.json);
      if (!item) { saida.push(linha); continue; }
      const compra = await cliente.json(`${DETALHE_PNCP}/${item.orgao_cnpj}/compras/${item.ano}/${item.numero_sequencial}`).catch(() => ({}));
      saida.push({ ...linha, dado: ligarAoPncp(d, item, compra) });
      ligadas += 1;
    } catch (e) {
      console.log(`[disputa] PNCP sem resposta para ${linha.chave} (${e.message}); fica sem vínculo.`);
      saida.push(linha);
    }
  }
  return { linhas: saida, buscas, ligadas };
}

// Achado no PNCP: controle, CNPJ, link do processo no portal (cadastrado pelo órgão) e o que faltava no aviso.
function ligarAoPncp(dado, item, compra = {}) {
  const linkPortal = PortalOrigem.linkDisputa(compra.linkSistemaOrigem);
  const link = dado.link_disputa && !ehPaginaInicial(dado.link_disputa) ? dado.link_disputa : linkPortal || dado.link_disputa || null;
  const portal = dado.portal || PortalOrigem.nomePortal(compra.usuarioNome || item.usuario_nome) || null;
  const novo = {
    ...dado,
    numeroControlePncpVinculado: item.numero_controle_pncp,
    cnpjOrgao: dado.cnpjOrgao || item.orgao_cnpj,
    portal,
    usuarioNome: portal,
    link_disputa: link,
    valorTotalEstimado: dado.valorTotalEstimado || (typeof item.valor_total_estimado === "number" ? item.valor_total_estimado : null),
  };
  return { ...novo, linkSistemaOrigem: PortalOrigem.destinoDisputa(novo).url };
}

module.exports = { cnpjNoTexto, camposDisputa, aplicarDisputa, casaComPncp, acharNoPncp, vincularLinhas, ligarAoPncp };
