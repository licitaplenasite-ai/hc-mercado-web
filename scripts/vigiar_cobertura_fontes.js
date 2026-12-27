// Vigia de cobertura de fontes: uma vez por mês (vigia-cobertura-fontes.yml), sem ninguém pedir, descobre fontes de
// editais que ainda NÃO coletamos e grava a lista por prioridade em dados_robo, chave "cobertura_fontes" (o admin
// mostra em "Saúde do sistema").
//   1. Inventário: lê o código dos robôs (scripts/fontes/*, coletar_fontes_extras.js e os diários) e os *_PULAR dos
//      workflows. Sai a lista de adaptadores, hosts cobertos e os pulados (geobloqueio, fora de runner no Brasil).
//   2. Candidatas: (a) lista pública de portais da Effecti (1 pedido, só se o robots.txt permitir); (b) hosts dos links
//      de origem (linkSistemaOrigem) dos editais do PNCP em oportunidades_abertas: quantos editais abertos apontam para
//      cada portal (sinal de volume); (c) FONTES, lista curada abaixo (de _historico/comparativo-fontes-concorrentes-
//      20261226.md), cada uma coletando / bloqueada (motivo) / a fazer.
//   3. Saída: "a fazer" ordenado por prioridade. Bloqueada nunca volta como "a fazer".
// Não faz login, não passa captcha, não contorna bloqueio. Não manda e-mail.
//
// Uso: node scripts/vigiar_cobertura_fontes.js
//      SIMULAR=1 node scripts/vigiar_cobertura_fontes.js   (sem banco: pula o PNCP, imprime e não grava)
// Env: SUPABASE_SERVICE_ROLE_KEY (obrigatória fora do SIMULAR).
//   Opcionais: SIMULAR=0, MAX_PAGINAS_PNCP=300 (páginas de 1000 linhas lidas de oportunidades_abertas),
//   MIN_EDITAIS_HOST=3 (host novo do PNCP só entra com pelo menos N editais), MAX_HOSTS_NOVOS=30.
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const CHAVE = "cobertura_fontes";
const SIMULAR = process.env.SIMULAR === "1";
const MAX_PAGINAS_PNCP = Number(process.env.MAX_PAGINAS_PNCP || 300);
const MIN_EDITAIS_HOST = Number(process.env.MIN_EDITAIS_HOST || 3);
const MAX_HOSTS_NOVOS = Number(process.env.MAX_HOSTS_NOVOS || 30);
const MAX_HOSTS_GUARDADOS = 500;
const EFFECTI = "https://www.effecti.com.br/portais-aviso-de-licitacao/";
const AGENTE = "Mozilla/5.0 (compatible; LicitaPlenaVigia/1.0)";
const LOG = "[cobertura]";

// Robôs que coletam editais; scripts/fontes/*.js entra inteiro (menos testes e os ajudantes abaixo).
const COLETORES = ["coletar_fontes_extras.js", "coletar_diarios_am.js", "coletar_diarios_municipais.js", "coletar_diarios_oficiais.js",
  "coletar_comprasnet_legado.js", "coletar_sistema_s_am.js"];
// comum/disputa citam hosts de portais de disputa (para montar link), não são fontes.
const AJUDANTES = new Set(["comum.js", "disputa.js", "diario_extracao.js", "avisos_texto.js", "html_texto.js"]);
const HOST_IGNORADO = /(^|\.)(github\.com|licitaplena\.com\.br|googleapis\.com|supabase\.co|w3\.org|example\.com)$/;

// Lista curada. Ordem importa: o primeiro "nomes" que casar com um nome da Effecti fica com ele.
// Status: bloqueio -> bloqueada; adaptadores -> coletando (todos pulados no workflow = bloqueada por geobloqueio;
// nenhum no código = a fazer); pelo -> coletando por outro caminho; senão -> a fazer.
// prioridade: peso inicial quando não há volume medido (alta, media, baixa).
const FONTES = [
  { id: "pncp", nome: "PNCP", nomes: /\bPNCP\b|Nacional de Contrata/i, hosts: ["pncp.gov.br"], pelo: "robô do PNCP" },
  { id: "comprasgov", nome: "Compras.gov (ComprasNet)", nomes: /^ComprasNet( IRP)?$|Compras\.?gov/i, hosts: ["compras.gov.br", "comprasnet.gov.br", "cnetmobile.estaleiro.serpro.gov.br", "comprasgovernamentais.gov.br"], pelo: "PNCP e robô do ComprasNet legado" },
  { id: "dou", nome: "Diário Oficial da União", nomes: /Di[aá]rio Oficial da Uni/i, adaptadores: ["dou"] },
  { id: "diario_municipal", nome: "Diário Municipal (SIGPub)", nomes: /^Di[aá]rio Municipal$/i, hosts: ["diariomunicipal.com.br"], adaptadores: ["diario-aam"] },
  { id: "dom_mt", nome: "Diário Oficial dos Municípios de MT", nomes: /Munic[ií]pios.*(\bMT\b|Mato Grosso)/i, adaptadores: ["amm-mt"] },
  { id: "bll", nome: "BLL Compras", nomes: /^BLL\b/i, hosts: ["bll.org.br", "bllcompras.com"], adaptadores: ["bll"] },
  { id: "banrisul", nome: "Banrisul", nomes: /Banrisul/i, hosts: ["pregaobanrisul.com.br"], adaptadores: ["banrisul"] },
  { id: "cemig", nome: "Cemig", nomes: /Cemig/i, hosts: ["cemig.com.br"], adaptadores: ["cemig"] },
  { id: "itaipu", nome: "Itaipu", nomes: /Itaipu/i, hosts: ["compras.itaipu.gov.br"], adaptadores: ["itaipu"] },
  { id: "petrobras", nome: "Petrobras (Petronect)", nomes: /Petronect|Petrobras/i, hosts: ["petronect.com.br"], adaptadores: ["petrobras"] },
  { id: "correios", nome: "Correios", nomes: /Correios/i, hosts: ["correios.com.br"], adaptadores: ["correios"] },
  { id: "caixa", nome: "Caixa Econômica Federal", nomes: /Caixa Econ[oô]mica/i, adaptadores: ["caixa_imoveis"] },
  { id: "sebrae", nome: "SEBRAE", nomes: /SEBRAE/i, adaptadores: ["sebrae"] },
  { id: "sest_senat", nome: "SEST SENAT", nomes: /SEST( e)? ?SENAT/i, hosts: ["sestsenat.org.br"], adaptadores: ["sest_senat"] },
  { id: "firjan", nome: "FIRJAN", nomes: /FIRJAN/i, hosts: ["firjan.com.br"], adaptadores: ["firjan"] },
  { id: "fiesc", nome: "FIESC", nomes: /\bFIESC\b/i, hosts: ["fiesc.com.br"], adaptadores: ["fiesc"] },
  { id: "fieb", nome: "FIEB", nomes: /\bFIEB\b/i, hosts: ["fieb.org.br"], adaptadores: ["fieb"] },
  { id: "fiems", nome: "FIEMS", nomes: /\bFIEMS\b/i, hosts: ["fiems.com.br"], adaptadores: ["fiems"] },
  { id: "fiemg", nome: "FIEMG", nomes: /\bFIEMG\b/i, hosts: ["fiemg.com.br"], adaptadores: ["fiemg"] },
  { id: "fiec", nome: "FIEC", nomes: /\bS?FIEC\b|Ind[uú]strias do Estado do Cear/i, hosts: ["sfiec.org.br"], adaptadores: ["sfiec"] },
  // 27/12: Sistema Indústria do ES, SENAI CETIQT (RJ) e PI ligados (scripts/fontes/README.md).
  { id: "findes", nome: "FINDES", nomes: /\bFINDES\b/i, hosts: ["findes.org.br"], adaptadores: ["findes"] },
  { id: "cetiqt", nome: "SENAI CETIQT", nomes: /CETIQT/i, hosts: ["cetiqt.senai.br"], adaptadores: ["cetiqt"] },
  { id: "fiepi", nome: "FIEPI", nomes: /\bFIEPI\b/i, hosts: ["fiepi.com.br"], adaptadores: ["fiepi"] },
  { id: "tce_ce", nome: "TCE-CE (municípios)", nomes: /TCE[- ]?CE\b|Contas do Estado do Cear/i, hosts: ["tce.ce.gov.br"], adaptadores: ["tce_ce"] },
  // 26/12: fontes ligadas no mesmo dia (scripts/fontes/README.md); sem estas linhas o quadro as mostrava como "a fazer".
  { id: "tce_se", nome: "TCE-SE (municípios)", nomes: /TCE[- ]?SE\b|Contas do Estado de Sergipe/i, hosts: ["tce.se.gov.br"], adaptadores: ["tce_se"] },
  // TCE-RN: em FONTES_PULAR desde 26/12/2026 (IP fora do Brasil bloqueado); statusDaFonte já o mostra como bloqueada.
  { id: "tce_rn", nome: "TCE-RN (Licita Fácil, municípios)", nomes: /TCE[- ]?RN\b|Contas do Estado do Rio Grande do Norte|Licita F[aá]cil/i, hosts: ["tce.rn.gov.br"], adaptadores: ["tce_rn"] },
  { id: "csc_am", nome: "CSC/AM — concorrências do Governo do AM", nomes: /Servi[cç]os Compartilhados do Amazonas/i, hosts: ["csc.am.gov.br"], adaptadores: ["csc_am"] },
  { id: "contrata_mais_brasil", nome: "Contrata+Brasil (Marketplace do Governo Federal)", nomes: /Contrata ?\+ ?Brasil|Contrata Mais Brasil/i, hosts: ["contratamaisbrasil.sistema.gov.br"], adaptadores: ["contrata_mais_brasil"] },
  { id: "portal_compras_publicas", nome: "Portal de Compras Públicas (processos que o portal não envia ao PNCP)", nomes: /^Compras P[uú]blicas$|Portal de Compras P[uú]blicas/i, hosts: ["portaldecompraspublicas.com.br"], adaptadores: ["pcp"] },
  { id: "dom_manaus", nome: "DOM Manaus", adaptadores: ["diario-dom-manaus"] },
  // Bloqueadas: não coletar.
  { id: "compras_mg", nome: "Portal de Compras MG", nomes: /Compras (MG|Minas)|Portal de Compras MG/i, hosts: ["compras.mg.gov.br"], bloqueio: "robots.txt proíbe tudo" },
  { id: "fiergs_fiep", nome: "FIERGS e FIEP (portais Paradigma do RS e do PR)", nomes: /FIERGS|\bFIEP\b/i, hosts: ["sistemafiergs.org.br", "sistemafiep.org.br"], bloqueio: "anti-robô (HTTP 403 com desafio JavaScript) no portal de compras; não forjamos navegador" },
  { id: "licitanet", nome: "Licitanet", nomes: /Licitanet/i, hosts: ["licitanet.com.br"], bloqueio: "recusa robô (HTTP 403); os editais já chegam pelo PNCP" },
  { id: "licitar_digital", nome: "Licitar Digital", nomes: /Licitar Digital/i, hosts: ["licitardigital.com.br"], bloqueio: "recusa robô (HTTP 403); os editais já chegam pelo PNCP" },
  { id: "bnc", nome: "BNC - Bolsa Nacional de Compras", nomes: /\bBNC\b|Bolsa Nacional de Compras/i, hosts: ["bnc.org.br", "bnccompras.com"], bloqueio: "reCAPTCHA no filtro de busca" },
  // Avaliados em 26/12 e deixados de fora (o porquê de cada um está em scripts/fontes/README.md).
  { id: "tces_avaliados", nome: "Tribunais de Contas avaliados e fora (PR, RS, SP, PE, MT, MS, PB, BA, TCM-BA, MA, AL, RJ, TCM-PA)", bloqueio: "sem lista aberta de editais em aberto, captcha/anti-robô ou só dado depois da homologação (README)" },
  { id: "e_compras_am", nome: "E-Compras AM (pregões do Governo do AM)", nomes: /E-?Compras AM|Compras Amazonas/i, hosts: ["e-compras.am.gov.br"], bloqueio: "robots.txt proíbe tudo; as concorrências do Estado entram pelo csc_am" },
  { id: "compras_manaus", nome: "Compras Manaus", nomes: /Compras Manaus/i, hosts: ["compras.manaus.am.gov.br"], bloqueio: "geobloqueio: só responde de IP no Brasil (precisa de runner no Brasil)" },
  { id: "caixa_escolar_mg", nome: "Caixas Escolares de MG", nomes: /Caixa Escolar/i, hosts: ["caixaescolar.educacao.mg.gov.br"], bloqueio: "compras só no SGD, com login de fornecedor" },
  { id: "licitacoes_e", nome: "Licitações-e (Banco do Brasil)", nomes: /Licita[cç][oõ]es-e/i, hosts: ["licitacoes-e.com.br", "licitacoes-e2.bb.com.br"], bloqueio: "captcha (Cloudflare Turnstile) antes de cada busca" },
  { id: "pe_integrado", nome: "PE Integrado", nomes: /PE Integrado/i, hosts: ["peintegrado.pe.gov.br"], bloqueio: "avaliado: os órgãos do Estado já publicam no PNCP e a lista não traz CNPJ (duplicaria)" },
  { id: "bec_sp", nome: "BEC-SP", nomes: /\bBEC\b|Bolsa Eletr[oô]nica de Compras/i, hosts: ["bec.sp.gov.br"], bloqueio: "pregão com captcha; dispensa e convite avaliados em 26/12 sem oferta atual (README)" },
  // A fazer.
  { id: "tces", nome: "Tribunais de Contas ainda não avaliados (AC, AP)", nomes: /^TC[EM]|Tribunal de Cont/i, prioridade: "media", acao: "Conferir se o TCE publica a lista de licitações dos municípios em aberto (modelo scripts/fontes/tce_ce.js) e o robots.txt." },
  { id: "bbmnet", nome: "BBMNET (área pública)", nomes: /BBMNet/i, hosts: ["bbmnet.com.br"], prioridade: "media", acao: "O robots.txt libera: ler a vitrine pública." },
  { id: "estaduais_principais", nome: "Portais estaduais (SIGA RJ/ES, Compras RS, ComprasNet GO, SEPLAG MT, e-Compras Curitiba)", nomes: /SIGA|ComprasRS|Procergs|ComprasNet Goi|SISLOG|SEPLAG|Compras Curitiba/i, prioridade: "media", acao: "Medir quanto já chega pelo PNCP antes de construir." },
  { id: "sistema_s", nome: "Sistema S que faltam (SESC, SESI/SENAI das outras UFs, Senac nacional, FIEMT)", nomes: /\bSESC\b|\bSESI\b|SENAI|FIEMT|^Senac$/i, prioridade: "media", acao: "Muitos usam o motor Paradigma: conferir e somar em scripts/fontes/paradigma_wbc.js." },
  { id: "estatais_federais", nome: "Estatais federais (Eletrobras, Eletronorte, Chesf, Infraero, EPE, Grupo Hospitalar Conceição)", nomes: /Eletrobras|Eletronorte|Chesf|Hidrel[eé]trica do S[aã]o Francisco|Infraero|\bEPE\b|Hospitalar Concei/i, prioridade: "media", acao: "Conferir o portal de compras de cada uma e o que fica fora do PNCP." },
  { id: "estatais_estaduais", nome: "Estatais estaduais (Sabesp, Copasa, CASAN, Cesan, CETESB, EMTU-SP, DER-SP, CEB)", nomes: /Sabesp|Copasa|CASAN|Cesan|CETESB|Ambiental do Estado de S[aã]o Paulo|EMTU|DER-?SP|\bCEB\b/i, prioridade: "media", acao: "Sabesp e Copasa primeiro." },
  { id: "marketplace_comprasgov", nome: "Cotação / Marketplace do Compras.gov", prioridade: "media", acao: "Dispensas pequenas que não aparecem como edital. Ver se a API de dados abertos traz." },
  { id: "compras_estaduais", nome: "Outros portais estaduais (Compras AC, AP, CE, DF, MA, MS, PR, PB, PA, PI, RN, RO, SC, SE, TO, ComprasNet BA)", nomes: /^Compras |^ComprasNet Bahia|^Portal de Compras (SC|- Rede)/i, prioridade: "baixa", acao: "Medir a lacuna contra o PNCP antes." },
  { id: "banpara", nome: "Banpará", nomes: /Banpar/i, prioridade: "baixa", acao: "Conferir o portal de compras." },
  { id: "apoiocotacoes", nome: "Cotações de Organizações Sociais (apoiocotacoes)", hosts: ["apoiocotacoes.com.br"], prioridade: "baixa", acao: "Conferir robots.txt e termos." },
  { id: "sicx", nome: "SICX / SlicX", nomes: /S[Ll]?ICX/i, prioridade: "baixa", acao: "Medir o volume (está na lista de novidades a vigiar)." },
  { id: "fundacoes", nome: "Fundações e hospitais (FAMESP, FUNDEP, FUNCAMP, HC-FMUSP, PUC-SP, e-LIC, Licitapira)", nomes: /FAMESP|FUNDEP|FUNCAMP|HC-FMUSP|Hospital das Cl[ií]nicas|PUC|Funda[cç][aã]o|e-LIC|Licitapira/i, prioridade: "baixa", acao: "Baixo volume; só se sobrar tempo." },
];
// shortcut: peso fixo para quem não tem volume medido no PNCP; trocar por contagem real quando houver amostra por fonte.
const PESO = { alta: 100, media: 30, baixa: 0 };

// ---------- inventário ----------
const normalizarHost = (h) => String(h || "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
const hostDoLink = (link) => { try { return normalizarHost(new URL(String(link)).hostname); } catch { return null; } };
// Mesmo portal: igual ou subdomínio (api.bll.org.br cobre bll.org.br e vice-versa).
const mesmoHost = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

function arquivosDosRobos(raiz = RAIZ) {
  const pastaFontes = path.join(raiz, "scripts", "fontes");
  const fontes = fs.readdirSync(pastaFontes).filter((a) => a.endsWith(".js") && !a.endsWith(".test.js") && !AJUDANTES.has(a)).map((a) => path.join(pastaFontes, a));
  return [...COLETORES.map((a) => path.join(raiz, "scripts", a)).filter((a) => fs.existsSync(a)), ...fontes];
}

// textos = { arquivo: conteúdo } dos robôs; workflows = [conteúdo]. Puro, para testar.
function inventario(textos, workflows) {
  const ids = new Set(), hosts = new Set(), pulados = new Set();
  for (const texto of Object.values(textos)) {
    for (const m of texto.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
      const h = normalizarHost(m[1]);
      if (!HOST_IGNORADO.test(h)) hosts.add(h);
    }
    // Registros de adaptadores: `  aadc: require(...)`, `  "diario-aam": { modulo: require(...)`, `fiemg: require(...).fiemg`.
    for (const m of texto.matchAll(/"?([a-z][a-z0-9_-]*)"?:\s*(?:\{\s*modulo:\s*)?require\(/g)) ids.add(m[1]);
    // Diários SIGPub: ["amupe", "PE", "..."] e os próprios: { sc: DIARIO_SC, "amm-mt": DIARIO_AMM_MT }.
    for (const m of texto.matchAll(/\["([a-z][a-z0-9-]*)",\s*"[A-Z]{2}",\s*"/g)) ids.add(m[1]);
    for (const m of texto.matchAll(/DIARIOS_PROPRIOS\s*=\s*\{([^}]*)\}/g)) for (const k of m[1].matchAll(/"?([a-z][a-z0-9-]*)"?:/g)) ids.add(k[1]);
  }
  for (const w of workflows) for (const m of w.matchAll(/^\s*(?:FONTES|DIARIOS)_PULAR:\s*["']?([^"'\n]+)/gm)) for (const id of m[1].split(",")) if (id.trim()) pulados.add(id.trim());
  return { ids: [...ids].sort(), hosts: [...hosts].sort(), pulados: [...pulados].sort() };
}

function lerInventario(raiz = RAIZ) {
  const textos = Object.fromEntries(arquivosDosRobos(raiz).map((a) => [path.basename(a), fs.readFileSync(a, "utf8")]));
  const pasta = path.join(raiz, ".github", "workflows");
  const workflows = fs.readdirSync(pasta).filter((a) => /\.ya?ml$/.test(a)).map((a) => fs.readFileSync(path.join(pasta, a), "utf8"));
  return inventario(textos, workflows);
}

function statusDaFonte(f, inv) {
  if (f.bloqueio) return { status: "bloqueada", motivo: f.bloqueio };
  if (f.adaptadores?.length) {
    const temos = f.adaptadores.filter((id) => inv.ids.includes(id));
    if (temos.length && temos.every((id) => inv.pulados.includes(id))) return { status: "bloqueada", motivo: "geobloqueio: só responde de IP no Brasil (robô pronto, pulado no workflow)" };
    if (temos.length) return { status: "coletando", motivo: `robô ${temos.join(", ")}` };
    return { status: "a fazer", motivo: "" };
  }
  if (f.pelo) return { status: "coletando", motivo: f.pelo };
  return { status: "a fazer", motivo: "" };
}

// ---------- candidatas ----------
// Só o grupo "User-agent: *". shortcut: ignora Allow e curingas; basta para dizer "pode ou não" a uma página.
function robotsPermite(texto, caminho) {
  let doGrupo = false, lendoAgentes = false;
  const proibidos = [];
  for (const bruta of String(texto || "").split(/\r?\n/)) {
    const linha = bruta.replace(/#.*/, "").trim();
    const [, campo, valor] = linha.match(/^([A-Za-z-]+)\s*:\s*(.*)$/) || [];
    if (!campo) continue;
    if (/^user-agent$/i.test(campo)) { if (!lendoAgentes) doGrupo = false; lendoAgentes = true; if (valor.trim() === "*") doGrupo = true; continue; }
    lendoAgentes = false;
    if (doGrupo && /^disallow$/i.test(campo) && valor.trim()) proibidos.push(valor.trim());
  }
  return !proibidos.some((p) => caminho.startsWith(p));
}

const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'", nbsp: " " };
const decodificar = (t) => t.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, e) => ENTIDADES[e]).replace(/\s+/g, " ").trim();

// HTML da página da Effecti -> { federais: [...], estaduais: [...], municipais: [...] } (nomes sem repetição).
function lerEffecti(html) {
  const grupos = { federais: [], estaduais: [], municipais: [] };
  const partes = String(html).split(/id="grupo-portais-(federais|estaduais|municipais)"/);
  for (let i = 1; i < partes.length; i += 2) {
    const nomes = [...partes[i + 1].matchAll(/<td>([^<]+)<\/td><\/tr>/g)].map((m) => decodificar(m[1])).filter(Boolean);
    grupos[partes[i]] = [...new Set([...grupos[partes[i]], ...nomes])];
  }
  return grupos;
}

async function buscarEffecti(buscar = globalThis.fetch) {
  const opcoes = () => ({ headers: { "User-Agent": AGENTE }, signal: globalThis.AbortSignal.timeout(30000) });
  const robots = await buscar(new URL("/robots.txt", EFFECTI), opcoes());
  // Só segue com robots.txt lido (e permitindo) ou inexistente (404); erro do servidor conta como proibido.
  if (!robots.ok && robots.status !== 404) return { ok: false, erro: `robots.txt HTTP ${robots.status}: página não buscada` };
  if (robots.ok && !robotsPermite(await robots.text(), new URL(EFFECTI).pathname)) return { ok: false, erro: "robots.txt não permite a página" };
  const r = await buscar(EFFECTI, opcoes());
  if (!r.ok) return { ok: false, erro: `HTTP ${r.status}` };
  const grupos = lerEffecti(await r.text());
  const total = Object.values(grupos).reduce((t, g) => t + g.length, 0);
  return total ? { ok: true, grupos } : { ok: false, erro: "a página mudou: nenhum portal lido" };
}

// Hosts dos links de origem dos editais do PNCP (sem as linhas "fonte:", que são nossas). Keyset pela chave primária.
// Para só na página vazia (o PostgREST pode devolver menos que o limite antes do fim). Timeout: repete a página com a
// metade do tamanho, que fica valendo dali em diante; se falhar de novo, o erro sobe.
const PAGINA_PNCP = 1000;
const ehTimeout = (e) => /timeout|timed out|57014|abort/i.test(String(e?.message || e) + String(e?.name || ""));
async function lerLinksPncp(rest, maxPaginas = MAX_PAGINAS_PNCP) {
  const links = [];
  let ultima = "", paginas = 0, completo = true, tamanho = PAGINA_PNCP;
  const pagina = async (limite) => {
    const filtro = ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : "";
    return (await rest(`oportunidades_abertas?select=chave,link:dado->>linkSistemaOrigem&chave=not.like.fonte:*${filtro}&order=chave&limit=${limite}`)).json();
  };
  for (;;) {
    if (paginas >= maxPaginas) { completo = false; break; }
    let lote;
    try { lote = await pagina(tamanho); } catch (e) {
      if (!ehTimeout(e) || tamanho <= 1) throw e;
      tamanho = Math.ceil(tamanho / 2);
      lote = await pagina(tamanho);
    }
    paginas += 1;
    if (!lote.length) break;
    for (const l of lote) links.push(l.link);
    ultima = lote[lote.length - 1].chave;
  }
  return { links, completo };
}

function contarHosts(links) {
  const contagem = new Map();
  for (const l of links) {
    const h = l && hostDoLink(l);
    if (h) contagem.set(h, (contagem.get(h) || 0) + 1);
  }
  return contagem;
}

// ---------- priorização (pura) ----------
// inv = inventario(); effecti = { ok, grupos } ou { ok: false }; hostsPncp = Map host -> editais; fontes = FONTES.
function priorizar({ inv, effecti, hostsPncp = new Map(), fontes = FONTES }) {
  const itens = fontes.map((f) => ({ id: f.id, nome: f.nome, ...statusDaFonte(f, inv), prioridade: f.prioridade || "baixa", acao: f.acao || "", volume: 0, origem: new Set(["lista curada"]), effecti: [] }));
  const porId = Object.fromEntries(itens.map((i) => [i.id, i]));

  for (const [host, n] of hostsPncp) {
    const f = fontes.find((x) => (x.hosts || []).some((h) => mesmoHost(host, h)));
    if (f) { porId[f.id].volume += n; porId[f.id].origem.add("PNCP"); continue; }
    if (inv.hosts.some((h) => mesmoHost(host, h))) continue;
    if (n < MIN_EDITAIS_HOST) continue;
    porId[`host:${host}`] = { id: `host:${host}`, nome: host, status: "a fazer", motivo: "", prioridade: "baixa", volume: n, origem: new Set(["PNCP"]), effecti: [],
      acao: "Portal onde a disputa acontece. Conferir se tem lista pública de editais fora do PNCP e o robots.txt." };
    itens.push(porId[`host:${host}`]);
  }

  const avaliar = [], municipaisPorUf = {};
  if (effecti?.ok) {
    for (const [grupo, nomes] of Object.entries(effecti.grupos)) {
      for (const nome of nomes) {
        const f = fontes.find((x) => x.nomes && x.nomes.test(nome));
        if (f) { porId[f.id].origem.add("Effecti"); porId[f.id].effecti.push(nome); continue; }
        if (grupo === "municipais") { const uf = (nome.match(/ - ([A-Z]{2})$/) || [])[1] || "?"; municipaisPorUf[uf] = (municipaisPorUf[uf] || 0) + 1; continue; }
        avaliar.push({ nome, grupo });
      }
    }
  }

  const pontos = (i) => i.volume + PESO[i.prioridade];
  const rotulo = (p) => (p >= PESO.alta ? "alta" : p >= PESO.media ? "media" : "baixa");
  const limpar = (i) => ({ id: i.id, nome: i.nome, status: i.status, motivo: i.motivo, acao: i.acao, volume: i.volume, origem: [...i.origem], effecti: i.effecti.slice(0, 5), pontos: pontos(i), prioridade: rotulo(pontos(i)) });
  const hostsNovos = itens.filter((i) => i.id.startsWith("host:")).sort((a, b) => b.volume - a.volume);
  const corte = new Set(hostsNovos.slice(MAX_HOSTS_NOVOS).map((i) => i.id));
  const afazer = itens.filter((i) => i.status === "a fazer" && !corte.has(i.id)).map(limpar)
    .sort((a, b) => b.pontos - a.pontos || a.nome.localeCompare(b.nome, "pt-BR"));
  return {
    afazer,
    bloqueadas: itens.filter((i) => i.status === "bloqueada").map(limpar),
    coletando: itens.filter((i) => i.status === "coletando").map(limpar),
    avaliar,
    municipaisPorUf,
  };
}

// ---------- rodada ----------
async function rodar({ agora = Date.now(), buscar = globalThis.fetch, rest = SIMULAR ? null : require("./supabase_dados").restFetch,
  salvar = SIMULAR ? null : (e) => require("./supabase_dados").salvarBlob("dados_robo", CHAVE, e),
  lerAnterior = SIMULAR ? async () => null : () => require("./supabase_dados").buscarBlob("dados_robo", CHAVE), inv = lerInventario() } = {}) {
  const effecti = await buscarEffecti(buscar).catch((e) => ({ ok: false, erro: String(e.message).slice(0, 120) }));
  let pncp = { ok: false, erro: "SIMULAR: sem banco" }, hostsPncp = new Map();
  if (rest) {
    try {
      const { links, completo } = await lerLinksPncp(rest);
      hostsPncp = contarHosts(links);
      // porHost: guardado para a próxima rodada reaproveitar se a leitura do PNCP falhar.
      const porHost = Object.fromEntries([...hostsPncp].sort((a, b) => b[1] - a[1]).slice(0, MAX_HOSTS_GUARDADOS));
      pncp = { ok: true, editais: links.length, comLink: links.filter(Boolean).length, hosts: hostsPncp.size, completo, porHost };
    } catch (e) {
      const erro = String(e.message).slice(0, 120);
      // Falhou: mantém o bloco do registro anterior em vez de gravar o volume zerado.
      const anterior = await Promise.resolve().then(lerAnterior).catch(() => null);
      if (anterior?.pncp?.porHost) {
        pncp = { ...anterior.pncp, erroAgora: erro, reaproveitadoDe: anterior.pncp.reaproveitadoDe || anterior.em };
        hostsPncp = new Map(Object.entries(anterior.pncp.porHost));
      } else pncp = { ok: false, erro };
    }
  }
  const r = priorizar({ inv, effecti, hostsPncp });
  const estado = {
    em: new Date(agora).toISOString(),
    inventario: { adaptadores: inv.ids.length, hosts: inv.hosts.length, pulados: inv.pulados },
    effecti: effecti.ok ? { ok: true, total: Object.values(effecti.grupos).reduce((t, g) => t + g.length, 0), porGrupo: Object.fromEntries(Object.entries(effecti.grupos).map(([g, n]) => [g, n.length])) } : effecti,
    pncp,
    ...r,
  };
  if (salvar) await salvar(estado);
  console.log(`${LOG} ${JSON.stringify({ afazer: r.afazer.length, bloqueadas: r.bloqueadas.length, coletando: r.coletando.length, avaliar: r.avaliar.length, effecti: estado.effecti.ok ? estado.effecti.total : estado.effecti.erro, pncp: pncp.ok ? pncp.hosts : pncp.erro })}`);
  for (const i of r.afazer.slice(0, SIMULAR ? 40 : 10)) console.log(`${LOG} ${i.prioridade.padEnd(5)} ${String(i.volume).padStart(5)}  ${i.nome}`);
  return estado;
}

if (require.main === module) {
  rodar().catch((e) => { console.error(`${LOG} ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { FONTES, inventario, lerInventario, statusDaFonte, robotsPermite, lerEffecti, contarHosts, lerLinksPncp, priorizar, rodar, mesmoHost };
