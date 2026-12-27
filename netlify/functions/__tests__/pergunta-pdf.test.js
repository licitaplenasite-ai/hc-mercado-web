// "Pergunte ao edital" na hora (_pergunta_pdf.js): sem leitura prévia, o PDF vai direto ao Gemini.
// Gemini simulado: os testes conferem o que é enviado (bytes crus, file_uri) e o que volta ao cliente.
const test = require("node:test");
const assert = require("node:assert/strict");
const { responderLendoPdf, urlPermitida } = require("../_pergunta_pdf");
const { __test } = require("../lib/ia-edital");

const NUMERO = "04285896000153-1-000061/2026";
const PDF = new TextEncoder().encode("%PDF-1.7 conteudo do edital");
const ficha = { objeto: "Gêneros alimentícios", orgao: "SENAC/AM", numero: "008/2026" };
const env = { GEMINI_API_KEY: "gemini-teste" };

function rede({ lista = [{ titulo: "Edital", sequencialDocumento: 1 }, { titulo: "Termo de Referência", sequencialDocumento: 2 }], arquivos = {}, pagina = null, gemini = null } = {}) {
  const chamadas = [];
  const fetchFn = async (url, opcoes = {}) => {
    chamadas.push({ url: String(url), opcoes });
    if (url.endsWith("/arquivos")) return new Response(JSON.stringify(lista));
    const arq = Object.entries(arquivos).find(([fim]) => url.endsWith(fim));
    if (arq) return arq[1]();
    if (pagina && url === pagina.url) return new Response(pagina.html, { headers: { "content-type": "text/html" } });
    if (url.includes("/upload/v1beta/files")) return new Response("{}", { headers: { "x-goog-upload-url": "https://upload.teste/sessao" } });
    if (url === "https://upload.teste/sessao") return new Response(JSON.stringify({ file: { name: "files/abc", uri: "https://generativelanguage.googleapis.com/v1beta/files/abc", state: "ACTIVE" } }));
    if (url.includes(":generateContent")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(gemini || {
      naoLocalizado: false, resposta: "Sim, exige atestado de capacidade técnica.", citacoes: [{ pagina: 12, trecho: "8.3. Atestado de capacidade técnica" }] }) }] } }] }));
    throw new Error(`Rede não prevista: ${url}`);
  };
  return { fetchFn, chamadas };
}
const selecionar = __test.selecionarDocumentosParaLeitura;
const pdf = (bytes = PDF, headers = {}) => () => new Response(bytes, { headers });

test("sem leitura prévia: baixa o PDF do PNCP, envia os bytes crus ao Gemini e responde com a página", async () => {
  const { fetchFn, chamadas } = rede({ arquivos: { "/arquivos/1": pdf() } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "Exige atestado?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, true);
  assert.match(r.resposta, /exige atestado/);
  assert.match(r.resposta, /Página 12: "8\.3\. Atestado/);
  const upload = chamadas.find((c) => c.url === "https://upload.teste/sessao");
  assert.equal(upload.opcoes.body.length, PDF.length, "bytes crus, sem base64");
  const pergunta = JSON.parse(chamadas.find((c) => c.url.includes(":generateContent")).opcoes.body);
  assert.equal(pergunta.contents[0].parts[0].file_data.file_uri, "https://generativelanguage.googleapis.com/v1beta/files/abc");
  assert.match(r.avisos.at(-1), /leitura completa/);
});

test("PDF ausente: responde com os dados coletados e o link, sem chamar a IA", async () => {
  const { fetchFn, chamadas } = rede({ lista: [] });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "Exige atestado?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.match(r.resposta, /não estava disponível/);
  assert.match(r.resposta, /Objeto: Gêneros alimentícios/);
  assert.match(r.resposta, /https:\/\/pncp\.gov\.br\/app\/editais\/04285896000153\/2026\/61/);
  assert.equal(chamadas.some((c) => c.url.includes("generativelanguage")), false);
});

test("PDF grande demais é pulado com aviso e o próximo documento é lido", async () => {
  const { fetchFn } = rede({ arquivos: { "/arquivos/1": pdf(PDF, { "content-length": String(60 * 1024 * 1024) }), "/arquivos/2": pdf() } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "Exige atestado?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, true);
  assert.equal(r.documento.nome, "Termo de Referência");
  assert.match(r.avisos[0], /"Edital" tem 60 MB, acima do limite/);
});

test("ZIP no lugar do PDF não vai ao Gemini; sem outro PDF cai nos dados coletados", async () => {
  const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0]);
  const { fetchFn, chamadas } = rede({ lista: [{ titulo: "Edital", sequencialDocumento: 1 }], arquivos: { "/arquivos/1": pdf(zip) } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "Exige atestado?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.match(r.resposta, /não estão em PDF legível/);
  assert.equal(chamadas.some((c) => c.url.includes("generativelanguage")), false);
});

test("fonte fora do PNCP (Senac/AM): acha o PDF do edital na página do processo", async () => {
  const pagina = { url: "https://am.senac.br/licitacao/0082026-pregao-eletronico/", html:
    '<a href="https://portalsenac.am.senac.br/anexos/aviso-de-licitacao-bistro.pdf">aviso</a> <a href="/anexos/edital-hortifruti-bistro.pdf">edital</a> <a href="https://evil.example/x.pdf">x</a>' };
  const { fetchFn, chamadas } = rede({ pagina, arquivos: { "edital-hortifruti-bistro.pdf": pdf() } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: "fonte:senac-am:008/2026", link: pagina.url }, pergunta: "Exige atestado?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, true);
  assert.equal(r.documento.url, "https://am.senac.br/anexos/edital-hortifruti-bistro.pdf");
  assert.equal(chamadas.some((c) => c.url.includes("evil.example")), false);
});

test("link de fora da lista de portais nunca é buscado (SSRF)", async () => {
  assert.equal(urlPermitida("http://169.254.169.254/latest"), null);
  assert.equal(urlPermitida("https://am.senac.br.evil.com/x"), null);
  assert.ok(urlPermitida("https://www.compras.manaus.am.gov.br/edital.pdf"));
  const { fetchFn, chamadas } = rede();
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: "fonte:x:1", link: "https://evil.example/edital" }, pergunta: "?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.equal(chamadas.length, 0);
});

test("Gemini fora do ar: avisa que baixou mas não leu, com os dados coletados (sem 'volte depois')", async () => {
  const { fetchFn } = rede({ arquivos: { "/arquivos/1": pdf() } });
  const falha = async (url, opcoes) => (String(url).includes(":generateContent") ? new Response("{}", { status: 503 }) : fetchFn(url, opcoes));
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env, fetchFn: falha });
  assert.equal(r.lidoDoPdf, false);
  assert.match(r.resposta, /Baixei o arquivo "Edital", mas a IA não conseguiu/);
});

test("edital do PNCP em ZIP: o PDF do edital é extraído e enviado ao Gemini", async () => {
  const AdmZip = require("adm-zip");
  const zip = new AdmZip();
  zip.addFile("anexos/planilha.xlsx", Buffer.from("xx"));
  zip.addFile("anexos/Aviso.pdf", Buffer.from("%PDF-1.4 aviso"));
  zip.addFile("anexos/EDITAL PE 11-2026.pdf", Buffer.from("%PDF-1.7 " + "edital ".repeat(500)));
  const { fetchFn, chamadas } = rede({ lista: [{ titulo: "39300905900392026003", tipoDocumentoNome: "Edital", sequencialDocumento: 4 }], arquivos: { "/arquivos/4": pdf(new Uint8Array(zip.toBuffer())) } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, true);
  assert.match(r.documento.nome, /EDITAL PE 11-2026\.pdf/);
  const enviado = chamadas.find((c) => c.url === "https://upload.teste/sessao").opcoes.body;
  assert.equal(new TextDecoder().decode(enviado.subarray(0, 9)), "%PDF-1.7 ");
});

// ---- Revisão de segurança (PoC de 27/12): bomba de ZIP, redirecionamento, Content-Length ausente, porta.
const zlib = require("node:zlib");
// ZIP mínimo com uma entrada deflate cujo tamanho declarado (1000 bytes) mente.
function zipMentiroso(nome, dados) {
  const comp = zlib.deflateRawSync(dados);
  const n = Buffer.from(nome);
  const loc = Buffer.alloc(30); loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(8, 8); loc.writeUInt32LE(comp.length, 18); loc.writeUInt32LE(1000, 22); loc.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(1000, 24); cd.writeUInt16LE(n.length, 28);
  const fim = Buffer.alloc(22); fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(1, 8); fim.writeUInt16LE(1, 10); fim.writeUInt32LE(46 + n.length, 12); fim.writeUInt32LE(30 + n.length + comp.length, 16);
  return new Uint8Array(Buffer.concat([loc, n, comp, cd, n, fim]));
}

test("ZIP mentiroso (declara 1 KB, abre 50 MB) para no teto e não vai ao Gemini", async () => {
  const bomba = zipMentiroso("edital.pdf", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(50 * 1024 * 1024)]));
  const { fetchFn, chamadas } = rede({ lista: [{ titulo: "Edital", sequencialDocumento: 1 }], arquivos: { "/arquivos/1": pdf(bomba) } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.equal(chamadas.some((c) => c.url.includes("generativelanguage")), false);
});

test("redirecionamento para fora da lista é recusado e o destino nunca é buscado", async () => {
  const pagina = { url: "https://x.gov.br/proc", html: '<a href="/edital.pdf">e</a>' };
  const { fetchFn, chamadas } = rede({ pagina, arquivos: { "x.gov.br/edital.pdf": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/edital.pdf" } }) } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: "fonte:x:1", link: pagina.url }, pergunta: "?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.equal(chamadas.some((c) => c.url.includes("169.254")), false);
  assert.ok(chamadas.every((c) => c.opcoes.redirect === "manual" || c.url.includes("googleapis") || c.url.includes("upload.teste")));
  // No PNCP, nem um portal gov.br permitido serve de destino: só pncp.gov.br.
  const pncp = rede({ arquivos: { "/arquivos/1": () => new Response(null, { status: 302, headers: { location: "https://outro.gov.br/edital.pdf" } }) }, lista: [{ titulo: "Edital", sequencialDocumento: 1 }] });
  await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env, fetchFn: pncp.fetchFn });
  assert.equal(pncp.chamadas.some((c) => c.url.includes("outro.gov.br")), false);
});

test("resposta sem Content-Length acima do teto é cortada na leitura e avisada", async () => {
  const grande = () => new Response(new ReadableStream({ start(c) { for (let i = 0; i < 17; i++) c.enqueue(new Uint8Array(1024 * 1024)); c.close(); } }));
  const { fetchFn, chamadas } = rede({ lista: [{ titulo: "Edital", sequencialDocumento: 1 }], arquivos: { "/arquivos/1": grande } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.match(r.avisos[0], /mais de 15 MB/);
  assert.equal(chamadas.some((c) => c.url.includes("generativelanguage")), false);
});

test("porta fora do padrão, credencial na URL e host parecido são recusados", () => {
  for (const u of ["https://x.gov.br:8443/", "https://evil.com@x.gov.br/a", "https://x.gov.br@evil.com/", "https://gov.br.evil.com/a", "https://evilgov.br/", "https://1.2.3.4/"]) assert.equal(urlPermitida(u), null, u);
});

// 27/12/2026: descompactar o PDF de 1,19 MB do edital de Tabatinga custou 7–40 ms de CPU (Cloudflare grátis: 10 ms).
test("PDF comprimido acima de 512 KB dentro do ZIP não é descompactado na hora: responde rápido com o link", async () => {
  const AdmZip = require("adm-zip");
  const zip = new AdmZip();
  zip.addFile("EDITAL.pdf", Buffer.concat([Buffer.from("%PDF-1.7 "), require("node:crypto").randomBytes(600 * 1024)]));
  const { fetchFn, chamadas } = rede({ lista: [{ titulo: "Edital", sequencialDocumento: 1 }], arquivos: { "/arquivos/1": pdf(new Uint8Array(zip.toBuffer())) } });
  const r = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, leituraPedida: true, env, fetchFn });
  assert.equal(r.lidoDoPdf, false);
  assert.match(r.resposta, /https:\/\/pncp\.gov\.br\/app\/editais\//);
  assert.match(r.avisos.join(" "), /ZIP com PDF grande demais.*EDITAL\.pdf.*leitura completa ao robô/);
  assert.equal(chamadas.some((c) => c.url.includes("generativelanguage")), false);
  // Sem a leitura na fila (fora do PNCP ou falha ao enfileirar), não promete o robô.
  const sem = await responderLendoPdf({ edital: { numeroControlePNCP: NUMERO }, pergunta: "?", ficha, selecionar, env,
    fetchFn: rede({ lista: [{ titulo: "Edital", sequencialDocumento: 1 }], arquivos: { "/arquivos/1": pdf(new Uint8Array(zip.toBuffer())) } }).fetchFn });
  assert.doesNotMatch(sem.avisos.join(" "), /Já pedi/);
  assert.match(sem.avisos.join(" "), /Abra o PDF pelo link do edital/);
});
