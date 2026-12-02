// Regressões do QA de 02/12/2026 do "Pergunte ao Edital" (13 editais reais do PNCP × 3 perguntas):
// seleção de páginas, conferência das citações, troca de provedor, dossiê antigo, fonte extra e zip dentro de zip.
const test = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const { handler, __test } = require("../lib/ia-edital");
const { prepararFontesPergunta, formatarRespostaDocumental } = require("../_pergunta_documental");

const NUMERO = "04285896000153-1-000061/2026";
const FONTE = "--- Edital.pdf (#1) ---\n[Página 1]\nO prazo para envio de propostas e a entrega dos envelopes seguem o calendário. Qual prazo vale está no item 3.\n" +
  "[Página 2]\nA entrega de documentos de habilitação observará o prazo do sistema. O prazo de recurso é de 3 dias.\n" +
  "--- TR.pdf (#2) ---\n[Página 7]\n6. PRAZO DE EXECUÇÃO: os serviços serão executados em até 45 (quarenta e cinco) dias corridos contados da ordem de início.\n" +
  "[Página 8]\n9. Será exigida garantia contratual de 5% (cinco por cento) do valor do contrato, na forma do art. 96 da Lei 14.133/2021.\n" +
  "[Página 9]\n10. Atestado de capacidade técnica compatível com o objeto, emitido por pessoa jurídica de direito público ou pri- vado.";

async function perguntar({ dossie = { versao: 17, fonteLida: true, textoEdital: FONTE }, numero = NUMERO, pergunta = "Qual o prazo de entrega?", gemini, groq }) {
  const originalFetch = global.fetch;
  const anteriores = { ...process.env };
  Object.assign(process.env, { SUPABASE_SERVICE_ROLE_KEY: "servico-teste", GROQ_API_KEY: "groq-teste" });
  if (gemini) process.env.GEMINI_API_KEY = "gemini-teste"; else delete process.env.GEMINI_API_KEY;
  delete process.env.NETLIFY_BLOBS_CONTEXT;
  const chamadas = [];
  const conteudo = (corpo) => new Response(JSON.stringify({ choices: [{ message: { content: corpo }, finish_reason: "stop" }] }));
  global.fetch = async (url, opcoes = {}) => {
    chamadas.push(String(url));
    const resposta = (corpo) => new Response(JSON.stringify(corpo));
    if (url.includes("/rest/v1/clientes?")) return resposta([{ status: "aprovado" }]);
    if (url.includes("/auth/v1/user")) return resposta({ id: "usuario-teste" });
    if (url.includes("/rest/v1/dossies_editais")) return resposta(dossie ? [{ dossie, versao: dossie.versao }] : []);
    if (url.includes("/rpc/incrementar_uso")) return resposta(1);
    const fontes = JSON.parse(JSON.parse(opcoes.body).messages.at(-1).content).fontes;
    if (url.includes("generativelanguage")) return typeof gemini === "number" ? new Response("{}", { status: gemini }) : conteudo(gemini(fontes));
    if (url.includes("api.groq.com")) return conteudo(groq(fontes));
    throw new Error(`Rede não prevista: ${url}`);
  };
  try {
    const r = await handler({ httpMethod: "POST", headers: { authorization: "Bearer usuario-teste" },
      body: JSON.stringify({ modo: "pergunta", edital: { numeroControlePNCP: numero }, pergunta }) });
    return { status: r.statusCode, corpo: JSON.parse(r.body), chamadas };
  } finally {
    global.fetch = originalFetch;
    for (const chave of Object.keys(process.env)) if (!Object.hasOwn(anteriores, chave)) delete process.env[chave];
    Object.assign(process.env, anteriores);
  }
}
const citar = (trecho, id = "F3") => () => JSON.stringify({ naoLocalizado: false, evidencias: [{ id, trecho }] });
const invalida = citar("Os serviços serão executados em 10 dias úteis.");

test("seleção ignora palavras vazias e acha o prazo de execução do TR pelo sinônimo", () => {
  const { fontes } = prepararFontesPergunta(FONTE, "Qual o prazo de entrega?", 200);
  assert.equal(fontes[0].documento, "TR.pdf (#2)");
  assert.equal(fontes[0].pagina, "7");
});

test("expressão exata da pergunta vence página com os mesmos termos espalhados", () => {
  const espalhada = "O prazo segue o calendário. ".repeat(3) + "A entrega dos envelopes é presencial. ".repeat(3);
  const texto = `--- A ---\n[Página 1]\n${espalhada}\n[Página 2]\n${espalhada}\n[Página 3]\nCentro. PRAZO DE ENTREGA: trinta (30) dias. Outros dados ${"x ".repeat(80)}`;
  assert.equal(prepararFontesPergunta(texto, "Qual o prazo de entrega?", 300).fontes[0].pagina, "3");
});

test("página longa é recortada em volta do trecho que casou, não do começo", () => {
  const texto = `--- A ---\n[Página 1]\n${"Texto de capa sem relação. ".repeat(1500)}Será exigida garantia contratual de 5%.`;
  const { fontes } = prepararFontesPergunta(texto, "Qual a garantia exigida?", 3000);
  assert.match(fontes[0].texto, /garantia contratual de 5%/);
});

test("cópia com hifenização corrigida, aspas e reticências é aceita e exibe o texto ORIGINAL da fonte", () => {
  const { fontes } = prepararFontesPergunta(FONTE, "Precisa de atestado de capacidade técnica?");
  const id = fontes.find((f) => f.pagina === "9").id;
  const r = formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id,
    trecho: "Atestado de capacidade técnica compatível com o objeto (...) pessoa jurídica de direito público ou privado." }] }), fontes);
  assert.match(r, /Atestado de capacidade técnica compatível com o objeto \[\.\.\.\] pessoa jurídica de direito público ou pri- vado/);
  assert.match(r, /\[TR\.pdf \(#2\), página 9\]/);
});

test("um trecho inventado não derruba o trecho correto; só o conferido aparece", () => {
  const { fontes } = prepararFontesPergunta(FONTE, "Qual a garantia exigida?");
  const id = fontes.find((f) => f.pagina === "8").id;
  const r = formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id, trecho: "garantia contratual de 5% (cinco por cento) do valor do contrato" },
    { id, trecho: "garantia de 10% exigida na assinatura do contrato" }] }), fontes);
  assert.match(r, /5% \(cinco por cento\)/);
  assert.doesNotMatch(r, /10%/);
});

test("JSON cercado por frase do modelo ainda é lido; texto livre continua recusado", () => {
  const { fontes } = prepararFontesPergunta(FONTE, "Qual a garantia exigida?");
  const id = fontes.find((f) => f.pagina === "8").id;
  assert.match(formatarRespostaDocumental(`Aqui está: {"naoLocalizado":false,"evidencias":[{"id":"${id}","trecho":"garantia contratual de 5% (cinco por cento)"}]}`, fontes), /5%/);
  assert.equal(formatarRespostaDocumental("A garantia é de 5%.", fontes), null);
});

test("Gemini com 429 passa para a reserva e a resposta sai com trecho e página", async () => {
  const r = await perguntar({ gemini: 429, groq: citar("os serviços serão executados em até 45 (quarenta e cinco) dias corridos", "F3") });
  assert.equal(r.status, 200);
  assert.match(r.corpo.resposta, /45 \(quarenta e cinco\) dias[\s\S]*\[TR\.pdf \(#2\), página 7/);
  assert.ok(r.chamadas.some((u) => u.includes("generativelanguage")) && r.chamadas.some((u) => u.includes("api.groq.com")));
});

test("citação que não confere no primeiro provedor faz tentar o próximo, em vez de dar erro", async () => {
  const r = await perguntar({ gemini: invalida, groq: citar("os serviços serão executados em até 45 (quarenta e cinco) dias corridos") });
  assert.equal(r.status, 200);
  assert.match(r.corpo.resposta, /45 \(quarenta e cinco\)/);
  assert.doesNotMatch(r.corpo.resposta, /10 dias úteis/);
});

test("todas as citações inválidas: erro claro com próximo passo, nunca trecho não conferido", async () => {
  const r = await perguntar({ gemini: invalida, groq: invalida });
  assert.equal(r.status, 502);
  assert.match(r.corpo.erro, /validar[\s\S]*Reformule[\s\S]*Baixar Edital/);
});

test("todos os provedores fora do ar: erro diz que é indisponibilidade e o que fazer", async () => {
  const r = await perguntar({ gemini: 503, groq: () => "" });
  assert.equal(r.status, 502);
  assert.match(r.corpo.erro, /indisponível[\s\S]*1 minuto/);
});

test("dossiê de versão anterior ainda responde: o texto oficial não depende da versão do resumo", async () => {
  const r = await perguntar({ dossie: { versao: 15, fonteLida: true, textoEdital: FONTE }, groq: citar("os serviços serão executados em até 45 (quarenta e cinco) dias corridos") });
  assert.equal(r.status, 200);
});

test("edital sem leitura pronta orienta a pedir o resumo; fonte extra explica que só lê PNCP", async () => {
  const semDossie = await perguntar({ dossie: null, groq: invalida });
  assert.equal(semDossie.status, 409);
  assert.match(semDossie.corpo.erro, /Resumir edital[\s\S]*Baixar Edital/);
  const extra = await perguntar({ numero: "fonte:licitacoes-e:123", groq: invalida });
  assert.equal(extra.status, 400);
  assert.match(extra.corpo.erro, /PNCP[\s\S]*portal de origem/);
  assert.equal(extra.chamadas.some((u) => /groq|generativelanguage|incrementar_uso/.test(u)), false);
});

// .docx mínimo (o mammoth lê): evita depender de um PDF sintético que varia entre versões do pdf.js.
function docxComTexto(texto) {
  const docx = new AdmZip();
  docx.addFile("[Content_Types].xml", Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'));
  docx.addFile("_rels/.rels", Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'));
  docx.addFile("word/document.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${texto}</w:t></w:r></w:p></w:body></w:document>`));
  return docx.toBuffer();
}

test("zip dentro de zip (portal que embrulha EDITAL.zip) é aberto e lido", async () => {
  const interno = new AdmZip();
  interno.addFile("edital.docx", docxComTexto(`Prazo de entrega de 15 dias corridos contados do empenho. ${"Demais condições no termo de referência. ".repeat(6)}`));
  const externo = new AdmZip();
  externo.addFile("EDITAL.zip", interno.toBuffer());
  const originalFetch = global.fetch;
  global.fetch = async (url) => /\/arquivos$/.test(url)
    ? new Response(JSON.stringify([{ sequencialDocumento: 1, titulo: "182185_editais.zip" }]))
    : new Response(externo.toBuffer());
  try {
    const r = await __test.buscarTextoEdital(NUMERO, { ocrPDF: null });
    assert.match(r.texto || "", /Prazo de entrega de 15 dias/);
    assert.deepEqual(r.coberturaLeitura.documentosLidos, ["182185_editais.zip (#1)"]);
  } finally { global.fetch = originalFetch; }
});
