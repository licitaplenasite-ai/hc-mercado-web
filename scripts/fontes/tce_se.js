// Adaptador do SAGRES do TCE-SE: "Editais de Licitações dos Municípios Sergipanos" (contrato em scripts/fontes/README.md).
// Os jurisdicionados de SE (prefeituras, câmaras, fundos, consórcios e também órgãos do Estado) enviam o edital ao
// TCE-SE em até 24 h da publicação; o relatório público lista os de sessão inaugural ainda por vir.
//
// De onde vêm os dados (conferido em 26/12/2026):
//   robots.txt de www.tce.se.gov.br proíbe só /_layouts/ e as listas de notícias; sem login nem captcha.
//   GET https://www.tce.se.gov.br/VisualizadorRelatorios/EditaisLicitacoes.aspx (SSRS ReportViewer, página única,
//   108 editais em 26/12): o primeiro GET já traz a tabela renderizada no servidor. Uma linha COLSPAN=5 com a
//   unidade gestora abre cada grupo; depois, por edital: Número/Ano, Modalidade, Objeto, Data de Publicação, Data
//   de Sessão Inaugural e o link "Download do Edital" (https://www.tce.se.gov.br/ReportsViewPDF/ViewLicitacao.aspx?id=N,
//   PDF do edital). Sem CNPJ e sem hora da sessão. Responde de fora do Brasil (check-host.net, EUA/Alemanha: 200).
//   A API de dados abertos do TCE-SE (/visualizadorRelatorios/swagger) só tem contratos.
// Deduplicação: o relatório não informa CNPJ; listar() cruza com o PNCP de SE já gravado (tc_pncp.js) e devolve a
// duplicata com aberto=false.
const { textoDoHtml, dataBr, agoraBrasilia } = require("./html_texto");
const { linhasPncpDaUf, marcarDuplicadosPncp } = require("./tc_pncp");

const BASE = "https://www.tce.se.gov.br";
const URL_LISTA = `${BASE}/VisualizadorRelatorios/EditaisLicitacoes.aspx`;
const FONTE = {
  id: "tce_se",
  nome: "TCE-SE — Editais de licitações dos municípios sergipanos (SAGRES)",
  portal: "SAGRES do TCE-SE",
  paginaOficial: URL_LISTA,
};
const ORGAO = { nome: "Jurisdicionados de Sergipe (SAGRES do TCE-SE)", cnpj: null, uf: "SE", municipio: "" };

// Sessão sem hora no relatório fica só a data ("2026-12-28"): o painel e o boletim a tratam como "até o fim do dia"
// (instantePrazo do painel.html), em vez de inventar 00:00.
const diaOuDataHora = (txt) => {
  const d = dataBr(txt);
  return d && !/\d{1,2}[:h]\d{2}/.test(String(txt)) ? d.slice(0, 10) : d;
};

// Página do relatório -> [{ id, unidade, numero, modalidade, objeto, publicacao, sessao }].
function lerListagem(html) {
  const ini = html.search(/Editais de Licita(?:&#231;|ç)(?:&#245;|õ)es dos Munic/i);
  if (ini < 0) throw new Error("TCE-SE: o relatório veio sem a tabela de editais (a estrutura mudou?)");
  const linhas = [];
  let unidade = "";
  let celulas = [];
  for (const m of html.slice(ini).matchAll(/<TD([^>]*)>((?:(?!<TD|<\/TD>)[\s\S])*)<\/TD>/gi)) {
    const id = /ViewLicitacao\.aspx\?id=(\d+)/i.exec(m[2]);
    if (id) {
      // Célula vazia fica na posição (sem modalidade, sem sessão...); sem as 5 a linha mudou de forma e é pulada.
      if (celulas.length < 5) console.log(`[tce_se] Edital ${id[1]} com ${celulas.length} células antes do link (esperado 5); pulado.`);
      else {
        const [numero, modalidade, objeto, publicacao, sessao] = celulas.slice(-5);
        linhas.push({ id: id[1], unidade, numero, modalidade, objeto, publicacao: dataBr(publicacao), sessao: diaOuDataHora(sessao) });
      }
      celulas = [];
      continue;
    }
    const txt = textoDoHtml(m[2]);
    if (/COLSPAN="?5/i.test(m[1])) { if (txt) { unidade = txt; celulas = []; } } else celulas.push(txt);
  }
  return linhas;
}

function itemDaLinha(l, hojeIso = agoraBrasilia().slice(0, 10)) {
  const ano = /\/(\d{4})$/.exec(l.numero || "");
  return {
    idExterno: l.id,
    aberto: !l.sessao || l.sessao.slice(0, 10) >= hojeIso,
    objeto: l.objeto,
    modalidade: l.modalidade || null,
    processo: l.numero,
    numero: l.numero,
    ano: ano ? Number(ano[1]) : null,
    publicacao: l.publicacao,
    encerramento: l.sessao,
    srp: /registro\s+de\s+pre[cç]o/i.test(l.objeto || ""),
    orgao: { nome: l.unidade, cnpj: null, uf: "SE", municipio: "" },
    linkOficial: URL_LISTA,
    linkEdital: `${BASE}/ReportsViewPDF/ViewLicitacao.aspx?id=${l.id}`,
    versao: `${l.publicacao}|${l.sessao}`,
  };
}

async function listar({ cliente, hojeIso = agoraBrasilia().slice(0, 10), linhasPncp }) {
  const itens = lerListagem(await cliente.texto(URL_LISTA)).map((l) => itemDaLinha(l, hojeIso));
  return marcarDuplicadosPncp(itens, linhasPncp === undefined ? await linhasPncpDaUf("SE") : linhasPncp);
}

// Tudo vem da listagem; o PDF do edital fica só como link.
const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, lerListagem, itemDaLinha, URL_LISTA };
