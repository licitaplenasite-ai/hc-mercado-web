// Adaptador do Portal de Compras Eletrônicas da Itaipu Binacional (Paradigma WBC, o mesmo do SEST SENAT), contrato
// em scripts/fontes/README.md. A Itaipu (CNPJ 00.395.988/0001-35) está cadastrada no PNCP, mas com 0 contratações
// abertas (consulta de 30/11/2026): as compras só aparecem no portal próprio.
//
// De onde vêm os dados (conferido em 30/11/2026; compras.itaipu.gov.br não tem robots.txt — /robots.txt cai na página
// de erro; o robots.txt de www.itaipu.gov.br libera tudo; mural público, sem login nem captcha):
//   POST https://compras.itaipu.gov.br/Portal/WebService/Servicos.asmx/PesquisarProcessos
//        { dtoProcesso: { tmpTipoMuralProcesso: 0, tmpTipoMuralVisao: 999 (em andamento), ... } }
//   -> { d: [processo] } (~220, inclusive "Em homologação parcial"). Mesmo pedido da página "Mural".
//   O processo abre no mural pelo endereço ?nCdModulo=X&nCdProcesso=Y (sest_senat.js#linkDoProcesso).
// shortcut: a margem paraguaia publica no mesmo mural, em espanhol; esses processos saem pelo objeto em espanhol
// (ESPANHOL abaixo). Se aparecer campo que diga a margem, trocar o filtro.
const { textoDoHtml, agoraBrasilia } = require("./html_texto");
const { dataDotNet, linkDoProcesso } = require("./sest_senat");

const BASE = "https://compras.itaipu.gov.br";
const FONTE = { id: "itaipu", nome: "Itaipu Binacional — Portal de Compras Eletrônicas", portal: "Compras Itaipu (Paradigma)", paginaOficial: `${BASE}/portal/Mural.aspx` };
const ORGAO = { nome: "ITAIPU BINACIONAL", cnpj: "00395988000135", uf: "PR", municipio: "Foz do Iguaçu" };
const PEDIDO = {
  dtoProcesso: {
    tmpTipoMuralProcesso: 0,
    tmpTipoMuralVisao: 999,
    nCdModulo: 0,
    nCdTipoProcesso: 0,
    dtoPaginacao: { nPaginaDe: 1, nPaginaAte: 500 },
    dtoIdioma: { nCdIdioma: 1 },
  },
};
const ESPANHOL = /\b(adquisici[oó]n|contrataci[oó]n|servicios?|equipos|materiales|suministro|provisi[oó]n)\b/i;

function itemDoProcesso(p, agoraIso) {
  const objeto = textoDoHtml(p.sDsObjeto);
  const encerramento = dataDotNet(p.tDtFinal);
  return {
    idExterno: String(p.sNrProcessoDisplay || p.sNrEdital || `ID-${p.nCdProcesso}`).trim(),
    aberto: /^em andamento$/i.test(String(p.sDsSituacao || "").trim()) && !!encerramento && encerramento >= agoraIso,
    objeto,
    modalidade: textoDoHtml(p.sNmModalidadeTipo) || "Processo de contratação (Itaipu)",
    processo: `${String(p.sNrEdital || "").trim()} (${textoDoHtml(p.sNmEmpresa)})`,
    numero: null,
    ano: null,
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: dataDotNet(p.tDtInicial),
    encerramento,
    orgao: ORGAO,
    linkOficial: linkDoProcesso(FONTE.paginaOficial, p),
    versao: `${p.nCdSituacao}|${p.tDtFinal}|${p.bFlRetificado}|${p.nCdAnexo}`,
  };
}

// Resposta do webservice -> { d: [...] }. Exceção no servidor cai na página "Erro" (HTML, via /Core/erro.aspx).
function lerResposta(texto) {
  if (/^\s*</.test(texto)) {
    const titulo = textoDoHtml((/<title>([\s\S]*?)<\/title>/i.exec(texto) || [])[1]) || "sem título";
    throw new Error(`Itaipu: o mural respondeu uma página HTML ("${titulo}") em vez da lista; ${/^erro$/i.test(titulo) ? "erro interno do portal (Core/erro.aspx)" : "a estrutura mudou?"}`);
  }
  const resp = JSON.parse(texto);
  if (!resp || !Array.isArray(resp.d)) throw new Error("Itaipu: mural sem lista de processos (a estrutura mudou?)");
  return resp;
}

async function listar({ cliente, desdeIso, agoraIso = agoraBrasilia() }) {
  // Igual ao navegador: abre o Mural antes (grava os cookies de idioma e de sessão) e pede JSON como o jQuery da
  // página. Na 1ª rodada no GitHub Actions (30/11) o pedido direto, sem esses passos, recebeu HTML em vez do JSON.
  await cliente.texto(FONTE.paginaOficial);
  const resp = lerResposta(await cliente.texto(`${BASE}/Portal/WebService/Servicos.asmx/PesquisarProcessos`, {
    method: "POST",
    body: JSON.stringify(PEDIDO),
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      Referer: FONTE.paginaOficial,
    },
  }));
  return resp.d
    .filter((p) => !ESPANHOL.test(textoDoHtml(p.sDsObjeto)))
    .map((p) => itemDoProcesso(p, agoraIso))
    .filter((i) => (i.publicacao || "") >= desdeIso);
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itemDoProcesso, lerResposta, ESPANHOL };
