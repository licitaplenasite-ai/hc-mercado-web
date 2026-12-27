// Adaptadores dos portais de compras Paradigma WBC do Sistema Indústria (SESI, SENAI, IEL e federação de cada
// estado), contrato em scripts/fontes/README.md. É o mesmo produto do E-Compras SEST SENAT (sest_senat.js): cada
// federação tem o próprio endereço, mas o mural público responde ao mesmo pedido. Um módulo, um adaptador por portal.
//
// De onde vêm os dados (conferido em 30/11/2026; nenhum dos portais tem robots.txt — /robots.txt cai na página de
// erro (302) ou 404; mural público, sem login nem captcha):
//   POST https://<portal>/Portal/WebService/Servicos.asmx/PesquisarProcessos  (mesmo corpo do SEST SENAT:
//        mural, visão 999 "em andamento", todos os módulos) -> { d: [processo] }
//   O processo abre no mural pelo endereço ?nCdModulo=X&nCdProcesso=Y (sest_senat.js#linkDoProcesso).
// FINDES (ES) e SENAI CETIQT (RJ) conferidos em 27/12/2026, mesmo pedido.
// Fora (robots.txt "Disallow: /"): os portais na nuvem da Paradigma (egov.paradigmabs.com.br/senacsp,
// scr360.paradigmabs.com.br/sescsp — SENAC-SP e SESC-SP).
const { textoDoHtml } = require("./html_texto");
const { dataDotNet, linkDoProcesso } = require("./sest_senat");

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

// A visão "em andamento" também traz processos já na fase interna (análise, adjudicação, suspensos): esses não
// recebem proposta. Abertos: "Em andamento", "Recebimento de lances", "Prazo prorrogado", "Chamamento público".
const FECHADO = /suspens|adjudica|homologa|negocia|an[aá]lise|classifica|abertura de propostas|encerr|cancel|revog|fracass|desert/i;

// "03.848.688/0063-55 - ISI QUÍMICA VERDE" (FIRJAN) -> { cnpj: "03848688006355", nome: "ISI QUÍMICA VERDE" }.
function unidade(nome) {
  const txt = textoDoHtml(nome);
  const m = /^(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\s*-\s*(.+)$/.exec(txt);
  return m ? { cnpj: m[1].replace(/\D/g, ""), nome: m[2] } : { cnpj: null, nome: txt };
}

function itemDoProcesso(p, portal) {
  const un = unidade(p.sNmEmpresa);
  // "SC 00407/2026", "CHAM. PUB. Nº 152/2026 - SESI"; "CD046422026" e "0001-11/26" ficam sem número.
  const edital = /0*(\d+)\s*\/\s*(\d{4})\b/.exec(`${p.sNrEdital || ""} ${p.sNrProcessoDisplay || ""}`);
  const modalidade = p.sNmModalidadeTipo || p.sNmModalidade || "";
  const objeto = textoDoHtml(p.sDsObjeto);
  return {
    idExterno: String(p.sNrProcessoDisplay || `ID-${p.nCdProcesso}`).trim(),
    aberto: !FECHADO.test(p.sDsSituacao || ""),
    objeto,
    modalidade,
    numero: edital ? edital[1].padStart(3, "0") : null,
    ano: edital ? Number(edital[2]) : null,
    processo: `${modalidade} ${p.sNrProcessoDisplay || ""}`.trim(),
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: dataDotNet(p.tDtInicial),
    encerramento: dataDotNet(p.tDtFinal),
    // shortcut: município fica o da sede (a unidade não traz cidade em todos os portais); ler do nome se o painel pedir.
    orgao: { nome: `${un.nome} (${portal.sigla})`, cnpj: un.cnpj, uf: portal.uf, municipio: portal.municipio },
    linkOficial: linkDoProcesso(`${portal.base}/Portal/Mural.aspx`, p),
    versao: `${p.nCdSituacao}|${p.tDtFinal}|${p.bFlRetificado}|${p.nCdAnexo}`,
  };
}

function criarAdaptador(portal) {
  const FONTE = { id: portal.id, nome: `${portal.sigla} — Portal de Compras (${portal.entidades || "SESI, SENAI, IEL"}/${portal.uf})`, portal: `Portal de Compras ${portal.sigla}`, paginaOficial: `${portal.base}/Portal/Mural.aspx`, vazioNormal: Boolean(portal.vazioNormal) };
  const ORGAO = { nome: `Sistema ${portal.sigla} (unidade de cada processo)`, uf: portal.uf, municipio: portal.municipio };
  async function listar({ cliente, desdeIso }) {
    const resp = await cliente.json(`${portal.base}/Portal/WebService/Servicos.asmx/PesquisarProcessos`, {
      method: "POST",
      body: JSON.stringify(PEDIDO),
      headers: { "Content-Type": "application/json; charset=utf-8", Referer: FONTE.paginaOficial },
    });
    if (!resp || !Array.isArray(resp.d)) throw new Error(`${portal.sigla}: mural sem lista de processos (a estrutura mudou?)`);
    // O mural repete processo antigo (dois módulos com o mesmo número): fica um por idExterno.
    const porId = new Map();
    for (const item of resp.d.map((p) => itemDoProcesso(p, portal))) if ((item.publicacao || "") >= desdeIso) porId.set(item.idExterno, item);
    return [...porId.values()];
  }
  return { FONTE, ORGAO, listar, detalhe: async (item) => item, anexos: () => [] };
}

const PORTAIS = [
  { id: "fiemg", sigla: "FIEMG", uf: "MG", municipio: "Belo Horizonte", base: "https://compras.fiemg.com.br" },
  { id: "firjan", sigla: "FIRJAN", uf: "RJ", municipio: "Rio de Janeiro", base: "https://portaldecompras.firjan.com.br" },
  { id: "fiesc", sigla: "FIESC", uf: "SC", municipio: "Florianópolis", base: "https://portaldecompras.fiesc.com.br" },
  { id: "fieb", sigla: "FIEB", uf: "BA", municipio: "Salvador", base: "https://compras.fieb.org.br" },
  { id: "sfiec", sigla: "FIEC", uf: "CE", municipio: "Fortaleza", base: "https://portaldecompras.sfiec.org.br" },
  { id: "fiems", sigla: "FIEMS", uf: "MS", municipio: "Campo Grande", base: "https://compras.fiems.com.br" },
  // 27/12/2026: ES (sem robots.txt, /robots.txt cai no Initializer) e SENAI CETIQT, unidade nacional do SENAI no RJ
  // (robots.txt só proíbe /WBCPublic/; o mural fica em /Portal/). Mesmo pedido, mesma resposta.
  { id: "findes", sigla: "FINDES", uf: "ES", municipio: "Vitória", base: "https://portaldecompras.findes.org.br" },
  { id: "cetiqt", sigla: "SENAI CETIQT", entidades: "SENAI", uf: "RJ", municipio: "Rio de Janeiro", base: "https://compras.cetiqt.senai.br",
    // Publica pouquíssimo (49 processos desde 2022): janela vazia é o normal, não estrutura mudada; senão o robô fica vermelho.
    vazioNormal: true },
];

module.exports = { PORTAIS, criarAdaptador, itemDoProcesso, unidade, ...Object.fromEntries(PORTAIS.map((p) => [p.id, criarAdaptador(p)])) };
