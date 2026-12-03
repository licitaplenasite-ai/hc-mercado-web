// Adaptador do SENAR Amazonas (Sistema S), contrato em scripts/fontes/README.md. O site regional
// (sistemafaeasenar.org.br/licitacoes-senar) só aponta para o Portal da Transparência do Sistema CNA/SENAR, onde
// ficam as licitações em andamento de cada Administração Regional.
//
// De onde vêm os dados (conferido em 30/11/2026; robots.txt de app3.cna.org.br "User-agent: * / Allow: /",
// Content-Signal search=yes, use=reference — o LicitaPlena mostra o resumo e manda para a página oficial; público,
// sem login nem captcha):
//   1. GET https://app3.cna.org.br/transparencia/?gestaoLicitacaoAndamento-AM -> HTML: por processo, <h3> com
//      modalidade e número, o objeto e o link do edital (sgcv2.cna.org.br/.../downloadPublic/<hash>).
//   2. O edital (PDF com texto) traz "Abertura: 11/12/2026 ... Hora da disputa: 09:00". A lista não tem data de
//      publicação: fica a do dia em que o processo apareceu (o robô guarda a primeira).
const { textoDoHtml, decodificar, dataBr, agoraBrasilia } = require("./html_texto");

const FONTE = {
  id: "senar_am",
  nome: "SENAR Amazonas — Licitações em andamento (Transparência CNA/SENAR)",
  portal: "Transparência Sistema CNA/SENAR",
  paginaOficial: "https://app3.cna.org.br/transparencia/?gestaoLicitacaoAndamento-AM",
};
// CNPJ do preâmbulo do edital (liga a deduplicação contra o PNCP, se um dia publicar lá).
const ORGAO = { nome: "SENAR - Administração Regional do Amazonas", cnpj: "04262769000139", uf: "AM", municipio: "Manaus" };

const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "");

// "PREGÃO PRESENCIAL Nº 002/2026" -> { modalidade: "PREGÃO PRESENCIAL", numero: "002", ano: 2026 }.
function tituloDoProcesso(titulo) {
  const m = /^(.*?)\s*N[º°o.]*\s*(\d{1,5})\s*\/\s*(\d{4})/i.exec(String(titulo || "").trim());
  return m ? { modalidade: m[1].trim(), numero: m[2], ano: Number(m[3]) } : null;
}

// Cada processo começa num <h3> dentro de <div class="corpo">; o <h3><u>Editais</u></h3> é só o título da seção.
function itensDaPagina(html) {
  const corpo = String(html).split('<div class="corpo">')[1];
  if (corpo === undefined) return null;
  const itens = [];
  for (const bloco of corpo.split(/<h3>/i).slice(1)) {
    const t = tituloDoProcesso(textoDoHtml(bloco.split(/<\/h3>/i)[0]));
    if (!t) continue;
    const objeto = textoDoHtml((/<b>\s*OBJETO\s*<\/b>\s*:?([\s\S]*?)<\/p>/i.exec(bloco) || [])[1]);
    const editais = [...bloco.matchAll(/<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map(([, url, nome]) => ({ nome: textoDoHtml(nome), url: decodificar(url), publicadoEm: null }));
    itens.push({
      idExterno: `${semAcento(t.modalidade).toUpperCase().replace(/\s+/g, "-")}-${t.numero}/${t.ano}`,
      aberto: true,
      objeto: objeto || textoDoHtml(bloco),
      modalidade: t.modalidade,
      numero: t.numero,
      ano: t.ano,
      processo: `${t.modalidade} ${t.numero}/${t.ano}`,
      srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
      publicacao: null,
      encerramento: null,
      orgao: { ...ORGAO },
      linkOficial: FONTE.paginaOficial,
      linkEdital: editais[0] ? editais[0].url : null,
      anexos: editais,
      versao: editais.map((a) => a.url).join("|") || t.numero,
    });
  }
  return itens;
}

// "Abertura: 11/12/2026 (sexta-feira) Hora da disputa: 09:00" -> "2026-12-11T09:00:00".
function aberturaDoEdital(texto) {
  const m = /Abertura\s*:?\s*(\d{2}\/\d{2}\/\d{4})(?:[^\n]{0,60}?(\d{1,2})\s*[:h]\s*(\d{2}))?/i.exec(String(texto || ""));
  return m ? dataBr(m[2] ? `${m[1]} ${m[2]}:${m[3]}` : m[1]) : null;
}

// Página sem o bloco é relida uma vez (falha passageira vista em 01/12/2026); a função vem do senar.js na chamada
// porque o senar.js importa este arquivo.
async function listar({ cliente, esperaMs }) {
  const itens = await require("./senar").paginaComLista(cliente, FONTE.paginaOficial, itensDaPagina, esperaMs);
  if (!itens) throw new Error("SENAR/AM: página de licitações em andamento sem o bloco da lista (a estrutura mudou?)");
  return itens;
}

// Lê o edital para a data da sessão; a publicação é a do primeiro dia em que o processo foi visto.
async function detalhe(item, { cliente, textoDoPdf }) {
  const publicacao = item.publicacao || agoraBrasilia();
  if (!item.linkEdital) return { ...item, publicacao };
  const texto = await textoDoPdf(await cliente.bytes(item.linkEdital));
  return { ...item, publicacao, encerramento: aberturaDoEdital(texto) || item.encerramento, pdfSemTexto: !texto.trim() };
}

const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itensDaPagina, tituloDoProcesso, aberturaDoEdital };
