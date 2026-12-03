// Onde a disputa acontece, para avisos lidos em diário oficial (pedido do dono, 03/12/2026: "o cliente tem de ir
// sempre para a página onde a licitação acontece"). O diário só traz o texto da publicação; aqui:
//   1. camposDisputa: do texto, o portal citado (Licitanet, BLL, BNC, Portal de Compras Públicas, Compras.gov...),
//      o link do processo/portal, o CNPJ do órgão, a UASG e "número/ano";
//   2. vincularLinhas: a mesma compra no PNCP (busca pública por "número/ano" na UF, conferida por casaComPncp).
//      Achou: o aviso ganha o número de controle do PNCP (itens, arquivos e link no painel) e o link do processo
//      no portal que o próprio órgão cadastrou no PNCP;
//   3. aplicarDisputa: grava no dado portal, link_disputa, numero e o linkSistemaOrigem final (ordem em
//      portal-origem.js#destinoDisputa), que o painel, o CRM e o boletim por e-mail já leem.
// Vínculo errado é pior que vínculo nenhum: mostra os dados de outro edital e faz o robô apagar o aviso verdadeiro
// (ele sai quando "a compra ligada" entra na tabela). Por isso casaComPncp só liga com tudo conferido.
// Quem usa: coletar_diarios_am.js (e o dos municipais), coletar_diarios_oficiais.js e backfill_diarios_disputa.js.
const PortalOrigem = require("../../portal-origem");
const { extrairLinks, normalizar, familia } = require("./diario_extracao");
const { mascararCpf } = require("./comum");

const MAX_TEXTO_DIARIO = 6000;
const BUSCA_PNCP = "https://pncp.gov.br/api/search/";
const DETALHE_PNCP = "https://pncp.gov.br/api/consulta/v1/orgaos";
// Versão da regra de casaComPncp gravada com o vínculo (dado.vinculoRegra): vínculo de regra antiga não apaga aviso.
const REGRA_VINCULO = 2;
// Teto por aviso (busca + detalhe, com as novas tentativas do cliente): um PNCP lento não come a rodada.
const LIMITE_POR_AVISO_MS = 60000;

// CNPJ com os dígitos verificadores certos.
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
// O aviso também cita o CNPJ da empresa contratada/vencedora: só vale o que vem logo depois de palavra de órgão
// ("Prefeitura...", "Município de X, inscrito no CNPJ") e sem palavra de empresa no meio.
const PERTO_ORGAO = /(prefeitura|municipio|camara|fundo|secretaria|orgao|contratante|autarquia|consorcio|instituto|fundacao|governo|estado)/;
const PERTO_EMPRESA = /(contratad|empresa|vencedor|fornecedor|adjudicatari|licitante|detentor)/;
function cnpjNoTexto(texto) {
  const t = String(texto ?? "");
  for (const m of t.matchAll(/(?<!\d)(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})(?!\d)/g)) {
    const d = m[1].replace(/\D/g, "");
    const antes = normalizar(t.slice(Math.max(0, m.index - 90), m.index));
    if (cnpjValido(d) && PERTO_ORGAO.test(antes) && !PERTO_EMPRESA.test(antes)) return d;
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
// diário e o linkSistemaOrigem/usuarioNome que o resto do sistema usa. Não muda o vínculo com o PNCP já feito, e o
// link do processo já achado (dado.link_disputa que não é página inicial) não volta para a página inicial citada.
function aplicarDisputa(dado, texto) {
  const c = camposDisputa(texto);
  const portal = c.portal || dado.portal || null;
  const linkGuardado = dado.link_disputa && !ehPaginaInicial(dado.link_disputa) ? dado.link_disputa : null;
  const novo = {
    ...dado,
    portal,
    link_disputa: linkGuardado || c.link_disputa || dado.link_disputa || null,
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
// "040" = "40"; "40-A", "4.0" e "RDL 040" são outros números (sufixo e prefixo contam).
const numeroNormal = (v) => String(v ?? "").split("/")[0].toUpperCase().replace(/\s+/g, "").replace(/^0+(?=\d)/, "") || null;
const soLetras = (v) => normalizar(v).replace(/[^a-z0-9]+/g, " ").trim();
const semZeros = (v) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");

// Quem é o órgão: a prefeitura do município ("Município de X", "Prefeitura Municipal de X"), a câmara, ou outro
// (fundo, secretaria, autarquia...), que só casa com o mesmo nome.
function tipoOrgao(nome, municipio) {
  const n = soLetras(nome);
  const m = soLetras(municipio);
  if (/\bcamara\b/.test(n)) return "camara";
  if (m && new RegExp(`^(?:prefeitura(?: municipal)?|municipio) d[aeo]s? ${m}(?: [a-z]{2})?$`).test(n)) return "prefeitura";
  return "outro";
}

// Item da busca do PNCP é a mesma compra do aviso? Tudo tem de bater; faltou dado de um lado, não casa.
//   número (texto normalizado) e ano; modalidade presente e da mesma família nos dois;
//   federal: mesma UASG; demais: mesma UF, esfera e município, e órgão compatível (CNPJ igual, ou prefeitura com
//   prefeitura, câmara com câmara, outro órgão só com o mesmo nome).
function casaComPncp(alvo, item) {
  if (!alvo || !item || item.cancelado || !alvo.numero || !alvo.ano) return false;
  if (Number(item.ano) !== Number(alvo.ano) || numeroNormal(item.numero) !== numeroNormal(alvo.numero)) return false;
  if (!alvo.modalidade || !item.modalidade_licitacao_nome || familia(alvo.modalidade) !== familia(item.modalidade_licitacao_nome)) return false;
  if (alvo.uasg || alvo.esfera === "F") return Boolean(alvo.uasg) && semZeros(item.unidade_codigo) === semZeros(alvo.uasg);
  return mesmoOrgao(alvo, item);
}

// Não federal: mesma UF, esfera e município; CNPJ igual, ou prefeitura/câmara do mesmo tipo, ou outro órgão de mesmo nome.
function mesmoOrgao(alvo, item) {
  if (!alvo.esfera || item.esfera_id !== alvo.esfera || item.uf !== alvo.uf) return false;
  if (!alvo.municipio || soLetras(item.municipio_nome) !== soLetras(alvo.municipio)) return false;
  if (alvo.cnpj) return item.orgao_cnpj === alvo.cnpj;
  const tipo = tipoOrgao(alvo.orgao, alvo.municipio);
  if (tipo !== tipoOrgao(item.orgao_nome, item.municipio_nome)) return false;
  return tipo !== "outro" || soLetras(alvo.orgao) === soLetras(item.orgao_nome);
}

// dado do aviso -> alvo de casaComPncp. Esfera: a do diário; prefeitura e câmara são municipais mesmo sem ela.
// cnpjOrgao só vale se veio do texto (o copiado do PNCP no vínculo não serve para conferir o próprio vínculo).
function alvoDoDado(d) {
  const tipo = tipoOrgao(d.orgao, d.municipio);
  return {
    uf: d.uf, municipio: d.municipio, orgao: d.orgao, cnpj: d.cnpjOrgao && d.cnpjOrgao !== d.cnpjOrgaoPncp ? d.cnpjOrgao : null,
    esfera: d.esferaId || (tipo !== "outro" ? "M" : null), uasg: d.codigoUnidade || null,
    modalidade: d.modalidadeNome, numero: d.numeroCompra, ano: d.anoCompra,
  };
}

// Linha do PNCP na tabela oportunidades_abertas (dado do robô do PNCP) -> mesmo formato do item da busca.
const itemDaLinhaPncp = (controle, d = {}) => ({
  numero_controle_pncp: controle, orgao_cnpj: String(controle || "").slice(0, 14), orgao_nome: d.orgao, municipio_nome: d.municipio,
  uf: d.uf, esfera_id: d.esferaId, unidade_codigo: d.codigoUnidade, modalidade_licitacao_nome: d.modalidadeNome, numero: d.numeroCompra, ano: d.anoCompra,
});

// O aviso pode sair da tabela porque a compra ligada entrou nela? Só com vínculo da regra atual e conferido de novo.
function vinculoAindaValido(dadoAviso, controle, dadoPncp) {
  return dadoAviso.vinculoRegra === REGRA_VINCULO && dadoAviso.numeroControlePncpVinculado === controle && casaComPncp(alvoDoDado(dadoAviso), itemDaLinhaPncp(controle, dadoPncp));
}

// Uma compra do PNCP para o aviso, ou null (nenhuma ou mais de uma candidata: na dúvida, não liga).
// json(url) -> objeto (o cliente educado de comum.js). Pesquisa "40/2026" e "040/2026": o PNCP guarda como o órgão
// digitou. O campo "numero" do resultado é o número da compra ("040", "RDL 040"; conferido na busca de 03/12/2026).
async function acharNoPncp(alvo, json) {
  const n = digitos(alvo.numero);
  if (!n || !alvo.ano || !alvo.uf) return null;
  const achados = new Map();
  for (const q of [...new Set([`${n}/${alvo.ano}`, `${String(n).padStart(3, "0")}/${alvo.ano}`])]) {
    const p = new URLSearchParams({ q, tipos_documento: "edital", ordenacao: "-data", pagina: "1", tam_pagina: "50", status: "todos", ufs: alvo.uf });
    const resp = await json(`${BUSCA_PNCP}?${p}`);
    for (const item of (resp && resp.items) || []) if (casaComPncp(alvo, item)) achados.set(item.numero_controle_pncp, item);
  }
  return achados.size === 1 ? [...achados.values()][0] : null;
}

function comTeto(promessa, ms) {
  let relogio;
  const teto = new Promise((_, falha) => { relogio = setTimeout(() => falha(new Error(`passou de ${ms / 1000} s`)), ms); });
  return Promise.race([promessa, teto]).finally(() => clearTimeout(relogio));
}

// Busca + detalhe de um aviso -> dado ligado, ou null.
async function ligarUm(d, cliente) {
  const item = await acharNoPncp(alvoDoDado(d), cliente.json);
  if (!item) return null;
  const compra = await cliente.json(`${DETALHE_PNCP}/${item.orgao_cnpj}/compras/${item.ano}/${item.numero_sequencial}`).catch(() => ({}));
  return ligarAoPncp(d, item, compra);
}

// Linhas (de comum.js#paraLinha) -> as mesmas linhas, com vínculo ao PNCP quando achado. Orçamento: até max
// buscas, teto por aviso e enquanto houver tempo; falha de rede numa linha não para as outras.
// Vínculo de regra antiga é refeito (pode ter sido feito sem as conferências de hoje).
async function vincularLinhas(linhas, { cliente, max = 80, tempoRestanteMs = () => Infinity, limitePorAvisoMs = LIMITE_POR_AVISO_MS }) {
  let buscas = 0;
  let ligadas = 0;
  const saida = [];
  for (const linha of linhas) {
    const atual = linha.dado;
    const valido = atual.numeroControlePncpVinculado && atual.vinculoRegra === REGRA_VINCULO;
    const d = valido || !atual.numeroControlePncpVinculado ? atual : semVinculo(atual);
    if (valido || buscas >= max || tempoRestanteMs() < 60000) { saida.push({ ...linha, dado: d }); continue; }
    buscas += 1;
    try {
      const ligado = await comTeto(ligarUm(d, cliente), limitePorAvisoMs);
      saida.push({ ...linha, dado: ligado || d });
      if (ligado) ligadas += 1;
    } catch (e) {
      console.log(`[disputa] PNCP sem resposta para ${linha.chave} (${e.message}); fica sem vínculo.`);
      saida.push({ ...linha, dado: d });
    }
  }
  return { linhas: saida, buscas, ligadas };
}

function semVinculo(d) {
  const resto = { ...d, cnpjOrgao: d.cnpjOrgao && d.cnpjOrgao === d.cnpjOrgaoPncp ? null : d.cnpjOrgao };
  for (const campo of ["numeroControlePncpVinculado", "vinculoRegra", "cnpjOrgaoPncp"]) delete resto[campo];
  return resto;
}

// Achado no PNCP: controle, link do processo no portal (cadastrado pelo órgão) e o que faltava no aviso.
function ligarAoPncp(dado, item, compra = {}) {
  const linkPortal = PortalOrigem.linkDisputa(compra.linkSistemaOrigem);
  const link = dado.link_disputa && !ehPaginaInicial(dado.link_disputa) ? dado.link_disputa : linkPortal || dado.link_disputa || null;
  const portal = dado.portal || PortalOrigem.nomePortal(compra.usuarioNome || item.usuario_nome) || null;
  const novo = {
    ...dado,
    numeroControlePncpVinculado: item.numero_controle_pncp,
    vinculoRegra: REGRA_VINCULO,
    cnpjOrgaoPncp: item.orgao_cnpj,
    portal,
    usuarioNome: portal,
    link_disputa: link,
    valorTotalEstimado: dado.valorTotalEstimado || (typeof item.valor_total_estimado === "number" ? item.valor_total_estimado : null),
  };
  return { ...novo, linkSistemaOrigem: PortalOrigem.destinoDisputa(novo).url };
}

module.exports = { REGRA_VINCULO, cnpjNoTexto, camposDisputa, aplicarDisputa, casaComPncp, tipoOrgao, alvoDoDado, itemDaLinhaPncp, vinculoAindaValido, acharNoPncp, vincularLinhas, ligarAoPncp };
