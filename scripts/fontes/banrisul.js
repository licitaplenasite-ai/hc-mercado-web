// Adaptador das licitações do Banrisul no Pregão Online Banrisul (portal da Procergs), contrato em
// scripts/fontes/README.md. O Banrisul compra pela Lei 13.303 e não está no PNCP ("Ente não cadastrado", consulta de
// 30/11/2026 ao CNPJ 92.702.067/0001-96).
//
// De onde vêm os dados (conferido em 30/11/2026; robots.txt de pregaobanrisul.com.br: "Allow: /", só bloqueia
// credenciamento e /egov2/; busca pública, sem login nem captcha):
//   POST https://pregaobanrisul.com.br/editais/pesquisa.json   (formulário; é o que a tela /editais/pesquisar faz)
//        tradeOffice=9807 (central de compras do Banrisul), publicationStartDate/EndDate (dd/mm/aaaa, até 12 meses),
//        start/length (o portal devolve 10 por vez) -> { iTotalRecords, data: [edital] }
//   Cada edital abre em https://pregaobanrisul.com.br/editais/<simplifiedIssuanceNumber>/<id>.
//   O portal atende outras centrais do RS (prefeituras, hospitais...): só a do Banrisul entra aqui.
// shortcut: subsidiárias (Banrisul Armazéns, Consórcios, Corretora, Vero) têm centrais próprias e ficam de fora;
// somar os ids em CENTRAIS se os clientes pedirem.
const { agoraBrasilia } = require("./html_texto");

const BASE = "https://pregaobanrisul.com.br";
const FONTE = { id: "banrisul", nome: "Banrisul — Pregão Online Banrisul", portal: "Pregão Online Banrisul", paginaOficial: `${BASE}/editais/pesquisar` };
const ORGAO = { nome: "BANCO DO ESTADO DO RIO GRANDE DO SUL S.A. - BANRISUL", cnpj: "92702067000196", uf: "RS", municipio: "Porto Alegre" };
const CENTRAL_BANRISUL = "9807";
const MAX_REGISTROS = 500;

const br = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

// "0000336/2026" -> { numero: "336", ano: 2026 }.
function numeroDoEdital(txt) {
  const m = /0*(\d+)\s*\/\s*(\d{4})/.exec(String(txt || ""));
  return m ? { numero: m[1], ano: Number(m[2]) } : null;
}

function itemDoEdital(e, agoraIso) {
  const num = numeroDoEdital(e.issuanceNumber);
  const encerramento = /^\d{4}-\d{2}-\d{2}T/.test(e.startDate || "") ? String(e.startDate).slice(0, 19) : null;
  const objeto = String(e.description || "").trim();
  return {
    idExterno: String(e.simplifiedIssuanceNumber || `ID-${e.id}`),
    // A busca não traz a situação: aberto = sessão ainda por vir (a lista é por período de publicação).
    aberto: !!encerramento && encerramento >= agoraIso,
    objeto,
    modalidade: e.biddingTypeName || "Licitação 13.303/16 Eletrônica",
    processo: `Edital ${e.issuanceNumber} (processo ${e.processNumber})`,
    numero: num ? num.numero : null,
    ano: num ? num.ano : null,
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: /^\d{4}-\d{2}-\d{2}T/.test(e.publishDate || "") ? String(e.publishDate).slice(0, 19) : null,
    encerramento,
    orgao: ORGAO,
    linkOficial: `${BASE}/editais/${e.simplifiedIssuanceNumber}/${e.id}`,
    versao: `${e.startDate}|${e.publishDate}`,
  };
}

async function listar({ cliente, desdeIso, tempoRestanteMs = () => Infinity, agoraIso = agoraBrasilia() }) {
  const brutos = [];
  let total = Infinity;
  while (brutos.length < Math.min(total, MAX_REGISTROS) && tempoRestanteMs() > 20000) {
    const resp = await cliente.postForm(`${BASE}/editais/pesquisa.json`, {
      draw: "1",
      start: String(brutos.length),
      length: "100",
      tradeOffice: CENTRAL_BANRISUL,
      publicationStartDate: br(desdeIso),
      publicationEndDate: br(agoraIso),
    }, { "X-Requested-With": "XMLHttpRequest", Referer: FONTE.paginaOficial });
    if (!resp || !Array.isArray(resp.data)) throw new Error("Banrisul: pesquisa de editais sem lista (a estrutura mudou?)");
    if (!resp.data.length) break;
    brutos.push(...resp.data);
    total = Number(resp.iTotalRecords) || brutos.length;
  }
  return brutos.filter((e) => /BANRISUL/i.test(e.tradeOffice || "")).map((e) => itemDoEdital(e, agoraIso));
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itemDoEdital, numeroDoEdital };
