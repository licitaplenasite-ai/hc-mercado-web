// Adaptador do Portal de Compras da Cemig (plataforma Licitar Digital), contrato em scripts/fontes/README.md.
// A Cemig (holding, Cemig D, Cemig GT, Cemig SIM) compra pela Lei 13.303; a holding não está no PNCP ("Ente não
// cadastrado") e a Cemig D está cadastrada com 0 contratações abertas (consulta de 30/11/2026).
//
// De onde vêm os dados (conferido em 30/11/2026; robots.txt de app2-compras.cemig.com.br: "Disallow:" vazio — tudo
// liberado; pesquisa pública, sem login nem captcha):
//   POST https://api-manager-compras.cemig.com.br/auction-notice/doSearchAuctionNotice
//        { filter: { biddingStageId: 8 (publicado), ... }, offset } -> { data: [processo], meta: { count, limit: 20 } }
//   É o mesmo pedido que a tela https://app2-compras.cemig.com.br/pesquisa faz. Cada processo abre em
//   https://app2-compras.cemig.com.br/processos/<id>. Etapas: 8 publicado, 9 disputa, 10 decisão, 11 contrato.
const { agoraBrasilia } = require("./html_texto");

const BASE_API = "https://api-manager-compras.cemig.com.br";
const BASE_SITE = "https://app2-compras.cemig.com.br";
const FONTE = { id: "cemig", nome: "Cemig — Portal de Compras (Licitar Digital)", portal: "Portal de Compras Cemig", paginaOficial: `${BASE_SITE}/pesquisa` };
const ORGAO = { nome: "CIA ENERGETICA DE MINAS GERAIS - CEMIG", cnpj: "17155730000164", uf: "MG", municipio: "Belo Horizonte" };
const ETAPA_PUBLICADO = 8;
const POR_PAGINA = 20;
// Unidade compradora -> CNPJ (a Cemig SIM fica sem CNPJ: não conferido).
const CNPJ_DA_UNIDADE = { "Cemig Distribuição S/A": "06981180000116", "Cemig Geração e Transm S/A": "06981176000158", "Cia Energética de Minas Gerais": ORGAO.cnpj };

// "2026-12-14T12:30:00.000Z" (UTC) -> "2026-12-14T09:30:00" em Brasília.
const deUtc = (valor) => (valor && !Number.isNaN(Date.parse(valor)) ? new Date(Date.parse(valor) - 3 * 3600000).toISOString().slice(0, 19) : null);

function itemDoProcesso(p, agoraIso) {
  const encerramento = deUtc(p.startDateTimeDispute);
  const unidade = String(p.organizationUnitName || "").trim();
  const objeto = String(p.simpleDescription || "").trim();
  return {
    idExterno: String(p.auctionNumber || `ID-${p.id}`),
    // Etapa "publicado" com disputa ainda por vir; há processos de 2025 parados na etapa 8 com disputa vencida.
    aberto: p.biddingStageId === ETAPA_PUBLICADO && !p.auctionCanceled && !p.auctionFinished && (!encerramento || encerramento >= agoraIso),
    objeto,
    modalidade: "Licitação Cemig (Lei 13.303/2016)",
    processo: `Processo ${p.auctionNumber} (${unidade})`,
    numero: null,
    ano: null,
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: deUtc(p.auctionStartDate) || deUtc(p.dateTimeInsert),
    encerramento,
    orgao: { nome: unidade || ORGAO.nome, cnpj: CNPJ_DA_UNIDADE[unidade] || null, uf: ORGAO.uf, municipio: ORGAO.municipio },
    linkOficial: `${BASE_SITE}/processos/${p.id}`,
    versao: String(p.dateTimeUpdate || p.dateTimeInsert || p.id),
  };
}

async function listar({ cliente, desdeIso, maxPaginas = 5, tempoRestanteMs = () => Infinity, agoraIso = agoraBrasilia() }) {
  const brutos = [];
  for (let pagina = 0; pagina < maxPaginas && tempoRestanteMs() > 20000; pagina++) {
    const corpo = { filter: { search: "", biddingStageId: ETAPA_PUBLICADO, startDate: 0, startDatePublication: 0, isMarketplace: 0 }, offset: brutos.length };
    const resp = await cliente.json(`${BASE_API}/auction-notice/doSearchAuctionNotice`, {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "Content-Type": "application/json", Referer: FONTE.paginaOficial },
    });
    if (!resp || !Array.isArray(resp.data)) throw new Error("Cemig: pesquisa de processos sem lista (a estrutura mudou?)");
    brutos.push(...resp.data);
    if (!resp.data.length || brutos.length >= ((resp.meta && resp.meta.count) || 0) || resp.data.length < POR_PAGINA) break;
  }
  return brutos.map((p) => itemDoProcesso(p, agoraIso)).filter((i) => (i.publicacao || "") >= desdeIso);
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itemDoProcesso, deUtc };
