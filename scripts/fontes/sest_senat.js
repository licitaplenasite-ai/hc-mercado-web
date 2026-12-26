// Adaptador do E-Compras SEST SENAT (Sistema S do transporte), contrato em scripts/fontes/README.md. Um portal só
// (Paradigma WBC) cobre o SEST e o SENAT nacionais e todas as unidades operacionais ("B 077 - SEST - MARABA/PA");
// entram todas as UFs, como no SEBRAE (o painel e o boletim já filtram pela UF de cada cliente).
//
// De onde vêm os dados (conferido em 30/11/2026; sem robots.txt — /robots.txt cai na página de erro do portal;
// mural público, sem login nem captcha):
//   POST https://compras.sestsenat.org.br/Portal/WebService/Servicos.asmx/PesquisarProcessos
//        { dtoProcesso: { tmpTipoMuralProcesso: 0 (mural), tmpTipoMuralVisao: 999 (em andamento), nCdModulo: 0 (todos), ... } }
//   -> { d: [processo] } com número, edital, unidade (sNmEmpresa), modalidade, objeto, início e fim ("/Date(ms)/").
//   É o mesmo pedido que a página "Mural" faz. O processo abre no mural pelo endereço (linkDoProcesso, abaixo).
const { textoDoHtml } = require("./html_texto");

const BASE = "https://compras.sestsenat.org.br";
const FONTE = { id: "sest_senat", nome: "SEST SENAT — E-Compras (todas as UFs)", portal: "E-Compras SEST SENAT", paginaOficial: `${BASE}/Portal/Mural.aspx` };
const ORGAO = { nome: "SEST SENAT (unidade de cada processo)" };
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

// "/Date(1796040000000)/" (instante UTC) -> "2026-12-01T14:00:00" em Brasília; data vazia do .NET (negativa) -> null.
function dataDotNet(valor) {
  const m = /\/Date\((-?\d+)\)\//.exec(String(valor || ""));
  if (!m || Number(m[1]) <= 0) return null;
  return new Date(Number(m[1]) - 3 * 3600000).toISOString().slice(0, 19);
}

// "B 077 - SEST - MARABA/PA" -> { uf: "PA", municipio: "MARABA" }; sede nacional ("SEST SERVICO SOCIAL ...") -> DF.
function localDaUnidade(nome) {
  const m = /([^-]+?)\s*\/\s*([A-Z]{2})\s*$/.exec(String(nome || ""));
  return m ? { uf: m[2], municipio: m[1].trim() } : { uf: "DF", municipio: "Brasília" };
}

// Auditoria 26/12 (L3): o mural abre o processo direto com ?nCdModulo=X&nCdProcesso=Y, o mesmo endereço que o portal
// monta ao clicar na linha (trListaMuralProcesso_Click); conferido no navegador em 26/12/2026 na Itaipu e na FIEMG.
// Antes o botão levava só ao mural e o cliente tinha de procurar. Sem os dois códigos, fica o mural.
function linkDoProcesso(mural, p) {
  const modulo = Number(p && p.nCdModulo), processo = Number(p && p.nCdProcesso);
  return modulo > 0 && processo > 0 ? `${mural}?nCdModulo=${modulo}&nCdProcesso=${processo}` : mural;
}

function itemDoProcesso(p) {
  const local = localDaUnidade(p.sNmEmpresa);
  // "008/2026", "PG 068/2026", "PE 005/2026".
  const edital = /0*(\d+)\s*\/\s*(\d{4})\s*$/.exec(String(p.sNrEdital || "").trim());
  const modalidade = p.sNmModalidadeTipo || p.sNmModalidade || "";
  const objeto = textoDoHtml(p.sDsObjeto);
  return {
    idExterno: String(p.sNrProcessoDisplay || `ID-${p.nCdProcesso}`).trim(),
    aberto: /andamento/i.test(p.sDsSituacao || ""),
    objeto,
    modalidade,
    numero: edital ? edital[1].padStart(3, "0") : null,
    ano: edital ? Number(edital[2]) : null,
    processo: `${modalidade} ${p.sNrEdital || ""} (processo ${p.sNrProcessoDisplay})`.trim(),
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: dataDotNet(p.tDtInicial),
    encerramento: dataDotNet(p.tDtFinal),
    orgao: { nome: textoDoHtml(p.sNmEmpresa), cnpj: null, uf: local.uf, municipio: local.municipio },
    linkOficial: linkDoProcesso(FONTE.paginaOficial, p),
    versao: `${p.nCdSituacao}|${p.tDtFinal}|${p.bFlRetificado}|${p.nCdAnexo}`,
  };
}

async function listar({ cliente, desdeIso }) {
  const resp = await cliente.json(`${BASE}/Portal/WebService/Servicos.asmx/PesquisarProcessos`, {
    method: "POST",
    body: JSON.stringify(PEDIDO),
    headers: { "Content-Type": "application/json; charset=utf-8", Referer: FONTE.paginaOficial },
  });
  if (!resp || !Array.isArray(resp.d)) throw new Error("SEST SENAT: mural sem lista de processos (a estrutura mudou?)");
  return resp.d.map(itemDoProcesso).filter((i) => (i.publicacao || "") >= desdeIso);
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, dataDotNet, localDaUnidade, itemDoProcesso, linkDoProcesso };
