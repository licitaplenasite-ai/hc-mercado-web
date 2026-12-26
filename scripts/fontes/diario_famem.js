// Adaptador do Diário Oficial dos Municípios do Maranhão (FAMEM, Federação dos Municípios do Estado do Maranhão),
// plataforma SIGANET. Quem roda: scripts/coletar_diarios_municipais.js (slug "famem"), via coletar_diarios_am.js
// (processarDiario), no mesmo formato do diario_aam.js: listar(ctx) -> { publicacoes, lidas }.
//
// Conferido em 26/12/2026:
//   - diariooficial.famem.org.br/robots.txt responde 404 (sem regra nenhuma); sem login nem captcha.
//   - A página "Publicações" é um formulário: POST /dom/dom/todasPublicacoes/ com caxDtInicio e caxDtFim (DD/MM/AAAA)
//     guarda o filtro na sessão (cookie), e a tabela pede GET /dom/dom/pesquisaPublicacoes/ -> JSON
//     { data: [{ TDC_ID, TDO_DT_GERACAO, TDO_EDICAO, TDC_TITULO, TDCT_DESCRICAO (categoria), PUBLICACAO_DONO }] },
//     tudo do período numa resposta só (244 publicações em 23 e 24/12/2026).
//   - GET /dom/dom/publicacoesDetalhes/<TDC_ID> -> HTML com o texto da publicação (link público).
const { classificar, textoDoHtml, TIPOS_OPORTUNIDADE } = require("./diario_extracao");
const { municipioDaEntidade } = require("./diario_aam");
const { limparEspacos } = require("./comum");

const BASE = "https://diariooficial.famem.org.br/dom/dom";
const FONTE = {
  id: "diario-mun-famem",
  nome: "Diário Oficial dos Municípios do Maranhão (FAMEM)",
  rotulo: "Diário FAMEM",
  portal: "Diário Oficial dos Municípios do Maranhão (FAMEM)",
  paginaOficial: `${BASE}/todasPublicacoes`,
  uf: "MA",
};

const dataBr = (iso) => iso.split("-").reverse().join("/");

// Linha do JSON -> cartão. Título genérico ("EDITAL") é classificado também pela categoria da FAMEM.
function cartaoDe(r) {
  const titulo = limparEspacos(r.TDC_TITULO);
  const categoria = limparEspacos(r.TDCT_DESCRICAO);
  return {
    id: String(r.TDC_ID), titulo, categoria,
    tipo: classificar(titulo) || classificar(categoria),
    entidade: limparEspacos(r.PUBLICACAO_DONO),
    publicacao: String(r.TDO_DT_GERACAO || "").slice(0, 10) || null,
    edicao: r.TDO_EDICAO ? String(r.TDO_EDICAO) : null,
  };
}

// HTML do detalhe -> { texto, linkEdicao }. O texto fica entre o título (<h4>) e o rodapé do site.
function lerDetalhe(html) {
  const h = String(html);
  const inicio = h.indexOf("</h4>", h.indexOf("Código Identificador"));
  const fim = h.indexOf('<section id="rodape"');
  const texto = inicio < 0 ? "" : textoDoHtml(h.slice(inicio + 5, fim < 0 ? undefined : fim));
  const pdf = /href="(https:\/\/painel\.siganet\.net\.br\/[^"]+\.pdf)"/.exec(h);
  return { texto, linkEdicao: pdf ? pdf[1] : null };
}

// Filtro na sessão (POST) e a lista do período (GET). Sem o filtro (cookie perdido) a FAMEM devolve data: [].
async function pesquisar(cliente, desde, ate) {
  const corpo = new URLSearchParams({ caxPesquisa: "", caxDtInicio: dataBr(desde), caxDtFim: dataBr(ate) });
  await cliente.texto(`${BASE}/todasPublicacoes/`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: corpo.toString() });
  const resposta = await cliente.json(`${BASE}/pesquisaPublicacoes/`);
  if (!Array.isArray(resposta?.data)) throw new Error("FAMEM: resposta sem lista de publicações (o site mudou?)");
  return resposta.data;
}

async function listar(ctx) {
  const dados = await pesquisar(ctx.cliente, ctx.desde, ctx.ate);
  if (!dados.length) {
    // Lista vazia é feriado/fim de semana ou filtro que não pegou: 10 dias sempre têm edição, então confere neles.
    const dezDias = new Date(Date.parse(ctx.ate) - 9 * 86400000).toISOString().slice(0, 10);
    if (!(await pesquisar(ctx.cliente, dezDias, ctx.ate)).length) throw new Error("FAMEM: nenhuma publicação nem nos últimos 10 dias (filtro da sessão falhou ou o site mudou?)");
  }
  console.log(`[${FONTE.id}] Lista de ${ctx.desde} a ${ctx.ate}: ${dados.length} publicações de todos os tipos${dados.length ? "" : " (sem edição no período)"}.`);
  const publicacoes = [];
  const lidas = [];
  for (const c of dados.map(cartaoDe)) {
    // TDC_ID vai para a URL e para a chave: só número. Sem data de publicação a retenção nunca apagaria a linha.
    if (!c.tipo || !/^\d+$/.test(c.id) || !/^\d{4}-\d{2}-\d{2}$/.test(c.publicacao || "")) continue;
    const base = {
      idExterno: c.id, titulo: c.titulo, tipo: c.tipo, publicacao: c.publicacao, edicao: c.edicao, pagina: null,
      orgao: { nome: c.entidade || "Município (MA)", municipio: municipioDaEntidade(c.entidade), uf: "MA", esfera: "M", setor: null },
      linkOficial: `${BASE}/publicacoesDetalhes/${c.id}`,
      linkEdicao: null,
      texto: null,
    };
    if (!TIPOS_OPORTUNIDADE.has(c.tipo) || ctx.lidos.has(c.id)) { publicacoes.push({ ...base, jaLida: ctx.lidos.has(c.id) }); continue; }
    if (ctx.tempoRestanteMs() < 30000) { console.log(`[${FONTE.id}] Sem tempo para abrir as publicações; o resto fica para a próxima rodada.`); break; }
    try {
      publicacoes.push({ ...base, ...lerDetalhe(await ctx.cliente.texto(base.linkOficial)) });
      lidas.push(c.id);
    } catch (e) {
      console.log(`[${FONTE.id}] Publicação ${c.id} não abriu (${e.message}); fica para a próxima rodada.`);
    }
  }
  return { publicacoes, lidas };
}

module.exports = { FONTE, listar, cartaoDe, lerDetalhe };
