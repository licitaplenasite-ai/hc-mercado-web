const test = require("node:test");
const assert = require("node:assert/strict");

test("etapa restringe requisitos aos IDs e categorias explícitas, inclusive bloco sem marcadores", () => {
  const { __test } = require("../lib/ia-edital");
  const mensagens = __test.mensagensDaEtapa(__test.INSTRUCOES_ETAPA, "Ficha", "", "--- Aviso ---\n[Página 1]\nPagamento em dez dias.");
  assert.match(mensagens[1].content, /Sem IDs marcados, requisitos deve ser \[\]/);
  assert.match(mensagens[1].content, /TODOS os IDs Rnnnn.*exatamente uma vez/);
  assert.match(mensagens[1].content, /Não gere ações, documentos, condições, prazos nem categorias/);
  assert.match(mensagens[1].content, /use somente campoId inteiro/);
  assert.doesNotMatch(mensagens[1].content, /Em fatos\.campo/);
});

function carregarComModelo(modelo) {
  const caminho = require.resolve("../lib/ia-edital");
  const anterior = process.env.GROQ_MODEL;
  if (modelo) process.env.GROQ_MODEL = modelo;
  else delete process.env.GROQ_MODEL;
  delete require.cache[caminho];
  const modulo = require("../lib/ia-edital");
  if (anterior === undefined) delete process.env.GROQ_MODEL;
  else process.env.GROQ_MODEL = anterior;
  return modulo;
}

test("ia-edital usa GPT-OSS 20B como modelo padrão suportado", async () => {
  const fetchOriginal = global.fetch;
  const modelos = [];
  global.fetch = async (_url, opcoes) => {
    modelos.push(JSON.parse(opcoes.body).model);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Resumo pronto" } }] }) };
  };
  try {
    const { __test } = carregarComModelo(null);
    const resposta = await __test.chamarGroq("chave-teste", [{ role: "user", content: "teste" }]);
    assert.equal(resposta.ok, true);
    assert.deepEqual(modelos, ["openai/gpt-oss-20b"]);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("ia-edital troca automaticamente um modelo aposentado pelo modelo suportado", async () => {
  const fetchOriginal = global.fetch;
  const modelos = [];
  global.fetch = async (_url, opcoes) => {
    const modelo = JSON.parse(opcoes.body).model;
    modelos.push(modelo);
    if (modelo === "modelo-aposentado") {
      return { ok: false, status: 404, text: async () => '{"error":{"code":"model_not_found"}}' };
    }
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Resumo pronto" } }] }) };
  };
  try {
    const { __test } = carregarComModelo("modelo-aposentado");
    const resposta = await __test.chamarGroq("chave-teste", [{ role: "user", content: "teste" }]);
    assert.equal(resposta.ok, true);
    assert.deepEqual(modelos, ["modelo-aposentado", "openai/gpt-oss-20b"]);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("consulta o cache antes de consumir a cota de IA", () => {
  const fs = require("node:fs");
  const fonte = fs.readFileSync(require.resolve("../lib/ia-edital"), "utf8");
  assert.ok(fonte.indexOf('storeResumos.get(edital.numeroControlePNCP') < fonte.indexOf('verificarLimiteDiario(sessao.userId, "ia-edital", 40)'));
});

test("síntese longa usa o modelo direto sem probe de ferramentas", async () => {
  const fetchOriginal = global.fetch;
  const chamadas = [];
  const fonte = "Fonte oficial extensa. ".repeat(200);
  global.fetch = async (_url, opcoes) => {
    const corpo = JSON.parse(opcoes.body); chamadas.push(corpo);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ requisitos: [], fatos: [{ campoId: require("../lib/ia-edital").__test.SCHEMA_ETAPA.properties.fatos.items.properties.campo.enum.indexOf("resumoGeral"), valor: "Síntese", referencia: "Fonte oficial" }] }) } }] }) };
  };
  try {
    const resultado = await carregarComModelo(null).__test.chamarSinteseEdital("chave-teste", [{ role: "user", content: fonte }]);
    assert.equal(resultado.ok, true);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].messages[0].content, fonte);
    for (const chamada of chamadas) {
      assert.equal(chamada.model, "openai/gpt-oss-120b");
      assert.equal(chamada.compound_custom, undefined);
      assert.equal(chamada.tool_choice, undefined);
      assert.equal(chamada.max_tokens, 4000);
      assert.equal(chamada.response_format.type, "json_schema");
      assert.equal(chamada.response_format.json_schema.strict, true);
      assert.equal(chamada.reasoning_effort, "low");
    }
  } finally { global.fetch = fetchOriginal; }
});

test("não envia fonte se o provedor rejeitar a desativação de ferramentas", async () => {
  const fetchOriginal = global.fetch;
  let chamadas = 0;
  global.fetch = async () => { chamadas++; return { ok: false, status: 400, text: async () => '{"error":{"message":"unsupported parameter"}}' }; };
  try {
    const resultado = await carregarComModelo(null).__test.chamarSinteseEdital("chave-teste", [{ role: "user", content: "Fonte. ".repeat(200) }]);
    assert.equal(resultado.ok, false);
    assert.equal(chamadas, 1);
  } finally { global.fetch = fetchOriginal; }
});

test("rejeita resposta do sistema longo que informe ferramentas executadas", async () => {
  const fetchOriginal = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}', executed_tools: [{ type: "web_search" }] } }] }) });
  try {
    const resultado = await carregarComModelo(null).__test.chamarSinteseEdital("chave-teste", [{ role: "user", content: "Fonte. ".repeat(200) }]);
    assert.equal(resultado.ok, false);
    assert.match(resultado.erro, /ferramentas/);
  } finally { global.fetch = fetchOriginal; }
});

test("diagnóstico de 413 conserva somente código permitido e limites numéricos", async () => {
  const fetchOriginal = global.fetch;
  const warnOriginal = console.warn;
  const logs = [];
  console.warn = (...args) => logs.push(args.join(" "));
  global.fetch = async () => ({ ok: false, status: 413, headers: { get: () => null }, text: async () => JSON.stringify({
    error: { code: "rate_limit_exceeded", message: "Private organization SECRET_ORG. Limit 8000, Requested 59,598; Used 42. Key SECRET_KEY" },
  }) });
  try {
    const resultado = await carregarComModelo(null).__test.chamarGroq("SECRET_KEY", [{ role: "user", content: "DOCUMENTO_PRIVADO" }]);
    assert.equal(resultado.ok, false);
    const { mensagem, ...diagnostico } = resultado.diagnostico;
    assert.deepEqual(diagnostico, { status: 413, codigo: "rate_limit_exceeded", limites: { limit: 8000, requested: 59598, used: 42 }, medidas: [], contexto: false });
    assert.match(mensagem, /Limit 8000/);
    assert.ok(!JSON.stringify([resultado, logs]).match(/SECRET|DOCUMENTO_PRIVADO/));
  } finally { global.fetch = fetchOriginal; console.warn = warnOriginal; }
});

test("diagnóstico 413 redige segredos e conserva somente mensagem técnica limitada e campos numéricos", async () => {
  const originalFetch = global.fetch, originalWarn = console.warn;
  const logs = [];
  console.warn = (...valores) => logs.push(valores);
  global.fetch = async () => ({ ok: false, status: 413, headers: { get: () => null }, text: async () => JSON.stringify({ error: {
    code: "request_too_large", type: "tokens", input_tokens: 12000, output_tokens: 6000, max_tokens: 10000, requested: "segredo-campo",
    message: "Request too large for organization org_privada. Input tokens exceeded maximum 10000. https://privado.invalid/?token=abc usuario@privado.invalid gsk_segredo123 Bearer senha-secreta DocumentoPrivado " + "request ".repeat(300),
  } }) });
  try {
    const resultado = await carregarComModelo(null).__test.chamarGroq("chave-teste", [{ role: "user", content: "dados" }]);
    assert.ok(resultado.diagnostico.mensagem.length <= 800);
    assert.match(resultado.diagnostico.mensagem, /Input tokens exceeded maximum 10000/);
    assert.equal(resultado.diagnostico.limites.input_tokens, 12000);
    assert.equal(resultado.diagnostico.tipo, "tokens");
    assert.equal(resultado.diagnostico.limites.max_tokens, 10000);
    assert.equal(resultado.diagnostico.limites.requested, undefined);
    assert.doesNotMatch(JSON.stringify([resultado, logs]), /org_privada|privado\.invalid|gsk_segredo|senha-secreta|DocumentoPrivado|segredo-campo/);
  } finally { global.fetch = originalFetch; console.warn = originalWarn; }
});

test("não deixa um rótulo operacional engolir o texto seguinte do portal", () => {
  const { __test } = carregarComModelo(null);
  const texto = "Critério de Julgamento - Menor preço por item MODO DE DISPUTA - Aberto PREFERÊNCIA ME/EPP - Sim";
  assert.equal(__test.valorRotuladoDoTexto(texto, "Critério de Julgamento"), "Menor preço por item");
});

test("metadados de resposta sem JSON não incluem conteúdo nem identificadores", async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "CONTEUDO_RESERVADO", reasoning: "RACIOCINIO_RESERVADO" } }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, outro: "SEGREDO" } }) });
  try {
    const resultado = await carregarComModelo(null).__test.chamarGroq("chave-teste", [{ role: "user", content: "Fonte" }]);
    assert.equal(resultado.diagnostico.finalizacao, "stop");
    assert.equal(resultado.diagnostico.caracteres, 18);
    assert.equal(resultado.diagnostico.total_tokens, 120);
    assert.doesNotMatch(JSON.stringify(resultado.diagnostico), /CONTEUDO_RESERVADO|RACIOCINIO_RESERVADO|SEGREDO/);
  } finally { global.fetch = originalFetch; }
});

test("remove combinações artificiais de certidões antes de exibir o dossiê", () => {
  const { __test } = carregarComModelo(null);
  const lista = __test.normalizarListaDoDossie([
    "Certidão negativa de débitos federais",
    "Certidão Negativa de Débitos de Tributos Federais – Receita Federal – Receita Estadual – Receita Municipal – ICMS – PIS/PASEP – COFINS – INSS",
    "Certidão negativa de débitos federais",
    "Certidão negativa de débitos trabalhistas",
  ], 15);
  assert.deepEqual(lista, [
    "Certidão negativa de débitos federais",
    "Certidão negativa de débitos trabalhistas",
  ]);
});

test("consulta operacional preserva o texto de documentos estruturados", () => {
  const { __test } = carregarComModelo(null);
  const lista = __test.normalizarListaDoDossie([
    { texto: "Registro comercial (Edital 9.1)", categoria: "Jurídica" },
    { texto: "Certidão fiscal (Edital 9.2)", categoria: "Fiscal" },
    { texto: "Registro comercial (Edital 9.1)", categoria: "Jurídica" },
  ], 15);
  assert.deepEqual(lista, ["Registro comercial (Edital 9.1)", "Certidão fiscal (Edital 9.2)"]);
});

test("síntese rejeita entrada acima do orçamento antes de chamar provedor", async () => {
  const anterior = global.fetch; let chamadas = 0;
  global.fetch = async () => { chamadas++; throw new Error("Não deve chamar"); };
  try {
    const resultado = await carregarComModelo(null).__test.chamarSinteseEdital("chave-teste", [{ role: "user", content: "Habilitação e condições. ".repeat(10000) }]);
    assert.equal(resultado.ok, false); assert.equal(chamadas, 0); assert.match(resultado.erro, /orçamento/);
  } finally { global.fetch = anterior; }
});

test("campos canônicos rejeitam sigla como UASG e estimativa zero sem evidência", () => {
  const { aplicarCamposOperacionaisDoTexto } = carregarComModelo(null).__test;
  const estrutura = { identificacao: { uasg: "CSC" }, detalhes: { valorEstimado: "0" } };
  aplicarCamposOperacionaisDoTexto(estrutura, "Edital do CSC.");
  assert.equal(estrutura.identificacao.uasg, "Não informado");
  assert.equal(estrutura.detalhes.valorEstimado, "Não informado");
  aplicarCamposOperacionaisDoTexto(estrutura, "UASG: 123456", { valor: 2500 });
  assert.equal(estrutura.identificacao.uasg, "123456");
  const comValor = { detalhes: { valorEstimado: "0" } };
  aplicarCamposOperacionaisDoTexto(comValor, "Edital oficial", { uasg: "654321", valor: 2500 });
  assert.equal(comValor.identificacao.uasg, "654321");
  assert.equal(comValor.detalhes.valorEstimado, "2500");
});

test("duração da disputa e empate ME/EPP não preenchem intervalo ou margem", () => {
  const { aplicarCamposOperacionaisDoTexto } = carregarComModelo(null).__test;
  const estrutura = { sessaoPublica: { intervaloMinimo: "4 minutos" }, detalhes: { margemPreferencia: "5%" }, criteriosProposta: { exigenciasPropostaComercial: "Marca e modelo obrigatórios" }, requisitosProposta: ["Proposta inicial: marca e modelo facultativos.", "Proposta reformulada: informar marca e modelo, se houver."] };
  aplicarCamposOperacionaisDoTexto(estrutura, "9.5.1. A duração da etapa de lances será de 4 minutos. 10.1. Empate ME/EPP até 5%, se a melhor oferta não for ME/EPP; apresentar preço inferior em 5 minutos.");
  assert.equal(estrutura.sessaoPublica.intervaloMinimo, "Não informado");
  assert.equal(estrutura.detalhes.margemPreferencia, "Não informado");
  assert.match(estrutura.criteriosProposta.exigenciasPropostaComercial, /facultativos/);
  assert.match(estrutura.criteriosProposta.exigenciasPropostaComercial, /se houver/);
  assert.doesNotMatch(estrutura.criteriosProposta.exigenciasPropostaComercial, /obrigatórios/);
});

test("intervalo monetário e margem expressamente definidos mantêm evidência", () => {
  const { aplicarCamposOperacionaisDoTexto } = carregarComModelo(null).__test;
  const estrutura = {};
  aplicarCamposOperacionaisDoTexto(estrutura, "Intervalo mínimo de diferença entre lances: R$ 10,00. Margem de preferência: 8% para produtos nacionais.");
  assert.match(estrutura.sessaoPublica.intervaloMinimo, /R\$ 10,00/);
  assert.match(estrutura.detalhes.margemPreferencia, /8%/);
});

test("margem e intervalo conservam condições após medida sem absorver cláusula seguinte", () => {
  const { aplicarCamposOperacionaisDoTexto } = carregarComModelo(null).__test;
  const estrutura = {};
  aplicarCamposOperacionaisDoTexto(estrutura, "8.1. A margem de preferência será de 8% exclusivamente para produtos\nnacionais, mediante comprovação da origem. 8.2. O intervalo mínimo entre lances será de R$ 10,00,\naplicável somente ao lote integral. 8.3. A entrega ocorrerá no almoxarifado.");
  assert.match(estrutura.detalhes.margemPreferencia, /8% exclusivamente para produtos nacionais, mediante comprovação da origem/);
  assert.doesNotMatch(estrutura.detalhes.margemPreferencia, /intervalo/);
  assert.match(estrutura.sessaoPublica.intervaloMinimo, /R\$ 10,00, aplicável somente ao lote integral/);
  assert.doesNotMatch(estrutura.sessaoPublica.intervaloMinimo, /almoxarifado/);
});

test("contrato operacional rejeita IDs-only vazios e IDs de outra categoria", () => {
  const { converterEtapaOperacional } = carregarComModelo(null).__test;
  const fonte = "--- Edital ---\n[Página 1]\n2.3. Início da sessão às 09:30.\n[EXIGÊNCIA R0043 documentosCredenciamento]\n4.5. Para cadastro provisório, apresentar documentação até 2 dias úteis antes do certame.";
  assert.equal(converterEtapaOperacional({ requisitos: [], fatos: [] }, fonte), null);
  assert.equal(converterEtapaOperacional({ requisitos: ["R0043"], fatos: [] }, fonte), null);
  const item = { acao: "Apresentar", documento: "documentação para cadastro provisório", condicoes: "Para licitantes não cadastrados", prazo: "até 2 dias úteis antes do certame", ids: ["R0043"], categoria: "documentosCredenciamento" };
  for (const alteracao of [{ acao: "R0043" }, { documento: "R0043" }, { acao: "Sim" }, { acao: "Edital página 3" }, { ids: ["R0001"] }, { categoria: "documentosHabilitacao" }]) assert.equal(converterEtapaOperacional({ requisitos: [{ ...item, ...alteracao }], fatos: [] }, fonte), null);
  const estrutura = converterEtapaOperacional({ requisitos: [item], fatos: [{ campo: "sessaoPublica.horario", valor: "09:30", referencia: "Edital, página 1, cláusula 2.3" }] }, fonte);
  assert.match(estrutura.documentosCredenciamento.join("\n"), /4\.5\..*cadastro provisório.*apresentar documentação.*2 dias úteis/);
  assert.doesNotMatch(estrutura.documentosCredenciamento.join("\n"), /não cadastrados/);
  assert.match(estrutura.sessaoPublica.horario, /09:30/);
});

test("token budget conta schema estrito além das mensagens", () => {
  const { tokensEntradaResumo, montarCorpoGroq, schemaTransporteDaEtapa, mensagensTransporteDaEtapa } = carregarComModelo(null).__test;
  const { Tiktoken } = require("js-tiktoken/lite");
  const tokenizer = new Tiktoken(require("js-tiktoken/ranks/o200k_base"));
  const mensagens = [{ role: "user", content: "Órgão e condições" }];
  const corpo = montarCorpoGroq("openai/gpt-oss-120b", mensagensTransporteDaEtapa(mensagens), { maxTokens: 2200, schema: schemaTransporteDaEtapa(mensagens), reasoningEffort: "low" });
  assert.equal(tokensEntradaResumo(mensagens), 256 + tokenizer.encode(JSON.stringify(corpo), [], []).length);
  assert.ok(tokensEntradaResumo(mensagens) > 256 + tokenizer.encode(JSON.stringify(mensagens), [], []).length);
});

test("minuta usa schema narrativo contado e não aceita campo escalar fora do contrato", () => {
  const t = carregarComModelo(null).__test;
  const fonte = "--- Edital ---\n[Página 32]\nANEXO I - MINUTA DE CONTRATO\n3.1. Valor R$ ______.\n6.2. Reajuste pelo IPCA após um ano.";
  const mensagens = t.mensagensDaEtapa(t.INSTRUCOES_MINUTA, "", "", fonte);
  assert.equal(t.schemaDaEtapa(mensagens), t.SCHEMA_MINUTA);
  const { Tiktoken } = require("js-tiktoken/lite");
  const tokenizer = new Tiktoken(require("js-tiktoken/ranks/o200k_base"));
  const corpo = t.montarCorpoGroq("openai/gpt-oss-120b", t.mensagensTransporteDaEtapa(mensagens), { maxTokens: 2200, schema: t.schemaTransporteDaEtapa(mensagens), reasoningEffort: "low" });
  assert.equal(t.tokensEntradaResumo(mensagens), 256 + tokenizer.encode(JSON.stringify(corpo), [], []).length);
  assert.equal(t.converterEtapaOperacional({ requisitos: [], fatos: [{ campo: "detalhes.exigeAmostra", valor: "Bens sem cantos cortantes", referencia: "Edital p.32" }] }, fonte, t.SCHEMA_MINUTA), null);
  const dados = { requisitos: [], fatos: [
    { campo: "outrasInformacoesRelevantes", valor: "Contrato R$ ______", referencia: "Edital p.32" },
    { campo: "outrasInformacoesRelevantes", valor: "Reajuste pelo IPCA após um ano", referencia: "Edital p.32, cláusula 6.2" },
    { campo: "outrasInformacoesRelevantes", valor: "Dado sem fonte", referencia: "Outro documento p.32" },
  ] };
  assert.deepEqual(t.converterEtapaOperacional(dados, fonte, t.SCHEMA_MINUTA).outrasInformacoesRelevantes, ["Reajuste pelo IPCA após um ano [Edital p.32, cláusula 6.2]"]);
});

test("DOCX sem paginação conserva fato por documento e cláusula única", () => {
  const { converterEtapaOperacional } = carregarComModelo(null).__test;
  const { validarFatosDaFonte, paginasDaFonte, localizarReferencia } = require("../_edital_operacional");
  const fonte = "--- Edital.docx ---\n1. DAS AMOSTRAS\n1.1 Não será exigida amostra nesta licitação.";
  const dados = { requisitos: [], fatos: [{ campo: "detalhes.exigeAmostra", valor: "Não será exigida amostra nesta licitação.", referencia: "Edital.docx, cláusula 1.1" }] };
  const estrutura = converterEtapaOperacional(dados, fonte);
  validarFatosDaFonte(estrutura, fonte);
  assert.match(estrutura.detalhes.exigeAmostra, /Não será exigida amostra/);
  assert.ok(paginasDaFonte(fonte).every((parte) => parte.pagina === ""));
  assert.equal(localizarReferencia("Edital.docx, página 1", paginasDaFonte(fonte)), null);
  const ambiguo = fonte + "\n1.1 Apresentar amostra quando convocado.";
  assert.equal(localizarReferencia("Edital.docx, cláusula 1.1", paginasDaFonte(ambiguo)), null);
  const pdf = "--- Edital.pdf ---\n[Página 1]\n1.1 Apresentar amostra.";
  assert.equal(localizarReferencia("Edital.pdf, cláusula 1.1", paginasDaFonte(pdf)), null);
  assert.ok(localizarReferencia("Edital.pdf, página 1", paginasDaFonte(pdf)));
  const minuta = paginasDaFonte("--- Edital.docx ---\nANEXO I - MINUTA DE CONTRATO\n1.1 Reajuste anual.\nANEXO II - DECLARAÇÃO\n2.1 Declaro conhecer o objeto.");
  assert.deepEqual(minuta.map((parte) => parte.minuta), [true, false]);
});

test("400 de schema preserva evidência privada sem vazar saída ou segredo nos logs", async () => {
  const fetchAnterior = global.fetch, warnAnterior = console.warn; const logs = [];
  global.fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { code: "json_validate_failed", type: "invalid_request_error", message: "Failed to generate JSON. gsk_segredo user@example.com", failed_generation: "texto público parcial do edital".repeat(2000) } }) });
  console.warn = (...partes) => logs.push(partes.join(" "));
  try {
    const resultado = await carregarComModelo(null).__test.chamarSinteseEdital("chave-teste", [{ role: "user", content: "Fonte oficial" }]);
    assert.equal(resultado.ok, false); assert.equal(resultado.diagnostico.status, 400);
    assert.equal(resultado.diagnostico.codigo, "json_validate_failed");
    assert.equal(resultado.diagnostico.parsing, "erro_schema_provedor");
    assert.match(resultado.texto, /texto público parcial/);
    assert.equal(resultado.texto.length, 32000);
    assert.doesNotMatch(logs.join(" "), /gsk_segredo|user@example.com|texto público parcial/);
    assert.doesNotMatch(resultado.erro, /gsk_segredo|user@example.com|texto público parcial/);
  } finally { global.fetch = fetchAnterior; console.warn = warnAnterior; }
});

test("saída dinâmica aproveita folga e mantém request completo mais saída abaixo de 7200", () => {
  const { orcamentoResumo, tokensEntradaResumo, cabeResumo } = carregarComModelo(null).__test;
  const mensagens = (repeticoes) => [{ role: "user", content: "Exigências de habilitação e condições. ".repeat(repeticoes) }];
  assert.equal(orcamentoResumo(mensagens(1)).saida, 4000);
  let reduzida = false, recusada = false;
  for (const repeticoes of [1, 100, 200, 300, 400, 500, 1000]) {
    const pedido = mensagens(repeticoes), orcamento = orcamentoResumo(pedido);
    assert.equal(orcamento.entrada, tokensEntradaResumo(pedido, orcamento.saida));
    assert.ok(orcamento.saida <= 4000);
    if (cabeResumo(pedido, orcamento)) {
      assert.ok(orcamento.entrada <= 5000);
      assert.ok(orcamento.entrada + orcamento.saida <= 7200);
      assert.ok(orcamento.saida >= 2200);
      if (orcamento.saida < 4000) reduzida = true;
    } else recusada = true;
  }
  assert.equal(reduzida, true); assert.equal(recusada, true);
});

test("instruções de síntese priorizam contrato e transcrição de condições antes da fonte", () => {
  const t = carregarComModelo(null).__test;
  const mensagens = t.mensagensDaEtapa(t.INSTRUCOES_ETAPA, "Ficha", "", "--- TR ---\n[Página 1]\n9.1. Os preços são fixos por um ano.");
  assert.match(mensagens[0].content, /analiseCritica\.previsaoReajuste/);
  assert.match(mensagens[0].content, /transcreva literalmente/);
  assert.match(mensagens[0].content, /Não use a ficha/);
  assert.match(mensagens[1].content, /INÍCIO DA FONTE OFICIAL/);
  assert.match(mensagens[1].content, /FIM DA FONTE OFICIAL/);
});

test("conversão local também rejeita propriedades fora do JSON Schema estrito", () => {
  const t = carregarComModelo(null).__test;
  const fonte = "--- TR ---\n[Página 1]\n9.1. Preços fixos por um ano.";
  assert.equal(t.converterEtapaOperacional({ requisitos: [], fatos: [], detalhes: { reajuste: "IPCA" } }, fonte), null);
  assert.equal(t.converterEtapaOperacional({ requisitos: [], fatos: [{ campo: "analiseCritica.previsaoReajuste", valor: "Preços fixos", referencia: "TR, página 1", reajuste: "IPCA" }] }, fonte), null);
});

test("ID da categoria correta não autoriza trocar cláusula por ato do pregoeiro", () => {
  const t = carregarComModelo(null).__test;
  const fonte = "--- Edital ---\n[Página 5]\n10 - DA PROPOSTA\n[EXIGÊNCIA R0024 requisitosProposta]\n10.2. Deverão ser respeitados os valores de referência para cada item dos lotes, quando houver.";
  const dados = { requisitos: [{ acao: "Examinar", documento: "proposta classificada em primeiro lugar pelo pregoeiro", condicoes: "", prazo: "", ids: ["R0024"], categoria: "requisitosProposta" }], fatos: [] };
  const est = t.converterEtapaOperacional(dados, fonte);
  assert.match(est.requisitosProposta.join("\n"), /10\.2\..*valores de referência.*quando houver/);
  assert.doesNotMatch(est.requisitosProposta.join("\n"), /Examinar.*pregoeiro/);
  assert.match(est.pendenciasParaConferencia.join("\n"), /cláusulas literais.*síntese.*IA/);
});

test("conversão híbrida recebe só fonte delimitada e conserva texto documental legítimo", async () => {
  const t = carregarComModelo(null).__test;
  const fonte = "--- Edital ---\n[Página 5]\n10 - DA PROPOSTA\n[EXIGÊNCIA R0024 requisitosProposta]\n10.2. Deverão ser respeitados os valores de referência quando houver. A expressão FIM DA FONTE OFICIAL citada aqui pertence ao documento.";
  const mensagens = t.mensagensDaEtapa(t.INSTRUCOES_ETAPA, "1. Ficha privada não é documento", "", fonte);
  const dados = { requisitos: ["R0024"], fatos: [] };
  const fetchOriginal = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(dados) }, finish_reason: "stop" }] }) });
  try {
    const resultado = await t.chamarSinteseEdital("chave-teste", mensagens);
    assert.equal(resultado.ok, true);
    const item = JSON.parse(resultado.texto).requisitosProposta.join("\n");
    assert.match(item, /expressão FIM DA FONTE OFICIAL citada aqui pertence ao documento\./);
    assert.doesNotMatch(item, /documento\. FIM DA FONTE OFICIAL/);
    assert.doesNotMatch(item, /Ficha privada|INÍCIO DA FONTE OFICIAL/);
    assert.ok(mensagens[1].content.endsWith("\nFIM DA FONTE OFICIAL"));
    assert.ok(mensagens[1].content.includes(fonte));
  } finally { global.fetch = fetchOriginal; }
});

test("nova leitura só vale para dossiê parcial e no máximo uma vez por hora", () => {
  const { pedidoDeNovaLeitura } = require("../lib/ia-edital").__test;
  const agora = Date.parse("2026-11-19T12:00:00Z");
  const parcial = (geradoEm) => ({ geradoEm, estrutura: { coberturaLeitura: { parcial: true } } });
  assert.equal(pedidoDeNovaLeitura({ novaLeitura: true }, parcial("2026-11-19T10:00:00Z"), agora), true);
  assert.equal(pedidoDeNovaLeitura({ novaLeitura: true }, parcial("2026-11-19T11:30:00Z"), agora), false);
  assert.equal(pedidoDeNovaLeitura({ novaLeitura: "sim" }, parcial("2026-11-19T10:00:00Z"), agora), false);
  assert.equal(pedidoDeNovaLeitura({}, parcial("2026-11-19T10:00:00Z"), agora), false);
  assert.equal(pedidoDeNovaLeitura({ novaLeitura: true }, { geradoEm: "2026-11-19T10:00:00Z", estrutura: { coberturaLeitura: { parcial: false } } }, agora), false);
});

test("pedido de nova leitura zera as tentativas na fila; clique comum preserva", async () => {
  const fetchOriginal = global.fetch;
  const chaveOriginal = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const corpos = [];
  process.env.SUPABASE_SERVICE_ROLE_KEY = "teste";
  global.fetch = async (_url, opcoes) => { corpos.push(JSON.parse(opcoes.body)[0]); return { ok: true }; };
  try {
    const { enfileirarDossie } = require("../_dossies_persistidos");
    await enfileirarDossie("1-1-000001/2026");
    await enfileirarDossie("1-1-000001/2026", { novaLeitura: true });
    assert.equal("tentativas" in corpos[0], false);
    assert.equal(corpos[1].tentativas, 0);
    assert.equal(corpos[1].concluido_em, null);
  } finally {
    global.fetch = fetchOriginal;
    if (chaveOriginal === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveOriginal;
  }
});

test("chamarIA usa o Gemini primeiro, com o contrato estruturado, e a Groq só como reserva", async () => {
  const fetchOriginal = global.fetch;
  const anterior = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "gemini-teste";
  const chamadas = [];
  let geminiFalha = false;
  global.fetch = async (url, opcoes) => {
    const host = new URL(url).host;
    const corpo = JSON.parse(opcoes.body);
    chamadas.push(`${host.split(".")[0]}/${corpo.model}/${corpo.response_format?.type || "-"}`);
    if (host.startsWith("generativelanguage") && geminiFalha) return { ok: false, status: 429, text: async () => "" };
    return { ok: true, json: async () => ({ choices: [{ message: { content: "{\"ok\":true}" }, finish_reason: "stop" }] }) };
  };
  try {
    const { __test } = carregarComModelo(null);
    const primeiro = await __test.chamarIA("groq-teste", [{ role: "user", content: "x" }], { json: true, maxTokens: 100, timeoutMs: 9000 });
    assert.deepEqual([primeiro.ok, primeiro.provedor], [true, "gemini"]);
    assert.deepEqual(chamadas, ["generativelanguage/gemini-3.8-flash/json_object"]);
    chamadas.length = 0;
    geminiFalha = true;
    const reserva = await __test.chamarIA("groq-teste", [{ role: "user", content: "x" }], { json: true, maxTokens: 100, timeoutMs: 9000 });
    assert.equal(reserva.ok, true);
    assert.deepEqual(chamadas, ["generativelanguage/gemini-3.8-flash/json_object", "api/openai/gpt-oss-20b/json_object"]);
    const semGroq = await __test.chamarIA(undefined, [{ role: "user", content: "x" }], { timeoutMs: 9000 });
    assert.equal(semGroq.ok, false);
  } finally {
    global.fetch = fetchOriginal;
    if (anterior === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = anterior;
  }
});

test("enfileirarDossie só diz ok quando gravou na fila; falha de infraestrutura volta sem status (não bloqueia)", async () => {
  const fetchOriginal = global.fetch;
  const chaveOriginal = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { enfileirarDossie } = require("../_dossies_persistidos");
  try {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const semChave = await enfileirarDossie("1-1-000001/2026");
    assert.equal(semChave.ok, false);
    assert.equal(semChave.status, undefined);
    assert.match(semChave.motivo, /chave/);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "teste";
    global.fetch = async () => ({ ok: false, status: 500 });
    const recusado = await enfileirarDossie("1-1-000001/2026");
    assert.deepEqual([recusado.ok, recusado.status], [false, undefined]);
    assert.match(recusado.motivo, /HTTP 500/);
    global.fetch = async () => { throw new TypeError("rede"); };
    assert.equal((await enfileirarDossie("1-1-000001/2026")).ok, false);
    global.fetch = async () => ({ ok: true });
    assert.equal((await enfileirarDossie("1-1-000001/2026")).ok, true);
  } finally {
    global.fetch = fetchOriginal;
    if (chaveOriginal === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveOriginal;
  }
});

test("aviso do ZIP grande só promete o robô com a fila confirmada a tempo; senão, frase neutra", async () => {
  const { avisosComFila } = require("../lib/ia-edital").__test;
  const { AVISO_LINK, AVISO_ROBO } = require("../_pergunta_pdf");
  const avisos = [`ZIP com PDF grande demais para abrir na hora (tr.pdf). ${AVISO_LINK}`, "outro aviso"];
  assert.match((await avisosComFila(avisos, Promise.resolve({ ok: true })))[0], new RegExp(AVISO_ROBO.slice(0, 20)));
  assert.deepEqual(await avisosComFila(avisos, Promise.resolve({ ok: false, motivo: "fila sem chave de serviço" })), avisos);
  assert.deepEqual(await avisosComFila(avisos, Promise.resolve(null)), avisos);
  assert.deepEqual(await avisosComFila(avisos, null), avisos);
  const lenta = new Promise((ok) => setTimeout(() => ok({ ok: true }), 200));
  const inicio = Date.now();
  assert.deepEqual(await avisosComFila(avisos, lenta, 30), avisos);
  assert.ok(Date.now() - inicio < 150, "não espera a fila além do prazo");
});
