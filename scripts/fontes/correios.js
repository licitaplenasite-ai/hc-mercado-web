// Adaptador do Portal do Fornecedor dos Correios (editais.correios.com.br), contrato em scripts/fontes/README.md.
// Os Correios estão no PNCP, mas incompletos: 31 contratações abertas lá (consulta de 30/11/2026 ao CNPJ
// 34.028.316/0001-03) contra 219 "Publicada - A ser Aberta" no portal próprio (dispensas eletrônicas, licitações
// Correios 13.303, pregões das superintendências). Os que também estão no PNCP saem pela deduplicação do robô.
//
// De onde vêm os dados (conferido em 30/11/2026; editais.correios.com.br não tem robots.txt — /robots.txt dá 404 —
// e o de www.correios.com.br não bloqueia nada; consulta pública, sem login nem captcha):
//   GET https://editais.correios.com.br/app/consultar/licitacoes/listarProcessos.php
//       ?situacao=8 (Publicada - A ser Aberta)&ordenacao=dt_dou&periodo=dou&paginaAtual=N&...
//   -> HTML com 50 processos por página: objeto, número do edital, publicação, abertura, modalidade, dependência, UF,
//   NUP. É o mesmo pedido que a tela "Consultar Licitações" faz. Pregão e dispensa abrem no Licitações-e (BB).
const { textoDoHtml, decodificar, dataBr, agoraBrasilia } = require("./html_texto");
const { FORA_DO_BRASIL } = require("./comum");

const BASE = "https://editais.correios.com.br/app/consultar/licitacoes";
const FONTE = { id: "correios", nome: "Correios — Portal do Fornecedor (licitações a ser abertas)", portal: "Portal do Fornecedor dos Correios", paginaOficial: `${BASE}/index.php` };
// uf DF: o PNCP grava todas as compras dos Correios na unidade de Brasília (é por ela que o robô busca duplicatas).
const ORGAO = { nome: "EMPRESA BRASILEIRA DE CORREIOS E TELEGRAFOS", cnpj: "34028316000103", uf: "DF", municipio: "Brasília" };
const SITUACAO_A_SER_ABERTA = "8";
// Siglas do portal que não são UF.
const UF_DA_SIGLA = { CS: "DF", BSB: "DF", SPI: "SP", SPM: "SP" };

const campo = (bloco, rotulo) => {
  const m = new RegExp(`${rotulo}:\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>`, "i").exec(bloco);
  return m ? textoDoHtml(m[1]) : "";
};

// Número do edital -> número do PNCP. O PNCP grava "26000429" para o edital "PGE00429/2026" e para "Nº 403/2026";
// "PGE26504/2026" já traz o ano na frente (26 + 504).
// shortcut: regra tirada de 30 pregões do PNCP; se a deduplicação falhar, comparar pelo NUP.
function numeroPncp(edital, ano) {
  const m = /(\d+)\s*\/\s*(\d{4})/.exec(String(edital || ""));
  if (!m) return null;
  const aa = String(ano || m[2]).slice(2);
  const digitos = m[1];
  const resto = digitos.length === 5 && digitos.startsWith(aa) ? digitos.slice(2) : digitos;
  return `${aa}${String(Number(resto)).padStart(6, "0")}`;
}

function itemDoBloco(bloco, agoraIso) {
  const objeto = textoDoHtml((/Objeto:[\s\S]*?<b>([\s\S]*?)<\/b>/i.exec(bloco) || [])[1]);
  const nup = campo(bloco, "NUP").replace(/\D/g, "");
  const edital = campo(bloco, "N[úu]mero Edital");
  if (!objeto || (!nup && !edital)) return null;
  const sigla = campo(bloco, "UF").toUpperCase();
  const encerramento = dataBr(campo(bloco, "Data Abertura"));
  const ano = Number((/\/\s*(\d{4})/.exec(edital) || [])[1]) || null;
  const acaoBb = (/action="(https:\/\/[^"]*licitacoes-e[^"]*)"/i.exec(bloco) || [])[1];
  const modalidade = campo(bloco, "Modalidade");
  return {
    idExterno: nup || edital,
    aberto: !encerramento || encerramento >= agoraIso,
    objeto,
    modalidade,
    processo: `${modalidade} ${edital} (${campo(bloco, "Depend[êe]ncia")}, NUP ${nup})`,
    numero: numeroPncp(edital, ano),
    ano,
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: dataBr(campo(bloco, "Data Publica[çc][ãa]o")),
    encerramento,
    orgao: { ...ORGAO, uf: UF_DA_SIGLA[sigla] || (/^[A-Z]{2}$/.test(sigla) ? sigla : ORGAO.uf), municipio: "" },
    linkOficial: acaoBb ? decodificar(acaoBb) : FONTE.paginaOficial,
    versao: `${edital}|${campo(bloco, "Data Abertura")}`,
  };
}

function itensDaPagina(html, agoraIso = agoraBrasilia()) {
  return String(html).split('<div class="icones">').slice(1).map((b) => itemDoBloco(b, agoraIso)).filter(Boolean);
}

const totalDaPagina = (html) => Number((/Total de Registros:\s*(\d+)/i.exec(html) || [])[1]);

async function listar({ cliente, desdeIso, maxPaginas = 5, tempoRestanteMs = () => Infinity, agoraIso = agoraBrasilia() }) {
  const itens = [];
  for (let pagina = 1; pagina <= maxPaginas && tempoRestanteMs() > 20000; pagina++) {
    // Do Brasil a consulta responde 200; de fora, 302 para outra página (sem a lista). redirect "manual" mostra o 302.
    const html = await cliente.texto(`${BASE}/listarProcessos.php?situacao=${SITUACAO_A_SER_ABERTA}&modalidade=&dependencia=&ordenacao=dt_dou&periodo=dou&nEdital=&dataInicial=&dataFinal=&idProcesso=&paginaAtual=${pagina}&paginaFavoritos=N&parDefault=S`, { redirect: "manual" }).catch((e) => {
      throw /^HTTP 30\d em /.test(e.message) ? new Error(`Correios: ${FORA_DO_BRASIL} — ${e.message}`) : e;
    });
    const total = totalDaPagina(html);
    if (pagina === 1 && Number.isNaN(total)) throw new Error("Correios: lista de licitações sem o total de registros (a estrutura mudou?)");
    const doLote = itensDaPagina(html, agoraIso);
    itens.push(...doLote);
    // Mais nova primeiro: passou da janela, as próximas páginas também passaram.
    if (!doLote.length || itens.length >= total || doLote.some((i) => (i.publicacao || "") < desdeIso)) break;
  }
  return itens.filter((i) => (i.publicacao || "") >= desdeIso);
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itensDaPagina, numeroPncp };
