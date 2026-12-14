// Adaptador do Portal de Licitações do TCE-CE (municípios do Ceará), contrato em scripts/fontes/README.md.
// A IN 04/2015-TCM obriga todo órgão municipal do CE (prefeitura, câmara, autarquia, consórcio) a cadastrar ali
// toda licitação; o portal é de livre acesso, sem login nem captcha na consulta (o captcha é só do login do
// jurisdicionado).
//
// De onde vêm os dados (conferido em 30/11/2026):
//   robots.txt de municipios-licitacoes.tce.ce.gov.br: "Allow: /", proíbe só /captcha/, /verificaCaptcha e
//   /*/baixarArquivo/ (por isso o adaptador não baixa nem linka os arquivos do processo).
//   1. GET https://municipios-licitacoes.tce.ce.gov.br/index.php/licitacao/abertas/page/N/mun/000
//      HTML com ~50 linhas por página (todos os municípios), ordenado pela data de abertura, da mais distante
//      para a mais antiga. Colunas: Licitação (link .../detalhes/proc/<proc>/licit/<licit>), Município, Objeto,
//      Data de Publicação, Data de Abertura, Reabertura, Valor Estimado.
//      "Abertas" do portal inclui processos de 2012 que o município nunca fechou: aberto aqui = abertura (ou
//      reabertura) hoje ou depois. A leitura para quando a página inteira tem abertura anterior a
//      hoje - JANELA_REABERTURA_DIAS (reaberturas vistas até ~50 dias depois da abertura original).
//   2. Detalhe (.../licitacao/detalhes/proc/<proc>/licit/<licit>): ente ("FORTALEZA | Prefeitura Municipal"),
//      modalidade, situação, hora da abertura, local da disputa, órgãos, nº do processo administrativo e "Forma de
//      Publicação" (diário, jornal, PNCP...). Nomes de servidores da página não são lidos.
//   O portal não informa CNPJ do órgão: a deduplicação por CNPJ do coletor não se aplica. Amostra de 30/11/2026:
//   19 de 20 abertas já estavam no PNCP, e só 11 delas diziam isso em "Forma de Publicação". Por isso o listar()
//   cruza com as linhas do PNCP do CE já gravadas em oportunidades_abertas (município + ano + número, com o objeto
//   como confirmação) e devolve a duplicata com aberto=false (sai do banco). pncpDeclarado fica só informativo.
// Dados abertos: api-dados-abertos.tce.ce.gov.br tem municípios, órgãos, pessoal e contas, sem licitações (30/11).
const { decodificar, textoDoHtml, dataBr, agoraBrasilia } = require("./html_texto");
const { limparEspacos } = require("./comum");

const BASE = "https://municipios-licitacoes.tce.ce.gov.br";
const URL_PAGINA = (n) => `${BASE}/index.php/licitacao/abertas/page/${n}/mun/000`;
const JANELA_REABERTURA_DIAS = 60;
// ~25 páginas cobrem a janela em 30/11/2026; o teto só protege de laço se o portal mudar a ordem.
const MAX_PAGINAS = 45;
const FONTE = {
  id: "tce_ce",
  nome: "TCE-CE — Portal de Licitações dos municípios do Ceará",
  portal: "Portal de Licitações do TCE-CE",
  paginaOficial: `${BASE}/index.php/licitacao/abertas`,
};
// Fonte com vários órgãos: o órgão vai em cada item; sem CNPJ (o portal não informa).
const ORGAO = { nome: "Municípios do Ceará (Portal de Licitações do TCE-CE)", cnpj: null, uf: "CE", municipio: "" };

const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

// Página da listagem -> [{ proc, licit, numero, municipio, objeto, publicacao, abertura, reabertura, valor }].
function lerListagem(html) {
  const corpo = /<tbody>([\s\S]*?)<\/tbody>/i.exec(html);
  if (!corpo) throw new Error("TCE-CE: a listagem de licitações abertas veio sem tabela (a estrutura mudou?)");
  const linhas = [];
  for (const tr of corpo[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    const link = /\/licitacao\/detalhes\/proc\/(\d+)\/licit\/(\d+)/.exec(tds[0] || "");
    if (tds.length < 7 || !link) continue;
    linhas.push({
      proc: link[1],
      licit: link[2],
      numero: textoDoHtml(tds[0]),
      municipio: textoDoHtml(tds[1]),
      objeto: textoDoHtml(tds[2]),
      publicacao: dataBr(textoDoHtml(tds[3])),
      abertura: dataBr(textoDoHtml(tds[4])),
      reabertura: dataBr(textoDoHtml(tds[5])),
      valor: textoDoHtml(tds[6]),
    });
  }
  return linhas;
}

const temProxima = (html) => /Pr[oó]xima\s*&gt;/i.test(html);

// "027/2026CP", "CE126/2026SEINF", "07.014/2026" -> ano 2026; sem ano no número, o da publicação.
function anoDoNumero(numero, publicacao) {
  const m = /(?:^|\D)(20\d{2})(?!\d)/.exec(numero);
  return m ? Number(m[1]) : publicacao ? Number(publicacao.slice(0, 4)) : null;
}

// Linha da listagem -> item normalizado. Prazo = reabertura, se houver; senão abertura.
function itemDaLinha(l, hojeIso = agoraBrasilia().slice(0, 10)) {
  const prazo = l.reabertura || l.abertura;
  return {
    idExterno: l.licit,
    aberto: Boolean(prazo) && prazo.slice(0, 10) >= hojeIso,
    objeto: l.objeto,
    modalidade: null,
    processo: l.numero,
    numero: l.numero,
    ano: anoDoNumero(l.numero, l.publicacao),
    publicacao: l.publicacao,
    encerramento: prazo,
    valorEstimado: l.valor || null,
    orgao: { nome: `Município de ${l.municipio}`, cnpj: null, uf: "CE", municipio: l.municipio },
    linkOficial: `${BASE}/index.php/licitacao/detalhes/proc/${l.proc}/licit/${l.licit}`,
    linkEdital: null,
    versao: `${l.publicacao}|${l.abertura}|${l.reabertura || ""}`,
  };
}

const semAcento = (txt) => limparEspacos(String(txt ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " "));

// "08.017/2026-CE" e "08.017" (ano à parte no PNCP), "CE131/2026SEINF" e "131/2026", "P.E 008 2026" e
// "PE0082026SESA": só os dígitos, sem o ano no começo ou no fim e sem zeros à esquerda.
function chaveNumero(numero, ano) {
  let d = String(numero ?? "").replace(/\D/g, "");
  const a = String(ano ?? "");
  if (a && d.length > a.length && d.endsWith(a)) d = d.slice(0, -a.length);
  else if (a && d.length > a.length && d.startsWith(a)) d = d.slice(a.length);
  return d.replace(/^0+/, "");
}

const PALAVRAS_VAZIAS = new Set("CONTRATACAO EMPRESA ESPECIALIZADA AQUISICAO AQUISICOES PRESTACAO SERVICOS REGISTRO PRECOS FUTURA FUTURAS EVENTUAL EVENTUAIS VISANDO PARA MUNICIPIO MUNICIPAL SECRETARIA DESTINADOS DESTINADAS ATENDER".split(" "));
const palavrasDoObjeto = (objeto) => new Set(semAcento(objeto).split(" ").filter((p) => p.length > 4 && !PALAVRAS_VAZIAS.has(p)).slice(0, 8));

// Linhas do PNCP do CE ({ municipio, numero, ano, objeto }) -> índice por município|ano.
function indicePncp(linhas) {
  const indice = new Map();
  for (const l of linhas) {
    const k = `${semAcento(l.municipio)}|${Number(l.ano) || ""}`;
    if (!indice.has(k)) indice.set(k, []);
    indice.get(k).push({ num: chaveNumero(l.numero, l.ano), objeto: semAcento(l.objeto).slice(0, 60), palavras: palavrasDoObjeto(l.objeto) });
  }
  return indice;
}

// Mesmo município e ano, e: mesmo número com pelo menos 2 palavras do objeto em comum, ou o mesmo começo de objeto.
// O número sozinho não basta: "PE 008/2026" e "CE 008/2026" do mesmo município são processos diferentes.
function duplicadoNoPncp(item, indice) {
  const candidatos = indice.get(`${semAcento(item.orgao.municipio)}|${item.ano || ""}`) || [];
  const num = chaveNumero(item.numero, item.ano);
  const objeto = semAcento(item.objeto).slice(0, 60);
  const palavras = palavrasDoObjeto(item.objeto);
  return candidatos.some((c) => (num && c.num === num && [...palavras].filter((p) => c.palavras.has(p)).length >= 2) || (objeto.length >= 40 && c.objeto === objeto));
}

// Linhas do PNCP do CE já gravadas pelo robô do PNCP. Sem a chave do banco (SIMULAR, teste) não cruza.
async function linhasPncpDoCeara() {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { restFetch } = require("../supabase_dados");
  const linhas = [];
  // 14/12: página de 1000 estourava o statement timeout (57014) e derrubava o robô de fontes; repete pela metade.
  let limite = 1000;
  for (let ultima = ""; ;) {
    const filtro = ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : "";
    let pagina;
    try {
      pagina = await (await restFetch(`oportunidades_abertas?select=chave,municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto&uf=eq.CE&numero_controle_pncp=not.is.null&order=chave.asc&limit=${limite}${filtro}`)).json();
    } catch (e) {
      if (limite <= 25 || !/57014|statement timeout/.test(String(e && e.message))) throw e;
      limite = Math.ceil(limite / 2);
      console.warn(`[tce_ce] timeout lendo o PNCP do CE; repetindo com ${limite} linhas.`);
      continue;
    }
    linhas.push(...pagina);
    if (pagina.length < limite) return linhas;
    ultima = pagina[pagina.length - 1].chave;
  }
}

async function listar({ cliente, tempoRestanteMs = () => Infinity, hojeIso = agoraBrasilia().slice(0, 10), linhasPncp }) {
  const limite = somarDias(hojeIso, -JANELA_REABERTURA_DIAS);
  const porId = new Map();
  for (let pagina = 1; pagina <= MAX_PAGINAS && tempoRestanteMs() > 20000; pagina++) {
    const html = await cliente.texto(URL_PAGINA(pagina));
    const linhas = lerListagem(html);
    if (pagina === 1 && !linhas.length) throw new Error("TCE-CE: primeira página da listagem sem licitações (a estrutura mudou?)");
    // A paginação pode andar entre um pedido e outro: o mesmo processo em duas páginas fica uma vez só.
    for (const l of linhas) if (!porId.has(l.licit)) porId.set(l.licit, itemDaLinha(l, hojeIso));
    if (!temProxima(html) || linhas.every((l) => (l.abertura || "") < limite)) break;
  }
  const pncp = linhasPncp === undefined ? await linhasPncpDoCeara() : linhasPncp;
  if (!pncp) return [...porId.values()];
  const indice = indicePncp(pncp);
  // Duplicata sai como "fechada": o coletor apaga a linha que já tinha gravado e não lê o detalhe.
  return [...porId.values()].map((item) => (item.aberto && duplicadoNoPncp(item, indice) ? { ...item, aberto: false, duplicadoPncp: true } : item));
}

// Página do detalhe -> campos que a listagem não tem.
function lerDetalhe(html) {
  const campo = (rotulo) => {
    const m = new RegExp(`<strong[^>]*>\\s*${rotulo}\\s*:?\\s*</strong>([\\s\\S]*?)(?=<strong|</p>)`, "i").exec(html);
    return m ? textoDoHtml(m[1]) : "";
  };
  const ente = /<h2>([^<|]+)\|\s*([^<]+)<\/h2>/i.exec(html);
  const formas = /Forma de Publica[cç][aã]o<\/h4>([\s\S]*?)<\/ul>/i.exec(html);
  const orgaos = /<h4[^>]*>\s*[ÓO]rg[aã]os\s*<\/h4>([\s\S]*?)<\/ul>/i.exec(html);
  if (!campo("Modalidade") && !campo("Situa[cç][aã]o")) throw new Error("detalhe sem modalidade nem situação (a estrutura mudou?)");
  return {
    ente: ente ? textoDoHtml(ente[2]) : "",
    municipio: ente ? textoDoHtml(ente[1]) : "",
    modalidade: campo("Modalidade") || null,
    situacao: campo("Situa[cç][aã]o"),
    abertura: dataBr(campo("Data de Abertura")),
    hora: campo("Hora da Abertura"),
    local: campo("Local"),
    processo: campo("N[ºo°] do Processo Administrativo"),
    orgaos: orgaos ? [...orgaos[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => textoDoHtml(m[1])).filter(Boolean) : [],
    pncpDeclarado: Boolean(formas) && /Especifica[cç][aã]o:\s*<\/mark>[^<]*\bPNCP\b/i.test(decodificar(formas[1])),
  };
}

// Junta a hora ("09:00") ao dia do prazo; o prazo da listagem (reabertura) vale mais que a abertura do detalhe.
function comHora(prazo, hora) {
  const h = /^(\d{1,2})[:h](\d{2})/.exec(hora || "");
  return prazo && h ? `${prazo.slice(0, 10)}T${h[1].padStart(2, "0")}:${h[2]}:00` : prazo;
}

function itemComDetalhe(item, d) {
  const orgaoNome = [d.ente && `${d.ente} de ${d.municipio || item.orgao.municipio}`, d.orgaos.join("; ")].filter(Boolean).join(" — ");
  // A reabertura (listagem) muda o dia; a hora do detalhe só vale quando o dia é o da abertura do detalhe.
  const mesmoDia = d.abertura && item.encerramento && d.abertura.slice(0, 10) === item.encerramento.slice(0, 10);
  return {
    ...item,
    modalidade: d.modalidade || item.modalidade,
    processo: d.processo ? `${item.numero} (processo ${d.processo})` : item.processo,
    encerramento: mesmoDia ? comHora(item.encerramento, d.hora) : item.encerramento,
    objeto: d.local ? `${item.objeto} — Local da disputa: ${d.local}` : item.objeto,
    srp: /registro\s+de\s+pre[cç]o/i.test(`${d.modalidade} ${item.objeto}`),
    orgao: { ...item.orgao, nome: orgaoNome || item.orgao.nome },
    situacao: d.situacao,
    pncpDeclarado: d.pncpDeclarado,
    aberto: item.aberto && !/suspens|revogad|anulad|cancelad|deserta|fracassad|conclu|homolog/i.test(d.situacao),
  };
}

// O portal limita a sessão anônima: depois de ~32 páginas (as ~25 da listagem + ~7 detalhes, visto em 30/11/2026,
// com 1 s ou 2,5 s entre pedidos) todo detalhe volta como a página "Entrar como jurisdicionado". Não é ritmo, é cota:
// o coletor lê só MAX_DETALHES por rodada e para no primeiro aviso de cota (sem trocar de sessão para contornar).
const MAX_DETALHES = 5;
const ehPaginaDeLogin = (html) => /Entrar como jurisdicionado/i.test(html) && !/<strong[^>]*>\s*Modalidade/i.test(html);

async function detalhe(item, { cliente }) {
  const html = await cliente.texto(item.linkOficial);
  if (ehPaginaDeLogin(html)) throw Object.assign(new Error("cota de páginas da sessão anônima esgotada"), { pararDetalhes: true });
  return itemComDetalhe(item, lerDetalhe(html));
}

// Os arquivos ficam em /baixarArquivo/, que o robots.txt do portal proíbe.
const anexos = () => [];

module.exports = { FONTE, ORGAO, MAX_DETALHES, listar, detalhe, anexos, ehPaginaDeLogin, lerListagem, itemDaLinha, lerDetalhe, itemComDetalhe, anoDoNumero, temProxima, chaveNumero, indicePncp, duplicadoNoPncp, URL_PAGINA };
