// Adaptador do SENAR das outras UFs (Sistema S rural), contrato em scripts/fontes/README.md. O Portal da
// Transparência do Sistema CNA/SENAR tem a mesma página de licitações em andamento para cada Administração
// Regional (só muda a sigla no fim da URL). O AM fica de fora: já entra pelo senar_am.js (mesma página, chave própria).
//
// De onde vêm os dados (conferido em 30/11/2026; app3.cna.org.br redireciona (301) para transparencia.senar.org.br,
// robots.txt "User-agent: * / Disallow:" — tudo liberado; público, sem login nem captcha):
//   GET https://transparencia.senar.org.br/?gestaoLicitacaoAndamento-<UF> -> HTML igual ao do AM: por processo,
//       <h3> com modalidade e número, objeto e link do edital (sgcv2.cna.org.br/.../downloadPublic/<hash>).
//   Um pedido por UF (26, ~30 s com o intervalo de 1 s). O título varia por regional: "PE_032/2026",
//   "PE 15/2026/2026", "Nº 055 - Edital 056/2026", "Nº 01/2026".
const { textoDoHtml, decodificar, agoraBrasilia, dataBr } = require("./html_texto");
const { aberturaDoEdital } = require("./senar_am");

const BASE = "https://transparencia.senar.org.br/?gestaoLicitacaoAndamento-";
const UFS = ["AC", "AL", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];
const FONTE = { id: "senar", nome: "SENAR — Licitações em andamento das Administrações Regionais (Transparência CNA/SENAR)", portal: "Transparência Sistema CNA/SENAR", paginaOficial: `${BASE}DF` };
const ORGAO = { nome: "SENAR (Administração Regional de cada processo)" };

const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "");

// "PREGÃO ELETRÔNICO Nº PE_032/2026" -> { modalidade: "PREGÃO ELETRÔNICO", numero: "032", ano: 2026 };
// "... Nº 055 - Edital 056/2026" -> numero "055" (o do processo, o primeiro), ano 2026;
// "DISPENSA Nº SEM NÚMERO/2026" e "Nº S/N/2026" -> numero null; "Editais" (título da seção) -> null.
function tituloDoProcesso(titulo) {
  const t = String(titulo || "").trim();
  const m = /^(.*?)\s*\bN\s*[º°.]\s*(.*)$/i.exec(t);
  const ano = /\/\s*(\d{4})\b/.exec(t);
  if (!m || !ano || !m[1].trim()) return null;
  const numero = /^[A-Z_ ]*?(\d{1,5})\b/i.exec(m[2]);
  return { modalidade: m[1].trim(), numero: numero ? numero[1] : null, ano: Number(ano[1]) };
}

function itensDaPagina(html, uf) {
  const corpo = String(html).split('<div class="corpo">')[1];
  if (corpo === undefined) return null;
  const orgao = { nome: `SENAR - Administração Regional ${uf}`, cnpj: null, uf, municipio: "" };
  const itens = [];
  for (const bloco of corpo.split(/<h3>/i).slice(1)) {
    const t = tituloDoProcesso(textoDoHtml(bloco.split(/<\/h3>/i)[0]));
    if (!t) continue;
    const objeto = textoDoHtml((/<b>\s*OBJETO\s*<\/b>\s*:?([\s\S]*?)<\/p>/i.exec(bloco) || [])[1]);
    const editais = [...bloco.matchAll(/<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map(([, url, nome]) => ({ nome: textoDoHtml(nome), url: decodificar(url), publicadoEm: null }));
    // Sem número: o hash do link do edital (downloadPublic/<hash>) segura a chave estável.
    const numero = t.numero || `SN-${(editais[0] ? editais[0].url.split("/").pop() : "").slice(-10) || semAcento(objeto).toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 20)}`;
    itens.push({
      idExterno: `${uf}-${semAcento(t.modalidade).toUpperCase().replace(/\s+/g, "-")}-${numero}/${t.ano}`,
      aberto: true,
      objeto: objeto || textoDoHtml(bloco),
      modalidade: t.modalidade,
      numero: t.numero,
      ano: t.ano,
      processo: `${t.modalidade} ${t.numero || "s/n"}/${t.ano}`,
      srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
      publicacao: null,
      encerramento: null,
      orgao,
      linkOficial: `${BASE}${uf}`,
      linkEdital: editais[0] ? editais[0].url : null,
      anexos: editais,
      versao: editais.map((a) => a.url).join("|") || t.numero,
    });
  }
  return itens;
}

// O portal às vezes devolve 200 sem o bloco da lista (01/12/2026: AC e AM; 02/12 normal com a mesma estrutura):
// relê a página uma vez. UF que continuar sem o bloco fica para a próxima rodada; a fonte só falha (vermelho) quando
// nenhuma UF trouxe o bloco, que aí é estrutura mudada de verdade.
async function paginaComLista(cliente, url, ler, esperaMs = 5000) {
  const primeira = ler(await cliente.texto(url));
  if (primeira) return primeira;
  await new Promise((r) => setTimeout(r, esperaMs));
  return ler(await cliente.texto(url));
}

async function listar({ cliente, tempoRestanteMs = () => Infinity, esperaMs }) {
  const itens = [];
  const semBloco = [];
  let lidas = 0;
  for (const uf of UFS) {
    if (tempoRestanteMs() < 20000) break;
    const doLote = await paginaComLista(cliente, `${BASE}${uf}`, (html) => itensDaPagina(html, uf), esperaMs);
    if (!doLote) { semBloco.push(uf); continue; }
    lidas += 1;
    itens.push(...doLote);
  }
  if (semBloco.length) console.log(`[senar] Sem o bloco da lista (2 tentativas): ${semBloco.join(", ")}; ficam para a próxima rodada.`);
  if (!lidas && semBloco.length) throw new Error(`SENAR: nenhuma UF trouxe o bloco da lista (${semBloco.join(", ")}); a estrutura mudou?`);
  return itens;
}

// Data da sessão nos editais das regionais (vistos em 30/11/2026): "Início da sessão de disputa de preços: 07/12/2026
// às 10:00 hs" (BA), "Abertura das propostas: 04/12/2026 às 09:00h" e "DATA DE REALIZAÇÃO: 30/11/2026 às 9h" (GO).
// Vale a primeira que aparecer; sem nenhuma, o "Abertura: dd/mm/aaaa" do AM. A lista "em andamento" do portal mantém
// processos já disputados (BA tinha pregão de abril): sem esta data eles ficariam abertos.
const DATA_SESSAO = /(?:sess[aã]o\s+(?:p[uú]blica\s+)?de\s+disputa[^:]{0,40}|data\s+da\s+disputa|abertura\s+das\s+propostas|data\s+de\s+realiza[cç][aã]o)\s*:\s*(\d{2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})(?:\D{0,15}?(\d{1,2})\s*[:h]\s*(\d{2}))?/i;
function sessaoDoEdital(texto) {
  const t = String(texto || "").replace(/\s+/g, " ");
  const m = DATA_SESSAO.exec(t);
  if (!m) return aberturaDoEdital(t);
  return dataBr(m[4] ? `${m[1]}/${m[2]}/${m[3]} ${m[4]}:${m[5]}` : `${m[1]}/${m[2]}/${m[3]}`);
}

// A publicação é o primeiro dia em que o processo foi visto (a página não traz data).
async function detalhe(item, { cliente, textoDoPdf }) {
  const publicacao = item.publicacao || agoraBrasilia();
  if (!item.linkEdital) return { ...item, publicacao };
  const texto = await textoDoPdf(await cliente.bytes(item.linkEdital));
  return { ...item, publicacao, encerramento: sessaoDoEdital(texto) || item.encerramento, pdfSemTexto: !texto.trim() };
}

const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, UFS, listar, paginaComLista, detalhe, anexos, itensDaPagina, tituloDoProcesso, sessaoDoEdital };
