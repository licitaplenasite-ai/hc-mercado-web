// Adaptador do Portal de Compras Públicas (portaldecompraspublicas.com.br, ECustomize), contrato em
// scripts/fontes/README.md. Portal privado de disputa usado por ~8% das prefeituras com licitação aberta.
// Quase tudo é Lei 14.133 e o próprio portal envia ao PNCP; o que interessa aqui é o que NÃO vai ao PNCP por ele:
//   - processo em que o portal avisa "não será encaminhado ao PNCP através do Portal de Compras Públicas por decisão
//     e configuração do ente comprador" (amostra de 26/12/2026: 18 de 35 abertos; muitos são municípios até 20 mil
//     habitantes, que podem ficar fora do PNCP até 01/04/2027);
//   - processo fora da Lei 14.133 (lei14133 = false: chamada pública da agricultura familiar, Lei 13.303 etc.).
// O resto (o portal envia ao PNCP) volta com aberto: false e não é gravado.
//
// De onde vêm os dados (conferido em 26/12/2026; robots.txt só proíbe os parâmetros da busca antiga — ttCD_CHAVE, v,
// rdCampoPesquisado, Busca, Objeto, Orgao, Abertura, Publicacao, OrderBy —, que não são usados; o site não publica
// termos de uso, só aviso de privacidade e política de cookies):
//   1. GET /processos?status=1&tipoData=2&dataInicial=AAAA-MM-DD&pagina=N
//      Listagem pública (Next.js, HTML já renderizado), 12 cartões por página: status "Recebendo Propostas" (1),
//      publicados desde dataInicial (tipoData=2 = publicação). ~150 a 190 publicações por dia útil.
//   2. GET da página do processo (link do cartão): o objeto "process" (JSON no fluxo do Next) traz número, comprador,
//      cidade, modalidade, datas, lei14133, resumo do objeto; o andamento traz o aviso de "não será encaminhado ao PNCP".
//   O sitemap.xml não serve: a parte de processos parou em 25/11/2026 (id 468449; os novos passam de 533000).
// Ritmo: 1 pedido a cada 2 s (o cliente já espera 1 s; aqui mais 1 s) e no máximo MAX_PAGINAS páginas por rodada.
//
// Deduplicação contra o PNCP: a página não mostra CNPJ do comprador (o único CNPJ é o da ECustomize, no rodapé).
// Por isso cruza com as linhas do PNCP já gravadas (mesma UF e município, mesmo número com 2 palavras do objeto em
// comum, ou mesmo começo de objeto; regra do tce_ce.js) nos primeiros DIAS_CRUZAR_PNCP dias de cada processo.
// Triagem: a decisão de cada processo (entra ou não) fica em dados_robo "pcp_triagem" para não reabrir a página do
// processo a cada rodada; o item aceito é guardado junto e devolvido enquanto estiver no prazo.
// shortcut: processo aceito que sai de "Recebendo Propostas" (cancelado, suspenso) só some no prazo; ler o status de
// novo pela página se o painel mostrar processo cancelado.
const { agoraBrasilia, decodificar, textoDoHtml } = require("./html_texto");
const { limparEspacos } = require("./comum");
const { indicePncp, duplicadoNoPncp } = require("./tce_ce");

const BASE = "https://www.portaldecompraspublicas.com.br";
const FONTE = { id: "pcp", nome: "Portal de Compras Públicas — processos que o portal não envia ao PNCP", portal: "Portal de Compras Públicas", paginaOficial: `${BASE}/processos` };
const ORGAO = { nome: "Vários (comprador de cada processo)" };
const MAX_PAGINAS = 15;
const MAX_NOVOS = 70;
// Ontem e hoje: as rodadas são a cada ~6 h, então cada publicação passa por 4 rodadas antes de sair da janela.
const JANELA_DIAS = 1;
const DIAS_CRUZAR_PNCP = 10;
const DIAS_MEMORIA_RECUSADO = 7;
const CHAVE_TRIAGEM = "pcp_triagem";
const URL_LISTA = (desde, pagina) => `${BASE}/processos?status=1&tipoData=2&dataInicial=${desde}&pagina=${pagina}`;
const NAO_ENVIA_PNCP = /n[aã]o ser[aá] encaminhado ao PNCP/i;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

// Listagem -> [{ id, uf, link, situacao }]; null quando não há nem cartão nem o contador "N registros" (estrutura mudou).
function lerListagem(html) {
  const cartoes = String(html).split('data-slot="card"').slice(1);
  const saida = [];
  for (const c of cartoes) {
    const link = /href="(\/processos\/([a-z]{2})\/[^"]+-(\d+))"/.exec(c);
    if (!link) continue;
    const situacao = /data-slot="badge"[^>]*title="([^"]+)"/.exec(c);
    saida.push({ id: link[3], uf: link[2].toUpperCase(), link: BASE + decodificar(link[1]), situacao: situacao ? decodificar(situacao[1]) : "" });
  }
  if (!saida.length && !/>\s*0(?:<!-- -->)?\s*registros/.test(html)) return null;
  return saida;
}

// Página do processo -> { processo (objeto "process" do Next), naoEnviaPncp }; null se não achar o objeto.
function lerProcesso(html) {
  let voo = "";
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) voo += JSON.parse(m[1]);
  const i = voo.indexOf('"process":{');
  if (i < 0) return null;
  let nivel = 0;
  let j = i + 10;
  for (; j < voo.length; j++) {
    if (voo[j] === "{") nivel += 1;
    else if (voo[j] === "}" && --nivel === 0) break;
  }
  try {
    return { processo: JSON.parse(voo.slice(i + 10, j + 1)), naoEnviaPncp: NAO_ENVIA_PNCP.test(voo) };
  } catch {
    return null;
  }
}

// Entra quando o portal não manda ao PNCP (aviso explícito) ou quando o processo não é da Lei 14.133.
const entra = ({ processo, naoEnviaPncp }) => naoEnviaPncp || processo.lei14133 === false;

function itemDoProcesso({ processo: p }, cartao) {
  const n = /^\s*(.+?)\s*\/\s*(\d{4})\s*$/.exec(p.numeroProcesso || "");
  const modalidade = limparEspacos(p.tipoLicitacao || p.tipoPregao) || null;
  return {
    idExterno: String(p.codigoLicitacao || cartao.id),
    aberto: Boolean(p.statusProcesso && p.statusProcesso.codigo === 1),
    objeto: textoDoHtml(p.resumo),
    modalidade,
    numero: n ? n[1] : p.numeroProcesso || null,
    ano: n ? Number(n[2]) : null,
    processo: p.numeroProcesso ? `${modalidade || "Processo"} nº ${p.numeroProcesso}` : null,
    srp: /registro\s+de\s+pre[cç]o/i.test(modalidade || ""),
    publicacao: p.dataHoraPublicacao || null,
    encerramento: p.dataHoraFinalRecebimentoPropostas || p.dataHoraAbertura || null,
    orgao: { nome: limparEspacos(p.razaoSocialComprador), cnpj: null, uf: cartao.uf, municipio: limparEspacos(p.cidadeEstadoComprador) },
    linkOficial: cartao.link,
    linkEdital: null,
    versao: `${p.statusProcesso ? p.statusProcesso.codigo : ""}|${p.dataHoraAbertura || ""}`,
    legislacao: p.legislacaoAplicavel || null,
  };
}

const temBanco = () => process.env.SIMULAR !== "1" && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);

// Linhas do PNCP já gravadas do mesmo município ({ municipio, numero, ano, objeto }), formato do indicePncp.
async function linhasPncpDoMunicipio(uf, municipio) {
  const { restFetch } = require("../supabase_dados");
  const filtro = `&uf=eq.${encodeURIComponent(uf)}&numero_controle_pncp=not.is.null&dado->>municipio=ilike.${encodeURIComponent(municipio.replace(/[*,()]/g, ""))}`;
  return (await restFetch(`oportunidades_abertas?select=municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto${filtro}&limit=2000`)).json();
}

// Aceitos dos últimos DIAS_CRUZAR_PNCP dias que já aparecem no PNCP: viram recusados (o coletor apaga a linha).
async function cruzarComPncp(triagem, hoje, buscarLinhas) {
  const porMunicipio = new Map();
  for (const [id, t] of Object.entries(triagem)) {
    if (!t.entra || String(t.item.publicacao || "").slice(0, 10) < somarDias(hoje, -DIAS_CRUZAR_PNCP)) continue;
    const k = `${t.item.orgao.uf}|${t.item.orgao.municipio}`;
    if (!porMunicipio.has(k)) porMunicipio.set(k, []);
    porMunicipio.get(k).push(id);
  }
  for (const [k, ids] of porMunicipio) {
    const [uf, municipio] = k.split("|");
    if (!municipio) continue;
    const indice = indicePncp(await buscarLinhas(uf, municipio));
    for (const id of ids) if (duplicadoNoPncp(triagem[id].item, indice)) triagem[id] = { entra: false, motivo: "pncp", visto: hoje };
  }
}

// Recusado some da memória depois de DIAS_MEMORIA_RECUSADO dias sem aparecer; aceito, quando o prazo passa.
function podar(triagem, hoje) {
  const saida = {};
  for (const [id, t] of Object.entries(triagem)) {
    const fim = t.entra ? String(t.item.encerramento || t.item.publicacao || "").slice(0, 10) : somarDias(t.visto || hoje, DIAS_MEMORIA_RECUSADO);
    if (fim >= hoje) saida[id] = t;
  }
  return saida;
}

// Cartões publicados desde "desde", até MAX_PAGINAS páginas (o mesmo processo em duas páginas fica uma vez só).
async function lerCartoes(pedir, desde, tempoRestanteMs) {
  const cartoes = new Map();
  for (let pagina = 1; pagina <= MAX_PAGINAS && tempoRestanteMs() > 20000; pagina++) {
    const lidos = lerListagem(await pedir(URL_LISTA(desde, pagina)));
    if (!lidos) throw new Error("Portal de Compras Públicas: listagem sem cartões nem contador (a estrutura mudou?)");
    for (const c of lidos) cartoes.set(c.id, c);
    if (lidos.length < 12) break;
    if (pagina === MAX_PAGINAS) console.log(`[pcp] teto de ${MAX_PAGINAS} páginas atingido; o resto fica para a próxima rodada.`);
  }
  return cartoes;
}

async function listar({ cliente, tempoRestanteMs = () => Infinity, hojeIso = agoraBrasilia().slice(0, 10), triagem: triagemDada, buscarLinhas, salvar }) {
  const pedir = async (url) => { await esperar(1000); return cliente.texto(url); };
  const banco = triagemDada === undefined && temBanco() ? require("../supabase_dados") : null;
  const triagem = triagemDada || (banco ? (await banco.buscarBlob("dados_robo", CHAVE_TRIAGEM)) || {} : {});
  const cartoes = await lerCartoes(pedir, somarDias(hojeIso, -JANELA_DIAS), tempoRestanteMs);

  let novos = 0;
  for (const c of cartoes.values()) {
    if (triagem[c.id]) { triagem[c.id].visto = hojeIso; continue; }
    // Sem tempo ou acima do teto: fica para a próxima rodada (continua na janela de publicação).
    if (novos >= MAX_NOVOS || tempoRestanteMs() < 20000) continue;
    novos += 1;
    const lido = lerProcesso(await pedir(c.link));
    if (!lido) { console.log(`[pcp] processo ${c.id} sem os dados do processo; fica para a próxima rodada.`); continue; }
    triagem[c.id] = entra(lido) ? { entra: true, item: itemDoProcesso(lido, c), visto: hojeIso } : { entra: false, motivo: "envia-pncp", visto: hojeIso };
  }

  if (banco || buscarLinhas) await cruzarComPncp(triagem, hojeIso, buscarLinhas || linhasPncpDoMunicipio);
  const final = podar(triagem, hojeIso);
  if (banco) await banco.salvarBlob("dados_robo", CHAVE_TRIAGEM, final);
  else if (salvar) salvar(final);

  // Recusados da janela voltam fechados (contam como lidos e apagam a linha de quem virou duplicata do PNCP).
  return Object.entries(final).map(([id, t]) => (t.entra ? t.item : { idExterno: id, aberto: false }));
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, MAX_PAGINAS, listar, detalhe, anexos, lerListagem, lerProcesso, entra, itemDoProcesso, cruzarComPncp, podar, URL_LISTA };
