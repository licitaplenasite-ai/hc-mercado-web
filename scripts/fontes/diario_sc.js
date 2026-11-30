// Adaptador do Diário Oficial dos Municípios de Santa Catarina (DOM/SC, mantido pelo consórcio CIGA; 295 municípios,
// câmaras e consórcios). Lê os DADOS ABERTOS do CIGA, não o site do diário. Quem roda: scripts/coletar_diarios_municipais.js (slug "sc"), via coletar_diarios_am.js
// (processarDiario), no mesmo formato do diario_aam.js: listar(ctx) -> { publicacoes, lidas }.
//
// Conferido em 30/11/2026:
//   - diariomunicipal.sc.gov.br/robots.txt: "User-agent: * / Disallow: /" (só o Bingbot pode). Por isso o site do
//     diário NÃO é lido; o link de cada publicação (?q=id:<código>) só vai para o cliente clicar.
//   - dados.ciga.sc.gov.br (CKAN do CIGA) robots.txt: "Disallow: /api/" e "Crawl-Delay: 10". Páginas /dataset/ e os
//     arquivos .../download/... são permitidos: o adaptador lê a página HTML do conjunto do mês e baixa os ZIPs, com
//     10 s entre pedidos (ESPERA_CIGA_MS), e nunca usa /api/.
//   - Conjunto mensal "domsc-publicacoes-de-MM-AAAA" (etiqueta "Publicações - DOMSC"), 3 ZIPs por dia
//     (00:00-11:59, 12:00-15:59, 16:00-23:59), cada um com 1 JSON { autopublicacoes: [{ codigo, titulo, data,
//     municipio, entidade, categoria, link, texto (HTML do Tika), url (PDF) }] }. O ZIP do turno sai depois que o
//     turno fecha (às 12:11 já havia o de 00:00-11:59 do dia). Tamanho visto: 2,4 MB (777 publicações).
//   - Licença: o conjunto diz "Nenhuma Licença Fornecida". Uso aqui = atos oficiais publicados (Lei 9.610, art. 8º,
//     IV: não protegidos por direito autoral) num portal de dados abertos; só objeto, número, datas e link vão ao painel.
//   - CPF: o texto passa por mascararCpf (paraLinha e IA); o "Emitido por: <servidor>" do rodapé do sistema IPM sai.
// shortcut: ZIP já lido fica em "lidos" pelo nome do arquivo (o turno não muda depois de publicado). Se o CIGA
// republicar um turno, a correção não é relida; nesse caso trocar a chave por nome + tamanho.
const AdmZip = require("adm-zip");
const { classificar, textoDoHtml, TIPOS_OPORTUNIDADE } = require("./diario_extracao");

const BASE = "https://dados.ciga.sc.gov.br";
const ESPERA_CIGA_MS = 10000;
const FONTE = {
  id: "diario-mun-sc",
  nome: "Diário Oficial dos Municípios de Santa Catarina (DOM/SC — CIGA)",
  rotulo: "Diário DOM/SC",
  portal: "Diário Oficial dos Municípios de SC (DOM/SC)",
  paginaOficial: "https://diariomunicipal.sc.gov.br/",
  uf: "SC",
};

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Meses (AAAA-MM) entre duas datas AAAA-MM-DD, inclusive.
function meses(desde, ate) {
  const saida = [];
  for (let [a, m] = desde.split("-").map(Number); `${a}-${String(m).padStart(2, "0")}` <= ate.slice(0, 7); m === 12 ? ((a += 1), (m = 1)) : (m += 1)) saida.push(`${a}-${String(m).padStart(2, "0")}`);
  return saida;
}

const urlConjunto = (mes) => `${BASE}/dataset/domsc-publicacoes-de-${mes.slice(5, 7)}-${mes.slice(0, 4)}`;

// HTML da página do conjunto -> [{ url, nome, dia }] dos ZIPs (só links de download do próprio CIGA).
function lerConjunto(html) {
  const vistos = new Map();
  const re = /href="(https:\/\/dados\.ciga\.sc\.gov\.br\/dataset\/[\w-]+\/resource\/[\w-]+\/download\/(cigadados_publicacoes_(\d{4})_(\d{2})_(\d{2})_\d{4}_\d{4}\.zip))"/g;
  for (const m of String(html).matchAll(re)) vistos.set(m[2], { url: m[1], nome: m[2], dia: `${m[3]}-${m[4]}-${m[5]}` });
  return [...vistos.values()].sort((x, y) => x.nome.localeCompare(y.nome));
}

// Texto da matéria: sem o <head> do Tika e sem a linha de emissão do sistema (nome de servidor).
function textoDaMateria(html) {
  return textoDoHtml(String(html || "").replace(/<head>[\s\S]*?<\/head>/i, " ")).replace(/Emitido por:[^\n]{0,120}?\d{2}:\d{2}:\d{2}(?: -03:00)?/g, " ");
}

// "Prefeitura municipal de Rio do Sul" e "CIMVI - Consórcio..." -> esfera M; o município vem do campo municipio
// (consórcio pode vir sem município).
function publicacaoDe(p) {
  const tipo = classificar(p.titulo, "");
  if (!tipo) return null;
  return {
    idExterno: String(p.codigo),
    titulo: p.titulo,
    tipo,
    publicacao: String(p.data || "").slice(0, 10) || null,
    edicao: null,
    pagina: null,
    orgao: { nome: p.entidade || (p.municipio ? `Município de ${p.municipio}` : "Entidade municipal (SC)"), municipio: p.municipio || null, uf: "SC", esfera: "M", setor: p.categoria || null },
    linkOficial: /^https:\/\/diariomunicipal\.sc\.gov\.br\//.test(p.link || "") ? p.link : `https://diariomunicipal.sc.gov.br/?q=id:${encodeURIComponent(p.codigo)}`,
    linkEdicao: null,
    // Só a oportunidade precisa do texto; resultado basta o título (fecha o aviso pelo número).
    texto: TIPOS_OPORTUNIDADE.has(tipo) ? textoDaMateria(p.texto) : null,
  };
}

// Bytes do ZIP -> publicações de compra (classificadas pelo título).
function publicacoesDoZip(bytes) {
  const zip = new AdmZip(bytes);
  const json = zip.getEntries().find((e) => /\.json$/i.test(e.entryName));
  if (!json) throw new Error("DOM/SC: ZIP sem JSON (o formato dos dados abertos mudou?)");
  const dados = JSON.parse(json.getData().toString("utf8"));
  // Turno sem publicação vem com "autopublicacoes": null (visto em 28/11/2026 16:00-23:59).
  const lista = dados && dados.autopublicacoes === null ? [] : dados && dados.autopublicacoes;
  if (!Array.isArray(lista)) throw new Error("DOM/SC: JSON sem 'autopublicacoes' (o formato dos dados abertos mudou?)");
  return lista.map(publicacaoDe).filter(Boolean);
}

// ctx: { cliente, desde, ate, lidos (Set de ZIPs já lidos), tempoRestanteMs, esperaCigaMs (só os testes mudam) }.
async function listar(ctx) {
  let ultimo = 0;
  // Crawl-Delay 10 do CIGA, além do ritmo do cliente (1 s).
  const devagar = async (fn) => {
    const falta = ultimo + (ctx.esperaCigaMs ?? ESPERA_CIGA_MS) - Date.now();
    if (falta > 0) await esperar(falta);
    try { return await fn(); } finally { ultimo = Date.now(); }
  };
  const zips = [];
  for (const mes of meses(ctx.desde, ctx.ate)) {
    try {
      zips.push(...lerConjunto(await devagar(() => ctx.cliente.texto(urlConjunto(mes)))));
    } catch (e) {
      // O conjunto do mês novo pode não existir ainda no dia 1.
      if (!/HTTP 404/.test(e.message)) throw e;
    }
  }
  if (!zips.length) throw new Error("DOM/SC: nenhum ZIP nas páginas do CIGA (a página do conjunto mudou?)");
  const publicacoes = [];
  const lidas = [];
  let erro = null;
  for (const z of zips.filter((x) => x.dia >= ctx.desde && x.dia <= ctx.ate && !ctx.lidos.has(x.nome))) {
    if (ctx.tempoRestanteMs() < 60000) break;
    try {
      publicacoes.push(...publicacoesDoZip(await devagar(() => ctx.cliente.bytes(z.url))));
      lidas.push(z.nome);
    } catch (e) {
      erro = e;
      console.log(`[${FONTE.id}] ${z.nome} não lido (${e.message}); fica para a próxima rodada.`);
    }
  }
  // Todo ZIP falhou: é falha da fonte (formato mudou, CIGA fora), não "dia sem licitação".
  if (erro && !lidas.length) throw erro;
  return { publicacoes, lidas };
}

module.exports = { FONTE, listar, meses, urlConjunto, lerConjunto, publicacaoDe, publicacoesDoZip, textoDaMateria };
