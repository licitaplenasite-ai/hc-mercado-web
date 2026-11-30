// Adaptador das oportunidades públicas do Petronect (Petrobras, Transpetro, PBio, ANSA), contrato em
// scripts/fontes/README.md. A Petrobras compra pela Lei 13.303 e não está no PNCP ("Ente não cadastrado", consulta
// de 30/11/2026 ao CNPJ 33.000.167/0001-01); a Transpetro está cadastrada mas com 0 contratações abertas.
//
// De onde vêm os dados (conferido em 30/11/2026):
//   O Canal Fornecedor (canalfornecedor.petrobras.com.br, crawl-delay 10) só aponta para a lista pública do Petronect
//   (".../Portal2018/pt/lista_licitacoes_publicadas_ft.html", sem login). Essa página carrega, ao abrir, um JSON único:
//   GET https://www.petronect.com.br/sap/opu/odata/SAP/YPCON_GET_XML_SRV/getXMLSet('01')?$format=json
//   -> { d: { EvXml: "<JSON em texto>" } } com TAB = todas as oportunidades publicadas (~290, ~2,6 MB): número,
//   empresa, objeto, início e fim do prazo de proposta, UFs. Um pedido por rodada; www.petronect.com.br não tem robots.txt.
//   O captcha do Petronect só protege a abertura dos anexos (edital): o adaptador não baixa anexo nem entra no
//   Petronect logado; o link é a própria lista pública.
const { agoraBrasilia } = require("./html_texto");

const BASE = "https://www.petronect.com.br";
const URL_LISTA = `${BASE}/sap/opu/odata/SAP/YPCON_GET_XML_SRV/getXMLSet('01')?$format=json`;
const FONTE = {
  id: "petrobras",
  nome: "Petrobras e Transpetro — oportunidades públicas do Petronect",
  portal: "Petronect (Petrobras)",
  paginaOficial: `${BASE}/irj/go/km/docs/pccshrcontent/Site%20Content%20(Legacy)/Portal2018/pt/lista_licitacoes_publicadas_ft.html`,
};
const ORGAO = { nome: "PETROLEO BRASILEIRO S A PETROBRAS", cnpj: "33000167000101", uf: "RJ", municipio: "Rio de Janeiro" };
// Código de empresa do Petronect -> órgão. PBio e ANSA ficam sem CNPJ (não conferido).
const EMPRESAS = {
  1000: ORGAO,
  905: { nome: "PETROBRAS TRANSPORTE S.A. - TRANSPETRO", cnpj: "02709449000159", uf: "RJ", municipio: "Rio de Janeiro" },
};

// OPPORT_TYPE começa com L (licitação) ou D (dispensa com disputa); o resto (pré-qualificação etc.) é genérico.
function modalidadeDoTipo(tipo) {
  if (/^L/.test(tipo)) return "Licitação Petrobras (Lei 13.303/2016)";
  if (/^D/.test(tipo)) return "Dispensa de licitação com disputa (Petrobras)";
  return "Oportunidade Petronect";
}

const dataHora = (data, hora) => (/^\d{4}-\d{2}-\d{2}$/.test(data || "") && data !== "0000-00-00" ? `${data}T${hora || "00:00:00"}` : null);

function itemDaOportunidade(o, agoraIso) {
  const regioes = Array.isArray(o.REGIONS) ? o.REGIONS : [];
  const empresa = EMPRESAS[o.COMPANY] || { nome: o.COMPANY_DESC || "Petrobras", cnpj: null, uf: "RJ", municipio: "" };
  // shortcut: processo com várias UFs entra só na primeira (o painel filtra por uma UF por linha); duplicar por UF se
  // os clientes pedirem.
  const uf = (regioes[0] && regioes[0].REGION) || empresa.uf;
  const encerramento = dataHora(o.END_DATE, o.END_HOUR);
  const ufs = regioes.map((r) => r.REGION).filter(Boolean);
  const objeto = String(o.DESC_OBJ_CONTRAT || o.OPPORT_DESCR || "").trim();
  return {
    idExterno: String(o.OPPORT_NUM),
    aberto: o.STATUS_DESC === "Publicado" && !!encerramento && encerramento >= agoraIso,
    objeto: ufs.length > 1 ? `${objeto} (UFs: ${ufs.join(", ")})` : objeto,
    modalidade: modalidadeDoTipo(String(o.OPPORT_TYPE || "")),
    processo: `Oportunidade Petronect ${o.OPPORT_NUM}`,
    numero: null,
    ano: null,
    publicacao: dataHora(o.START_DATE, o.START_HOUR) || dataHora(o.POSTING_DATE),
    encerramento,
    orgao: { ...empresa, uf, municipio: uf === empresa.uf ? empresa.municipio : "" },
    linkOficial: FONTE.paginaOficial,
    versao: `${o.STATUS}|${o.END_DATE}|${o.END_HOUR}|${o.SUB_STATUS}`,
  };
}

function oportunidades(resp) {
  const texto = resp && resp.d && resp.d.EvXml;
  const tab = typeof texto === "string" ? JSON.parse(texto).TAB : null;
  if (!Array.isArray(tab)) throw new Error("Petronect: lista de oportunidades sem TAB (a estrutura mudou?)");
  return tab;
}

async function listar({ cliente, desdeIso, agoraIso = agoraBrasilia() }) {
  const tab = oportunidades(await cliente.json(URL_LISTA));
  return tab.map((o) => itemDaOportunidade(o, agoraIso)).filter((i) => (i.publicacao || "") >= desdeIso);
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itemDaOportunidade, oportunidades, modalidadeDoTipo };
