// Adaptador dos leilões de veículos do DETRAN-AM (veículos removidos e sucatas), contrato em scripts/fontes/README.md.
// O DETRAN-AM fez 6 leilões em 2026 e nenhum está no PNCP (consulta de 30/11/2026: modalidade Leilão no AM em 2026 só
// tem CREA-AM e Manaus Previdência). O leilão em si é no site do leiloeiro oficial credenciado (ex.: wrleiloes.com.br).
//
// De onde vêm os dados (conferido em 30/11/2026; robots.txt do detran.am.gov.br libera tudo, sem login nem captcha):
//   1. GET https://www.detran.am.gov.br/wp-json/wp/v2/pages/829  (REST pública do WordPress da página "Leilões")
//      Seção do ano: "<h4>Edital de chamamento Público 06/2026 –</h4>" seguido do link do PDF do edital de regras.
//      "Resenhas de notificação" (lista de placas/proprietários), erratas e impugnações não entram.
//   2. PDF do edital: "realizado ... no dia 11 de dezembro de 2026, com início ... às 09:00h", "VEÍCULOS
//      RECUPERÁVEIS COM DOCUMENTO" ou "SUCATAS", "Lotes de 01 a 201", "Manaus, 24 de novembro de 2026." (assinatura).
//      Só o começo e a assinatura são usados: o anexo (placas, chassis) não vai para o painel.
// Só os PDFs enviados nos últimos JANELA_DIAS (pasta /uploads/AAAA/MM/) são lidos; os mais velhos já passaram.
// O site já repetiu o mesmo PDF em dois números (04 e 05/2026): vale o último número, que é o que o PDF diz.
const { textoDoHtml, decodificar, agoraBrasilia } = require("./html_texto");
const { limparEspacos } = require("./comum");

const SITE = "https://www.detran.am.gov.br";
const URL_PAGINA = `${SITE}/wp-json/wp/v2/pages/829?_fields=id,modified,link,content`;
const JANELA_DIAS = 60;
const FONTE = {
  id: "detran_am",
  nome: "DETRAN-AM — leilões de veículos removidos e sucatas",
  portal: "Site do DETRAN-AM (leilão no site do leiloeiro)",
  paginaOficial: `${SITE}/acesso-informacao/publicacoes/leiloes/`,
};
// shortcut: sem cnpj (o DETRAN-AM não publica leilão no PNCP); pôr o CNPJ se começar a publicar, para deduplicar.
const ORGAO = { nome: "DEPARTAMENTO ESTADUAL DE TRANSITO DO AMAZONAS - DETRAN/AM", uf: "AM", municipio: "Manaus" };
const MODALIDADE = "Leilão - Eletrônico (DETRAN, veículos)";
const MESES = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

const norm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const dois = (n) => String(n).padStart(2, "0");

// Página (content.rendered) -> editais de leilão [{ numero, ano, url }]; mesmo PDF em dois números fica com o último.
function lerPagina(html) {
  const porUrl = new Map();
  const re = /<h4[^>]*>([\s\S]*?)<\/h4>\s*(?:<p>\s*<\/p>\s*)?<p[^>]*>\s*<a href="([^"]+\.pdf)"/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const titulo = norm(textoDoHtml(m[1]));
    const num = /chamamento publico\s+0*(\d{1,3})\s*\/\s*(20\d{2})/.exec(titulo);
    const url = decodificar(m[2]);
    if (num && url.startsWith(`${SITE}/wp-content/uploads/`)) porUrl.set(url, { numero: dois(num[1]), ano: Number(num[2]), url });
  }
  return [...porUrl.values()];
}

// "/uploads/2026/11/x.pdf" -> "2026-11-01"; caminho sem data -> null.
const mesDoUpload = (url) => {
  const m = /\/uploads\/(20\d{2})\/(\d{2})\//.exec(url);
  return m ? `${m[1]}-${m[2]}-01` : null;
};

// "11 de dezembro de 2026" (+ hora opcional logo depois) -> "2026-12-11T09:00:00".
function dataPorExtenso(dia, mes, ano, hora, minuto) {
  const i = MESES.indexOf(norm(mes));
  if (i < 0) return null;
  return `${ano}-${dois(i + 1)}-${dois(dia)}T${dois(hora || 0)}:${dois(minuto || 0)}:00`;
}

// Texto do PDF -> { quando, publicacao, objeto, numero }.
function lerEdital(texto) {
  const t = limparEspacos(texto);
  const sessao = /(?:no dia|na data)\s+(\d{1,2})\s+de\s+([a-zç]+)\s+de\s+(20\d{2})(?:[^.]{0,80}?\b(\d{1,2})(?::(\d{2}))?\s*h)?/i.exec(t);
  const assinaturas = [...t.matchAll(/Manaus,\s*(\d{1,2})\s+de\s+([a-zç]+)\s+de\s+(20\d{2})/gi)];
  const ultima = assinaturas[assinaturas.length - 1];
  const numero = /EDITAL DE LEIL[AÃ]O N[ºo°.]*\s*0*(\d{1,3})\s*\/\s*(20\d{2})/i.exec(t);
  const inicio = norm(t.slice(0, 4000));
  const tipo = /sucata/.test(inicio) ? "veículos classificados como sucata (sem documento, para desmontagem ou reciclagem)"
    : /recuperave/.test(inicio) ? "veículos recuperáveis com documento, removidos por infração de trânsito" : "veículos removidos pelo DETRAN-AM";
  const lotes = /lotes de 0*1 a 0*(\d{1,4})/i.exec(t);
  const leiloeiro = /www\.[a-z0-9-]*leil[a-z0-9-]*\.com\.br/i.exec(t);
  return {
    quando: sessao ? dataPorExtenso(sessao[1], sessao[2], sessao[3], sessao[4], sessao[5]) : null,
    publicacao: ultima ? dataPorExtenso(ultima[1], ultima[2], ultima[3]) : null,
    numero: numero ? { numero: dois(numero[1]), ano: Number(numero[2]) } : null,
    objeto: `Leilão de ${tipo}${lotes ? ` (${Number(lotes[1])} lotes)` : ""}${leiloeiro ? `, on-line em ${leiloeiro[0].toLowerCase()}` : ""}.`,
  };
}

const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

function itemBase(ed) {
  return {
    idExterno: `LEILAO-${ed.numero}/${ed.ano}`,
    aberto: false,
    objeto: `Leilão de veículos nº ${ed.numero}/${ed.ano} do DETRAN-AM.`,
    modalidade: MODALIDADE,
    numero: ed.numero,
    ano: ed.ano,
    publicacao: mesDoUpload(ed.url) ? `${mesDoUpload(ed.url)}T00:00:00` : null,
    encerramento: null,
    orgao: ORGAO,
    linkOficial: FONTE.paginaOficial,
    linkEdital: ed.url,
    versao: ed.url,
    anexos: [{ nome: `Edital de leilão ${ed.numero}/${ed.ano}`, url: ed.url, publicadoEm: null }],
  };
}

// Lê o PDF para a data do leilão: aberto = leilão ainda não aconteceu.
async function completar(item, { cliente, textoDoPdf, agoraIso }) {
  const texto = await textoDoPdf(await cliente.bytes(item.linkEdital));
  if (texto.replace(/\s+/g, "").length < 50) return { ...item, aberto: true, pdfSemTexto: true };
  const ed = lerEdital(texto);
  const quando = ed.quando;
  return {
    ...item,
    objeto: `${ed.objeto} Edital nº ${item.numero}/${item.ano}.`,
    publicacao: ed.publicacao || item.publicacao,
    encerramento: quando,
    aberto: !quando || quando >= agoraIso,
    pdfSemTexto: false,
  };
}

async function listar({ cliente, textoDoPdf, tempoRestanteMs = () => Infinity, agoraIso = agoraBrasilia() }) {
  const pagina = await cliente.json(URL_PAGINA);
  const html = pagina && pagina.content && pagina.content.rendered;
  if (typeof html !== "string") throw new Error("DETRAN-AM: a página de leilões veio sem conteúdo (a estrutura mudou?)");
  const editais = lerPagina(html);
  if (!editais.length) throw new Error("DETRAN-AM: nenhum \"Edital de chamamento Público NN/AAAA\" na página de leilões (a estrutura mudou?)");
  const limite = somarDias(agoraIso, -JANELA_DIAS);
  const itens = [];
  for (const ed of editais) {
    const item = itemBase(ed);
    const mes = mesDoUpload(ed.url);
    // Velho (ou sem data no caminho) = já passou; sem tempo para o PDF = fica de fora (fechado apagaria a linha).
    if (!mes || mes < limite.slice(0, 7) + "-01") { itens.push(item); continue; }
    if (tempoRestanteMs() < 20000) continue;
    try {
      itens.push(await completar(item, { cliente, textoDoPdf, agoraIso }));
    } catch (e) {
      console.log(`[detran_am] PDF de ${item.idExterno} não lido (${e.message}); fica para a próxima rodada.`);
    }
  }
  return itens;
}

const detalhe = async (item) => item;
const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, lerPagina, lerEdital, mesDoUpload };
