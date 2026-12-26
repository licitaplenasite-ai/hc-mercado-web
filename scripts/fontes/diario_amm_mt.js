// Adaptador do Jornal Oficial da AMM-MT (Associação Mato-grossense dos Municípios), plataforma DexaTec.
// Quem roda: scripts/coletar_diarios_municipais.js (slug "amm-mt"), via coletar_diarios_am.js (processarDiario), no
// mesmo formato do diario_aam.js: listar(ctx) -> { publicacoes, lidas }.
//
// Conferido em 26/12/2026 (a página antiga no SIGPub, diariomunicipal.com.br/amm-mt, parou de publicar):
//   - amm.diariomunicipal.org/robots.txt: só o preâmbulo "content signals" da Cloudflare, SEM nenhum sinal (nem
//     search, nem ai-input) e sem Disallow, ou seja, nada restringido; as páginas trazem meta robots "index, follow".
//     Sem login nem captcha.
//   - GET /publicacoes/?dates=AAAA-MM-DD,AAAA-MM-DD -> 10 publicações por página (<li class="list-group-item">: link
//     /publicacao/<id>/, título, entidade, "Publicado em: 23 de dezembro de 2026"). "Próxima página" leva o cursor
//     em sa=<ms>,<id>. Volume visto: ~400 publicações num dia útil (140 municípios + câmaras); 4 dias passaram de 120 páginas, por isso 150.
//   - GET /publicacao/<id>/ -> HTML com o texto em <div id="publication-text">.
const { classificar, textoDoHtml, decodificarEntidades, TIPOS_OPORTUNIDADE } = require("./diario_extracao");
const { municipioDaEntidade } = require("./diario_aam");
const { limparEspacos } = require("./comum");

const BASE = "https://amm.diariomunicipal.org";
const MAX_PAGINAS = Number(process.env.AMM_MT_MAX_PAGINAS || 150);
const FONTE = {
  id: "diario-mun-amm-mt",
  nome: "Jornal Oficial da Associação Mato-grossense dos Municípios (AMM-MT)",
  rotulo: "Diário AMM-MT",
  portal: "Jornal Oficial AMM-MT",
  paginaOficial: `${BASE}/publicacoes/`,
  uf: "MT",
};
const SEM_PUBLICACAO = "Nenhuma publicação encontrada";
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

const limpo = (html) => limparEspacos(decodificarEntidades(String(html).replace(/<[^>]+>/g, " ")));

// "23 de dezembro de 2026" -> "2026-12-23".
function dataPorExtenso(txt) {
  const m = /(\d{1,2}) de ([a-zç]+) de (\d{4})/i.exec(txt || "");
  const mes = m && MESES.indexOf(m[2].toLowerCase()) + 1;
  return mes ? `${m[3]}-${String(mes).padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

// Dias AAAA-MM-DD de desde a ate, inclusive.
function dias(desde, ate) {
  const saida = [];
  for (let t = Date.parse(desde); t <= Date.parse(ate); t += 86400000) saida.push(new Date(t).toISOString().slice(0, 10));
  return saida;
}

// HTML da lista -> { cartoes: [{ id, titulo, entidade, publicacao }], proxima: caminho da próxima página | null }.
function lerLista(html) {
  const cartoes = [];
  for (const parte of String(html).split(/<li class="list-group-item/).slice(1)) {
    const id = /href='\/publicacao\/(\d+)\/'/.exec(parte);
    const titulo = /class="publication-title[^"]*">([\s\S]*?)<\/div>/.exec(parte);
    if (!id || !titulo) continue;
    const entidade = /class="entity-title[^"]*">([\s\S]*?)<\/div>/.exec(parte);
    cartoes.push({ id: id[1], titulo: limpo(titulo[1]), entidade: entidade ? limpo(entidade[1]) : "", publicacao: dataPorExtenso(/Publicado em: ([^"]+)"/.exec(parte)?.[1]) });
  }
  // "Próxima página" tem sa=<cursor> preenchido; "Página anterior" usa sb=.
  const proxima = /<a href="(\/publicacoes\/\?[^"]*sa=[^"&]+[^"]*)"[^>]*>\s*Próxima/.exec(html);
  return { cartoes, proxima: proxima ? proxima[1].replace(/&amp;/g, "&") : null };
}

// HTML da publicação -> texto do ato (sem menu, rodapé nem o link "Voltar ao topo").
function textoDaPublicacao(html) {
  const h = String(html);
  const i = h.indexOf('id="publication-text"');
  if (i < 0) return "";
  const fim = h.indexOf('id="back-to-top"', i);
  const corpo = h.slice(h.indexOf(">", i) + 1, fim < 0 ? undefined : h.lastIndexOf("<a", fim));
  return textoDoHtml(corpo);
}

async function listar(ctx) {
  const porId = new Map();
  let caminho = `/publicacoes/?dates=${dias(ctx.desde, ctx.ate).join(",")}`;
  for (let pagina = 1; caminho && pagina <= MAX_PAGINAS; pagina++) {
    if (ctx.tempoRestanteMs() < 60000) {
      // Sem tempo nem para a 1ª página: falha do diário, não "dia sem publicação".
      if (pagina === 1) throw new Error("sem tempo para ler a lista");
      console.log(`[${FONTE.id}] Sem tempo na página ${pagina} da lista; segue com ${porId.size} publicações.`);
      break;
    }
    let lido;
    try {
      const html = await ctx.cliente.texto(`${BASE}${caminho}`);
      lido = lerLista(html);
      // Dia sem edição (feriado, fim de semana) traz "Nenhuma publicação encontrada."; zero cartões sem essa frase é
      // estrutura mudada ou página de bloqueio (Cloudflare) e não pode passar calado.
      if (pagina === 1 && !lido.cartoes.length && !html.includes(SEM_PUBLICACAO)) throw new Error("lista sem publicações e sem o aviso de 'nenhuma publicação' (o site mudou ou bloqueou?)");
    } catch (e) {
      // A primeira página falhou: falha do diário. Depois disso, fica com o que já leu.
      if (pagina === 1) throw e;
      console.log(`[${FONTE.id}] Página ${pagina} da lista falhou (${e.message}); segue com ${porId.size} publicações.`);
      break;
    }
    for (const c of lido.cartoes) porId.set(c.id, c);
    caminho = lido.proxima;
    if (caminho && pagina === MAX_PAGINAS) console.log(`[${FONTE.id}] Lista com mais de ${MAX_PAGINAS} páginas; o resto fica para a próxima rodada.`);
  }
  console.log(`[${FONTE.id}] Lista de ${ctx.desde} a ${ctx.ate}: ${porId.size} publicações de todos os tipos${porId.size ? "" : " (sem edição no período)"}.`);
  const publicacoes = [];
  const lidas = [];
  for (const c of porId.values()) {
    const tipo = classificar(c.titulo);
    // Sem data de publicação a retenção nunca apagaria a linha: fica de fora.
    if (!tipo || !c.publicacao) continue;
    const base = {
      idExterno: c.id, titulo: c.titulo, tipo, publicacao: c.publicacao, edicao: null, pagina: null,
      orgao: { nome: c.entidade || "Município (MT)", municipio: municipioDaEntidade(c.entidade), uf: "MT", esfera: "M", setor: null },
      linkOficial: `${BASE}/publicacao/${c.id}/`,
      linkEdicao: `${BASE}/publicacao/${c.id}/pdf/`,
      texto: null,
    };
    if (!TIPOS_OPORTUNIDADE.has(tipo) || ctx.lidos.has(c.id)) { publicacoes.push({ ...base, jaLida: ctx.lidos.has(c.id) }); continue; }
    if (ctx.tempoRestanteMs() < 30000) { console.log(`[${FONTE.id}] Sem tempo para abrir as publicações; o resto fica para a próxima rodada.`); break; }
    try {
      publicacoes.push({ ...base, texto: textoDaPublicacao(await ctx.cliente.texto(base.linkOficial)) });
      lidas.push(c.id);
    } catch (e) {
      console.log(`[${FONTE.id}] Publicação ${c.id} não abriu (${e.message}); fica para a próxima rodada.`);
    }
  }
  return { publicacoes, lidas };
}

module.exports = { FONTE, listar, lerLista, textoDaPublicacao, dataPorExtenso, dias };
