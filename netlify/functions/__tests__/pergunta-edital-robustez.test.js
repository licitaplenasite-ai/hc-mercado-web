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

async function perguntar({ dossie = { versao: 17, fonteLida: true, textoEdital: FONTE }, numero = NUMERO, link, pergunta = "Qual o prazo de entrega?", gemini, groq }) {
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
      body: JSON.stringify({ modo: "pergunta", edital: { numeroControlePNCP: numero, link }, pergunta }) });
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
  assert.match(r, /Atestado de capacidade técnica compatível com o objeto \[…\] pessoa jurídica de direito público ou pri- vado/);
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
  assert.match(r.corpo.erro, /não consegui confirmar no edital[\s\S]*Reformule[\s\S]*Baixar Edital/i);
});

test("comparação com itens: citação recusada mostra o trecho do TR com o aviso de cópia literal", async () => {
  const r = await perguntar({ pergunta: "Itens: GARANTIA; ATESTADO\nCompare com o TR.", gemini: invalida, groq: invalida });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.semIa, true);
  assert.ok(r.corpo.evidencias.length >= 1);
  assert.ok(r.corpo.avisos.some((a) => /não conseguiu copiar o texto literal do TR/.test(a)));
  assert.ok(!r.corpo.avisos.some((a) => /não respondeu agora/.test(a)));
});

test("comparação com itens: IA fora do ar mostra o trecho do TR com o aviso de IA sem resposta", async () => {
  const r = await perguntar({ pergunta: "Itens: GARANTIA; ATESTADO\nCompare com o TR.", gemini: 503, groq: () => { throw new Error("rede fora"); } });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.semIa, true);
  assert.ok(r.corpo.avisos.some((a) => /A IA não respondeu agora\. Abaixo, a parte do documento/.test(a)));
  assert.ok(!r.corpo.avisos.some((a) => /copiar o texto literal/.test(a)));
});

test("omissão que esconde negação nunca vira citação (repro do QA: \"não ... exigida garantia\")", () => {
  const fonte = "--- Edital.pdf (#1) ---\n[Página 4]\nNão será exigida garantia de proposta nesta licitação. A garantia contratual será de 5% do valor do contrato, salvo dispensa expressa no termo de referência.";
  const { fontes } = prepararFontesPergunta(fonte, "Qual a garantia exigida?");
  const conferir = (trecho) => formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id: fontes[0].id, trecho }] }), fontes);
  // Parte curta entre reticências ("não") é recusada: não dá para conferir e é a que muda o sentido.
  assert.equal(conferir("... não ... exigida garantia de proposta nesta licitação."), null);
  // Cópia literal que corta o "Não será" do começo da frase também inverte o sentido.
  assert.equal(conferir("exigida garantia de proposta nesta licitação."), null);
  // Trecho omitido com ressalva ("salvo") é recusado.
  assert.equal(conferir("A garantia contratual será de 5% (...) no termo de referência."), null);
  // Omissão maior que 300 caracteres da fonte é recusada.
  const longa = `--- TR.pdf (#2) ---\n[Página 1]\nO prazo de entrega é de 30 dias corridos. ${"Texto neutro de enchimento. ".repeat(20)}Contados da emissão da nota de empenho pelo órgão.`;
  const f2 = prepararFontesPergunta(longa, "prazo de entrega").fontes;
  assert.equal(formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id: f2[0].id,
    trecho: "O prazo de entrega é de 30 dias corridos ... Contados da emissão da nota de empenho" }] }), f2), null);
  // Omissão curta e neutra continua aceita, marcada com […] no meio e na borda cortada.
  assert.match(conferir("Não será exigida garantia de proposta ... A garantia contratual será de 5% do valor do contrato ..."),
    /Não será exigida garantia de proposta \[…\] A garantia contratual será de 5% do valor do contrato \[…\]\n/);
});

test("citação que não confere: no máximo 2 provedores por pergunta, depois desiste com invalida", async () => {
  const { responderComFallback } = require("../_ia_provedores");
  const urls = [];
  let groqChamadas = 0;
  const env = { GEMINI_API_KEY: "g", OPENROUTER_API_KEY: "o", OPENROUTER_MODELOS: "m1", GROQ_API_KEY: "q" };
  const fetchFn = async (url) => { urls.push(url); return new Response(JSON.stringify({ choices: [{ message: { content: "citação errada" }, finish_reason: "stop" }] })); };
  const r = await responderComFallback([], { maxTokens: 10, validar: () => false },
    { env, fetchFn, groq: async () => { groqChamadas += 1; return { ok: true, texto: "x" }; } });
  assert.equal(r.ok, false);
  assert.equal(r.invalida, true);
  assert.equal(urls.length + groqChamadas, 2);
});

test("todos os provedores fora do ar: erro diz que é indisponibilidade e o que fazer", async () => {
  const r = await perguntar({ gemini: 503, groq: () => "" });
  assert.equal(r.status, 502);
  assert.match(r.corpo.erro, /Não consegui responder agora[\s\S]*1 minuto/);
});

test("dossiê de versão anterior ainda responde: o texto oficial não depende da versão do resumo", async () => {
  const r = await perguntar({ dossie: { versao: 15, fonteLida: true, textoEdital: FONTE }, groq: citar("os serviços serão executados em até 45 (quarenta e cinco) dias corridos") });
  assert.equal(r.status, 200);
});

test("edital sem leitura pronta responde na hora (nunca o 'volte depois'); fonte extra também", async () => {
  // Sem chave do Gemini e sem PNCP alcançável: cai nos dados coletados, com o link, em vez do 409 antigo.
  const semDossie = await perguntar({ dossie: null, groq: invalida });
  assert.equal(semDossie.status, 200);
  assert.doesNotMatch(semDossie.corpo.resposta, /Ainda não li|entra na fila/);
  assert.match(semDossie.corpo.resposta, /pncp\.gov\.br\/app\/editais\/04285896000153\/2026\/61/);
  assert.equal(semDossie.corpo.leituraNaHora, true);
  assert.ok(semDossie.chamadas.some((u) => u.includes("incrementar_uso")), "conta na cota diária");
  const semLink = await perguntar({ numero: "fonte:licitacoes-e:123", groq: invalida });
  assert.equal(semLink.status, 400, "fora do PNCP sem link de portal permitido não é lido");
  const extra = await perguntar({ numero: "fonte:senac-am:008/2026", link: "https://am.senac.br/licitacao/x/", groq: invalida });
  assert.equal(extra.status, 200);
  assert.match(extra.corpo.resposta, /não estava disponível|não está disponível/);
  assert.equal(extra.chamadas.some((u) => /groq/.test(u)), false);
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

test("bomba de zip: arquivo acima de 40 MB e soma acima de 60 MB não são descompactados", async () => {
  const MB = 1024 * 1024;
  const interno = new AdmZip();
  interno.addFile("c.pdf", Buffer.alloc(35 * MB));
  const externo = new AdmZip();
  externo.addFile("edital.docx", docxComTexto(`Prazo de entrega de 15 dias corridos contados do empenho. ${"Demais condições no termo de referência. ".repeat(6)}`));
  externo.addFile("a.pdf", Buffer.alloc(35 * MB));
  externo.addFile("grande.pdf", Buffer.alloc(41 * MB));
  externo.addFile("b.zip", interno.toBuffer());
  const corpo = externo.toBuffer();
  const originalFetch = global.fetch;
  global.fetch = async (url) => /\/arquivos$/.test(url)
    ? new Response(JSON.stringify([{ sequencialDocumento: 1, titulo: "anexos.zip" }]))
    : new Response(corpo);
  try {
    const r = await __test.buscarTextoEdital(NUMERO, { ocrPDF: null });
    assert.match(r.texto || "", /Prazo de entrega de 15 dias/);
    const aviso = r.coberturaLeitura.documentosNaoLidos.join(" | ");
    assert.match(aviso, /grande\.pdf/);
    assert.match(aviso, /c\.pdf/);
    assert.match(aviso, /limite de descompactação/);
    assert.equal(r.coberturaLeitura.parcial, true);
  } finally { global.fetch = originalFetch; }
});

test("zip com planilha, .doc, .rar, imagem e mais de 12 PDFs: tudo que não vira texto fica como não lido (revisão 27/12)", async () => {
  const zip = new AdmZip();
  zip.addFile("edital.docx", docxComTexto(`Prazo de entrega de 15 dias corridos contados do empenho. ${"Demais condições no termo de referência. ".repeat(6)}`));
  for (const nome of ["planilha.xlsx", "modelo.doc", "anexos.rar", "foto.jpg"]) zip.addFile(nome, Buffer.from("conteudo"));
  zip.addFile("corrompido.pdf", Buffer.from("%PDF-1.4 lixo"));
  for (let i = 1; i <= 12; i++) zip.addFile(`extra${i}.pdf`, Buffer.from("%PDF-1.4 lixo"));
  const corpo = zip.toBuffer();
  const originalFetch = global.fetch;
  global.fetch = async (url) => /\/arquivos$/.test(url)
    ? new Response(JSON.stringify([{ sequencialDocumento: 1, titulo: "anexos.zip" }]))
    : new Response(corpo);
  try {
    const r = await __test.buscarTextoEdital(NUMERO, { ocrPDF: null });
    assert.match(r.texto || "", /Prazo de entrega de 15 dias/);
    const aviso = r.coberturaLeitura.documentosNaoLidos.join(" | ");
    for (const nome of ["modelo.doc", "anexos.rar", "foto.jpg"]) assert.match(aviso, new RegExp(`${nome.replace(".", "\\.")} \\(formato não lido`));
    // Planilha é só de apoio (informativo); imagem pode ser o TR escaneado e continua pendência.
    assert.doesNotMatch(aviso, /planilha\.xlsx/);
    assert.match(r.coberturaLeitura.documentosInformativos.join(" "), /planilha\.xlsx/);
    assert.doesNotMatch(r.coberturaLeitura.documentosInformativos.join(" "), /foto\.jpg/);
    assert.match(aviso, /corrompido\.pdf \((arquivo corrompido|sem texto)/);
    assert.match(aviso, /limite de 12 arquivos por zip/);
    assert.equal(r.coberturaLeitura.parcial, true);
  } finally { global.fetch = originalFetch; }
});

test("título codificado (Termo+de+Refer%c3%aancia) é decodificado e o TR ganha prioridade de leitura", () => {
  const lista = [
    { sequencialDocumento: 1, titulo: "Anexo II - Modelo de proposta" },
    { sequencialDocumento: 2, titulo: "Termo+de+Refer%c3%aancia" },
    { sequencialDocumento: 3, titulo: "Planilha 100%" },
  ];
  const escolhidos = __test.selecionarDocumentosParaLeitura(lista, 3);
  assert.equal(escolhidos[0].titulo, "Termo de Referência");
  assert.equal(escolhidos.find((d) => d.sequencialDocumento === 3).titulo, "Planilha 100%");
});

test("zip só com documento lido + planilha/imagem de apoio não fica parcial (não trava defesa nem cache)", async () => {
  const zip = new AdmZip();
  zip.addFile("edital.docx", docxComTexto(`Prazo de entrega de 15 dias corridos contados do empenho. ${"Demais condições no termo de referência. ".repeat(6)}`));
  for (const nome of ["planilha.xlsx", "orcamento.csv", "planta.dwg", "dados.xml"]) zip.addFile(nome, Buffer.from("conteudo"));
  const corpo = zip.toBuffer();
  const originalFetch = global.fetch;
  global.fetch = async (url) => /\/arquivos$/.test(url)
    ? new Response(JSON.stringify([{ sequencialDocumento: 1, titulo: "anexos.zip" }]))
    : new Response(corpo);
  try {
    const r = await __test.buscarTextoEdital(NUMERO, { ocrPDF: null });
    assert.equal(r.coberturaLeitura.parcial, false);
    assert.deepEqual(r.coberturaLeitura.documentosNaoLidos, []);
    for (const nome of [/planilha\.xlsx/, /orcamento\.csv/, /planta\.dwg/, /dados\.xml/]) assert.match(r.coberturaLeitura.documentosInformativos[0], nome);
  } finally { global.fetch = originalFetch; }
});
