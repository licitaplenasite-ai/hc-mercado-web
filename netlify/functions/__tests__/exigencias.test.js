const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { juntarExigencias, classificar, marcarIncomuns, coberturaPorDocumento, estadoDaEtapa,
  blocosParaSegundaPassada, validarSegundaPassada, separarPorDocumento, tipoDocumentoDaExigencia } = require("../_exigencias");

const pasta = path.join(__dirname, "fixtures", "exigencias");
const dossies = require("./fixtures/exigencias/dossies.json");
function caso(nome) {
  const textoFonte = fs.readFileSync(path.join(pasta, `${nome}.txt`), "utf8").replace(/\r\n/g, "\n");
  const { dossieIA, coberturaLeitura, ufSede } = dossies[nome];
  const { exigencias, avisos } = juntarExigencias({ dossieIA, textoFonte });
  const textoPorDocumento = separarPorDocumento(textoFonte);
  const cobertura = coberturaPorDocumento({ documentos: coberturaLeitura, exigencias, textoPorDocumento });
  return { textoFonte, exigencias, avisos, ufSede, textoPorDocumento, cobertura, marcadas: marcarIncomuns(exigencias, { ufSede }) };
}
const achar = (lista, re) => lista.find((e) => re.test(e.texto));

test("declaração escondida no TR aparece mesmo quando a IA não a listou", () => {
  const { exigencias, textoFonte } = caso("pe-limpeza");
  const pegadinha = achar(exigencias, /sede ou filial na cidade de Manaus/);
  assert.ok(pegadinha, "a declaração do TR sumiu");
  assert.equal(pegadinha.origem, "leitura_deterministica");
  assert.equal(pegadinha.aviso, "a IA não listou; confira");
  assert.equal(pegadinha.documento, "Termo de Referencia (#2)");
  assert.equal(pegadinha.pagina, "14");
  assert.equal(pegadinha.categoria, "declaracao");
  assert.ok(textoFonte.includes(pegadinha.trecho), "trecho deve ser literal");
  assert.ok(pegadinha.trecho.length <= 600);
});

test("item nas duas fontes vira 'ambas' sem duplicar; item só da IA localizado herda página", () => {
  const { exigencias } = caso("pe-limpeza");
  const fgts = exigencias.filter((e) => /FGTS/.test(e.texto));
  assert.equal(fgts.length, 1, "FGTS da IA deve fundir com a regra");
  assert.equal(fgts[0].origem, "ambas");
  assert.equal(fgts[0].aviso, undefined);
  // Desde 27/12 a regra também cataloga a vistoria fora da seção de habilitação: funde com a IA.
  const visita = exigencias.find((e) => /vistoria técnica/i.test(e.texto));
  assert.equal(visita.origem, "ambas");
  assert.equal(visita.pagina, "14");
  assert.match(visita.trecho, /^A vistoria técnica ao local/);
  const amostra = exigencias.filter((e) => /amostra/i.test(e.texto));
  assert.equal(amostra.length, 1);
  assert.equal(amostra[0].origem, "ambas");
});

test("item inventado pela IA (sem trecho na fonte) vai para conferir", () => {
  const { exigencias } = caso("pe-limpeza");
  const iso = achar(exigencias, /ISO 9001/);
  assert.equal(iso.origem, "ia_sem_trecho");
  assert.equal(iso.estado, "conferir");
  assert.equal(iso.trecho, null);
  assert.match(iso.aviso, /não foi localizado/);
});

test("sem dossiê da IA ou sem fonte, avisa em vez de falhar calado", () => {
  const sem = juntarExigencias({ textoFonte: "", dossieIA: null });
  assert.deepEqual(sem.exigencias, []);
  assert.equal(sem.avisos.length, 2);
  const { textoFonte } = caso("pe-limpeza");
  const faltando = juntarExigencias({ textoFonte, dossieIA: {}, documentos: ["Anexo X (#9)"] });
  assert.ok(faltando.avisos.some((a) => /Anexo X \(#9\) não aparece/.test(a)));
  const invalido = juntarExigencias({ textoFonte, dossieIA: { declaracoesExigidas: [42] } });
  assert.ok(invalido.avisos.some((a) => /formato inválido/.test(a)));
});

test("anexo ilegível deixa a etapa em aguardando_leitura com lista explícita", () => {
  const { cobertura } = caso("pe-material");
  const anexo = cobertura.documentos.find((d) => d.documento === "Anexo IV - Planilha de Precos (#4)");
  assert.equal(anexo.estado, "nao_lido");
  assert.equal(anexo.motivo, "não foi possível ler");
  const etapa = estadoDaEtapa(cobertura);
  assert.equal(etapa.estado, "aguardando_leitura");
  assert.deepEqual(etapa.lidos, ["Edital PE 30-2026 (#1)", "Termo de Referencia (#2)"]);
  assert.deepEqual(etapa.naoLidos.map((d) => d.documento), ["Anexo IV - Planilha de Precos (#4)"]);
  assert.match(etapa.mensagem, /Não consegui ler o anexo Anexo IV/);
  assert.doesNotMatch(etapa.mensagem, /não informado/i);
});

test("leitura parcial, pendência geral e cobertura ausente também bloqueiam", () => {
  const textoPorDocumento = { "Edital (#1)": "[Página 1]\nTexto do edital." };
  const parcial = coberturaPorDocumento({ textoPorDocumento,
    documentos: { documentosLidos: ["Edital (#1)"], documentosNaoLidos: ["Edital (#1), páginas 3: pouco texto extraível; conferir imagens e tabelas"] } });
  assert.equal(parcial.documentos[0].estado, "parcial");
  assert.equal(estadoDaEtapa(parcial).estado, "aguardando_leitura");
  const geral = coberturaPorDocumento({ textoPorDocumento,
    documentos: { documentosLidos: ["Edital (#1)"], documentosNaoLidos: ["Texto excedeu o limite de leitura; conteúdo final não analisado"] } });
  assert.deepEqual(geral.pendenciasGerais, ["Texto excedeu o limite de leitura; conteúdo final não analisado"]);
  assert.equal(estadoDaEtapa(geral).estado, "aguardando_leitura");
  assert.equal(estadoDaEtapa(coberturaPorDocumento({ textoPorDocumento })).estado, "aguardando_leitura");
  assert.equal(estadoDaEtapa(null).estado, "aguardando_leitura");
  const semTexto = coberturaPorDocumento({ documentos: { documentosLidos: ["Edital (#1)"], documentosNaoLidos: [] } });
  assert.equal(semTexto.documentos[0].estado, "nao_lido");
});

test("tudo lido fica pronto", () => {
  const etapa = estadoDaEtapa(caso("pe-limpeza").cobertura);
  assert.equal(etapa.estado, "pronto");
  assert.equal(etapa.lidos.length, 3);
  assert.deepEqual(etapa.alertas, []);
});

test("alerta de cobertura dispara para TR lido com gatilho e zero exigências", () => {
  const { cobertura, exigencias } = caso("cc-reforma");
  assert.ok(!exigencias.some((e) => /responsabilidade ambiental/.test(e.texto)), "pré-condição: nenhuma fonte extraiu");
  assert.equal(cobertura.alertas.length, 1);
  const [alerta] = cobertura.alertas;
  assert.equal(alerta.documento, "Termo de Referencia (#2)");
  assert.equal(alerta.pagina, "14");
  assert.equal(alerta.mensagem, 'o Termo de Referencia (#2) cita "declar" na pág. 14, nenhuma exigência extraída');
  assert.match(alerta.trecho, /declaração de responsabilidade ambiental/);
});

test("alerta por página: declaração escondida na pág. 14 de TR que já tem exigência na pág. 3", () => {
  const textoFonte = fs.readFileSync(path.join(pasta, "pe-tr-pagina.txt"), "utf8").replace(/\r\n/g, "\n");
  const { exigencias } = juntarExigencias({ dossieIA: {}, textoFonte });
  const extraida = achar(exigencias, /equipe técnica para montagem/);
  assert.equal(extraida.documento, "Termo de Referencia (#2)");
  assert.equal(extraida.pagina, "3", "pré-condição: o TR já tem exigência extraída");
  assert.ok(!exigencias.some((e) => /procedência da madeira/.test(e.texto)), "pré-condição: a declaração escondida não foi extraída");
  const { alertas } = coberturaPorDocumento({ exigencias, textoPorDocumento: separarPorDocumento(textoFonte),
    documentos: { documentosLidos: ["Edital PE 44-2026 (#1)", "Termo de Referencia (#2)"], documentosNaoLidos: [] } });
  assert.equal(alertas.length, 1);
  assert.equal(alertas[0].documento, "Termo de Referencia (#2)");
  assert.equal(alertas[0].pagina, "14");
  assert.equal(alertas[0].forca, "forte");
  assert.equal(alertas[0].mensagem, 'o Termo de Referencia (#2) cita "declar" na pág. 14, nenhuma exigência extraída');
  assert.match(alertas[0].trecho, /declaração de procedência da madeira/);
});

test("mais de 8 páginas com gatilho forte viram um alerta agrupado; gatilho fraco fica por documento", () => {
  const paginas = Array.from({ length: 10 }, (_, i) => `[Página ${i + 1}]\nO licitante apresentará atestado da etapa ${i + 1}.`).join("\n");
  const muitos = coberturaPorDocumento({ textoPorDocumento: { "TR (#2)": paginas }, documentos: { documentosLidos: ["TR (#2)"], documentosNaoLidos: [] } });
  assert.equal(muitos.alertas.length, 1);
  assert.deepEqual(muitos.alertas[0].paginasComGatilho, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  assert.match(muitos.alertas[0].mensagem, /10 páginas com gatilho forte.*págs\. 1, 2, 3/);
  const fraco = "[Página 1]\nA proposta segue o cronograma.\n[Página 2]\nO atraso sujeita a contratada às sanções, sob pena de multa.";
  const comExigencia = [{ documento: "Minuta (#3)", pagina: "1", ocorrencias: [] }];
  const docs = { documentosLidos: ["Minuta (#3)"], documentosNaoLidos: [] };
  assert.deepEqual(coberturaPorDocumento({ textoPorDocumento: { "Minuta (#3)": fraco }, exigencias: comExigencia, documentos: docs }).alertas, []);
  const semExigencia = coberturaPorDocumento({ textoPorDocumento: { "Minuta (#3)": fraco }, documentos: docs }).alertas;
  assert.equal(semExigencia.length, 1);
  assert.equal(semExigencia[0].forca, "fraco");
  assert.equal(semExigencia[0].pagina, "2");
});

test("classificação cobre as categorias", () => {
  const casos = [
    ["Contrato social registrado na Junta Comercial", "juridica"], ["Certificado de regularidade do FGTS", "fiscal"],
    ["Atestado de capacidade técnica", "tecnica"], ["Balanço patrimonial com índices", "economica"],
    ["Declaração de que não emprega menor", "declaracao"], ["Proposta de preços com planilha", "proposta"],
    ["Amostra do produto em 3 dias", "amostra"], ["Vistoria ao local", "visita"], ["Garantia de proposta de 1%", "garantia"],
    ["Procuração do representante legal", "credenciamento"], ["A contratada fará a entrega no almoxarifado", "execucao"],
  ];
  for (const [texto, esperado] of casos) assert.equal(classificar({ texto }), esperado, texto);
  assert.equal(classificar({ texto: "Sim", categoriaFonte: "exigeAmostra" }), "amostra");
  assert.equal(classificar({ texto: "Outro documento", categoriaIA: "Técnica" }), "tecnica");
});

test("marcação de incomuns: pegadinhas sobem, padrão da 14.133 não", () => {
  const limpeza = caso("pe-limpeza").marcadas;
  const primeiraComum = limpeza.findIndex((e) => !e.incomum);
  assert.ok(limpeza.slice(primeiraComum).every((e) => !e.incomum), "incomuns devem vir no topo");
  const por = (re) => achar(limpeza, re);
  assert.match(por(/sede ou filial/).motivoIncomum, /fora da lista padrão/);
  assert.doesNotMatch(por(/sede ou filial/).motivoIncomum, /só aparece em/, "TR não é minuta");
  assert.match(por(/amostra/).motivoIncomum, /exige amostra.*só aparece em Minuta/);
  assert.match(por(/vistoria técnica/).motivoIncomum, /visita técnica obrigatória/);
  assert.match(por(/Entrega dos materiais/).motivoIncomum, /prazo de entrega curto \(2 dias\)/);
  for (const re of [/FGTS/, /balanço patrimonial/, /atestado de capacidade/, /contrato social/, /não emprega menor/]) assert.equal(por(re).incomum, false, String(re));

  const material = caso("pe-material").marcadas;
  const m = (re) => achar(material, re).motivoIncomum;
  assert.match(m(/Estado do Pará/), /certidão de UF diferente da sede \(PA; sede AM\)/);
  assert.match(m(/Liquidez Corrente/), /índice financeiro diferente de LG\/SG\/LC ≥ 1 \(1\.5\)/);
  assert.match(m(/Conselho Regional de Química/), /registro em conselho/);
  assert.match(m(/70%/), /atestado com percentual acima de 50% \(70%\)/);
  assert.match(m(/garantia de proposta/), /garantia de proposta/);
  assert.equal(marcarIncomuns([{ texto: "Certidão da Fazenda do Estado do Pará" }])[0].motivoIncomum.includes("UF da sede não informada"), true);
});

test("segunda passada só envia blocos com gatilho, com documento e página, e limita tamanho", () => {
  const { textoPorDocumento } = caso("cc-reforma");
  const { blocos, omitidos } = blocosParaSegundaPassada(textoPorDocumento, { tamanhoBloco: 300 });
  assert.ok(blocos.length >= 1);
  assert.ok(blocos.every((b) => b.texto.length <= 300 && b.documento && b.gatilhos.length));
  assert.ok(blocos.some((b) => b.documento === "Termo de Referencia (#2)" && b.pagina === "14"));
  assert.ok(!blocos.some((b) => b.pagina === "13"), "página sem gatilho não vai para a IA");
  assert.deepEqual(omitidos, []);
  const apertado = blocosParaSegundaPassada(textoPorDocumento, { tamanhoBloco: 300, limiteTotal: 10 });
  assert.equal(apertado.blocos.length, 0);
  assert.ok(apertado.omitidos.length >= 1, "bloco cortado pelo orçamento fica registrado");
});

test("segunda passada descarta trecho que não existe na fonte e registra", () => {
  const { textoFonte } = caso("cc-reforma");
  const { aceitas, descartadas } = validarSegundaPassada({ exigencias: [
    { texto: "Declaração ambiental", documento: "Termo de Referencia (#2)", pagina: "14", trechoLiteral: "a falta da declaração de   responsabilidade ambiental pelo descarte de entulho" },
    { texto: "Seguro-garantia", documento: "Termo de Referencia (#2)", pagina: "14", trechoLiteral: "apresentar seguro-garantia de 5% do valor do contrato" },
    { texto: "Trecho de outro documento", documento: "Edital CC 5-2026 (#1)", trechoLiteral: "a falta da declaração de responsabilidade ambiental" },
    { texto: "Sem trecho" },
  ] }, textoFonte);
  assert.deepEqual(aceitas.map((a) => a.texto), ["Declaração ambiental"]);
  assert.equal(aceitas[0].origem, "segunda_passada");
  assert.deepEqual(descartadas.map((d) => d.motivo), ["trecho literal não existe na fonte", "trecho existe na fonte, mas não no documento citado", "trecho literal ausente ou curto demais para conferir"]);
  assert.equal(validarSegundaPassada("lixo", textoFonte).descartadas.length, 1);
});

test("código da IA é estável: depende só do texto normalizado, não da ordem; repetido não duplica", () => {
  const { codigoEstavel } = require("../_exigencias");
  assert.equal(codigoEstavel("IA", "  Certidão   CNDT "), codigoEstavel("IA", "certidão cndt"));
  assert.match(codigoEstavel("IA", "x"), /^IA-[a-f0-9]{10}$/);
  const textoFonte = "--- Edital (#1) ---\n[Página 1]\n8.1. Certidão negativa de débitos trabalhistas (CNDT).\n";
  const ids = (lista) => juntarExigencias({ textoFonte, dossieIA: { declaracoesExigidas: lista } }).exigencias.filter((e) => e.id.startsWith("IA-")).map((e) => e.id);
  const [a] = ids(["Declaração de visita técnica facultativa"]);
  assert.ok(ids(["Amostra do produto em 3 dias", "Declaração de visita técnica facultativa"]).includes(a));
  assert.equal(ids(["Amostra do produto em 3 dias", "Amostra do produto em 3 dias"]).length, 1);
});

test("tipoDocumentoDaExigencia: casa cada certidão com o tipo fixo da Central de documentos", () => {
  const casos = [
    ["Certidão Conjunta Negativa de Débitos relativos aos Tributos Federais e à Dívida Ativa da União", "fiscal", "Certidão Federal"],
    ["Prova de regularidade perante a Fazenda Nacional (Receita Federal e PGFN)", "fiscal", "Certidão Federal"],
    ["Certificado de Regularidade do FGTS (CRF) emitido pela Caixa Econômica Federal", "fiscal", "FGTS"],
    ["Prova de regularidade relativa ao Fundo de Garantia por Tempo de Serviço", "fiscal", "FGTS"],
    ["Certidão Negativa de Débitos Trabalhistas (CNDT)", "fiscal", "CNDT"],
    ["Prova de inexistência de débitos inadimplidos perante a Justiça do Trabalho", "fiscal", "CNDT"],
    ["Prova de regularidade com a Fazenda Estadual do domicílio da licitante", "fiscal", "Certidão Estadual"],
    ["Certidão negativa de débitos estaduais", "fiscal", "Certidão Estadual"],
    ["Prova de regularidade com a Fazenda Municipal da sede", "fiscal", "Certidão Municipal"],
    ["Certidão Negativa de Tributos Municipais", "fiscal", "Certidão Municipal"],
    ["Balanço patrimonial e demonstrações contábeis do último exercício social", "economica", "Balanço patrimonial"],
    ["Ato constitutivo, estatuto ou contrato social em vigor", "juridica", "Contrato social"],
    ["Atestado de capacidade técnica emitido por pessoa jurídica de direito público ou privado", "tecnica", "Atestado de capacidade técnica"],
    ["Comprovação de aptidão por meio de atestados fornecidos por pessoas jurídicas", "tecnica", "Atestado de capacidade técnica"],
    ["Certidão negativa de falência e recuperação judicial expedida pelo distribuidor da sede", "economica", "Certidão de falência"],
    ["Certidão negativa de recuperação judicial", "economica", "Certidão de falência"],
    ["Certidão negativa de falência ou concordata expedida pelo distribuidor da Justiça Estadual", "juridica", "Certidão de falência"],
  ];
  for (const [texto, categoria, esperado] of casos) assert.equal(tipoDocumentoDaExigencia(texto, categoria), esperado, texto);
});

test("tipoDocumentoDaExigencia: na dúvida devolve null (falsos positivos)", () => {
  const casos = [
    // Declaração não é certidão, mesmo citando trabalho/menor/direitos trabalhistas.
    ["Declaração de que não emprega menor de dezoito anos em trabalho noturno, perigoso ou insalubre", "declaracao"],
    ["Declaração de que não emprega menor de dezoito anos em trabalho noturno", "fiscal"],
    ["Declaração de cumprimento dos direitos trabalhistas previstos na Constituição", "declaracao"],
    ["Declaração de regularidade fiscal federal", "fiscal"],
    // Falência sem pedir a certidão, ou como declaração, não cruza com documento.
    ["Declaração de que a empresa não está sob falência, recuperação judicial ou concordata", "economica"],
    ["Declaração de inexistência de pedido de falência", "juridica"],
    ["Prova de que não há pedido de falência contra a licitante", "economica"],
    ["Fica dispensada a certidão negativa de falência para ME/EPP", "economica"],
    // Mais de uma esfera numa só exigência: não dá para cruzar um único documento.
    ["Prova de regularidade para com a Fazenda Federal, Estadual e Municipal", "fiscal"],
    ["Prova de regularidade fiscal e trabalhista", "fiscal"],
    // "Federal/estadual" no nome do órgão ou da lei não indica a certidão.
    ["Nos termos da Lei Federal nº 14.133/2021, a proposta deverá ser assinada", "proposta"],
    ["Inscrição no cadastro de contribuintes estadual ou municipal", "fiscal"],
    // Regra de desempate ME/EPP que cita a Receita Federal não pede certidão (auditoria 27/12/2026).
    ["O enquadramento como ME/EPP será verificado no Portal da Receita Federal para o critério de desempate", "fiscal"],
    ["Atestado de visita técnica emitido pelo órgão", "tecnica"],
    ["Garantia de proposta de 1% do valor estimado", "garantia"],
    ["Fica dispensada a apresentação do balanço patrimonial para ME/EPP", "economica"],
    ["Registro no CREA da empresa e do responsável técnico", "tecnica"],
    ["", "fiscal"],
    [null, undefined],
  ];
  for (const [texto, categoria] of casos) assert.equal(tipoDocumentoDaExigencia(texto, categoria), null, String(texto));
});

test("B7: padrão da 14.133 e regra de sessão não são incomuns; pedido fora da lista continua", () => {
  const comuns = [
    "Certidão negativa de débitos relativos aos tributos federais e à dívida ativa da União (CND)",
    "Certificado de regularidade do FGTS", "Certidão negativa de débitos trabalhistas (CNDT)",
    "Contrato social ou ato constitutivo em vigor", "Balanço patrimonial e demonstrações contábeis do último exercício",
    "Atestado de capacidade técnica compatível com o objeto",
    "não emprega menor de 18 anos em trabalho noturno, perigoso ou insalubre",
    "O fornecedor enquadrado como microempresa ou empresa de pequeno porte deverá declarar, em campo próprio do sistema, que cumpre os requisitos",
    "No cadastramento da proposta inicial, o licitante declarará, em campo próprio do sistema, que:",
    "Iniciada a etapa competitiva, os licitantes deverão encaminhar lances exclusivamente por meio de sistema eletrônico",
    "Na presente licitação, a fase de habilitação sucederá as fases de apresentação de propostas e lances",
    "Os documentos exigidos para fins de habilitação poderão ser apresentados em original, por cópia ou por meio eletrônico.",
    "Caberá a apresentação de pedido de reconsideração da aplicação da sanção de declaração de inidoneidade",
  ];
  for (const texto of comuns) assert.equal(marcarIncomuns([{ texto }])[0].incomum, false, texto);
  for (const texto of ["A licitante deverá apresentar certificado ISO 9001 vigente", "Apresentar alvará sanitário expedido pela vigilância municipal"])
    assert.match(marcarIncomuns([{ texto }])[0].motivoIncomum, /fora da lista padrão/, texto);
});

test("ZIP lido: o cabeçalho do ZIP vem vazio e o texto está nos arquivos de dentro (Tabatinga 026/2026)", () => {
  const textoFonte = "--- 211311_editais.zip (#1) ---\n\n--- anexo.zip/edital.pdf, página 1 ---\nEdital do pregão.\n" +
    "--- anexo.zip/edital.pdf, página 2 ---\nHabilitação.\n--- anexo.zip/3 tr.pdf, página 1 ---\nTermo de referência.";
  const cobertura = coberturaPorDocumento({ textoPorDocumento: separarPorDocumento(textoFonte),
    documentos: { documentosLidos: ["211311_editais.zip (#1)"], documentosNaoLidos: [] } });
  const zip = cobertura.documentos.find((d) => d.documento === "211311_editais.zip (#1)");
  assert.equal(zip.estado, "lido");
  assert.match(zip.motivo, /2 arquivo\(s\) de dentro/);
  assert.equal(estadoDaEtapa(cobertura).naoLidos.length, 0);
  // Pendência do robô no ZIP continua bloqueando.
  const parcial = coberturaPorDocumento({ textoPorDocumento: separarPorDocumento(textoFonte),
    documentos: { documentosLidos: ["211311_editais.zip (#1)"], documentosNaoLidos: ["211311_editais.zip (#1): anexo.zip/planilha.xlsx não lido"] } });
  assert.equal(parcial.documentos.find((d) => d.documento === "211311_editais.zip (#1)").estado, "parcial");
});

// Auditoria Plena 27/12/2026 com editais reais (CIM Norte/ES 032/2026 e outros).
const fonteAuditoria = (corpo) => `--- Edital.pdf (#1) ---\n[Página 6]\n${corpo}`;
test("ME/EPP exclusiva por item e cota reservada viram exigência incomum e gatilho forte", () => {
  const texto = fonteAuditoria("1. DO OBJETO\n1.1. Aquisição de gêneros alimentícios.\n2. Para os itens 2, 5, 13 e 19 a participação é exclusiva a microempresas, empresas de pequeno porte e equiparadas.\n3. Para os itens 1, 3 e 4 a participação é ampla.");
  const marcadas = marcarIncomuns(juntarExigencias({ textoFonte: texto }).exigencias);
  const item = achar(marcadas, /itens 2, 5, 13 e 19/);
  assert.ok(item, "a exclusividade por item sumiu");
  assert.equal(item.categoria, "proposta");
  assert.match(item.motivoIncomum, /exclusiva de ME\/EPP ou cota reservada/);
  // Texto padrão "não for exclusiva" não é incomum.
  assert.equal(marcarIncomuns([{ texto: "Nos itens em que a participação não for exclusiva para microempresas, itens 1 e 2, a disputa é ampla." }])[0].incomum, false);
  const { alertas } = coberturaPorDocumento({ documentos: { documentosLidos: ["Edital.pdf (#1)"], documentosNaoLidos: [] }, exigencias: [],
    textoPorDocumento: separarPorDocumento(fonteAuditoria("Fica reservada cota de até 25% do quantitativo dos itens 4 e 7 para ME/EPP.")) });
  assert.match(alertas[0].gatilho, /cota/i);
});

test("negação, sanção e disputa não viram exigência; vistoria fora da habilitação vira", () => {
  const texto = fonteAuditoria([
    "8. DA AMOSTRA", "8.1. Não será exigida a apresentação de amostras, considerando a análise das especificações.",
    "9. DA DISPUTA E DOS LANCES", "9.1. Os licitantes deverão apresentar lances públicos e sucessivos, sendo exigido intervalo mínimo.",
    "15. DAS SANÇÕES ADMINISTRATIVAS", "15.1. Comete infração o licitante que deixar de apresentar amostra ou a documentação exigida.",
    "16. DAS CONDIÇÕES GERAIS", "16.1. O licitante deverá realizar vistoria técnica obrigatória no local até 2 dias antes da sessão.",
  ].join("\n"));
  const exigencias = juntarExigencias({ textoFonte: texto }).exigencias;
  assert.equal(achar(exigencias, /Não será exigida/), undefined, "negação virou exigência");
  assert.equal(achar(exigencias, /lances públicos/), undefined, "regra de disputa virou exigência");
  assert.equal(achar(exigencias, /deixar de apresentar amostra/), undefined, "sanção virou exigência");
  assert.equal(achar(exigencias, /vistoria técnica obrigatória/)?.categoria, "visita");
  assert.doesNotMatch(marcarIncomuns([{ texto: "Não será exigida a apresentação de amostras." }])[0].motivoIncomum || "", /exige amostra/);
});

// Revisão 27/12/2026: falso negativo de exigência real.
test("negação só apaga o termo logo depois dela: amostra afirmada na mesma frase fica", () => {
  const texto = fonteAuditoria("8. DAS CONDIÇÕES\n8.1. Não será exigida visita técnica, sendo obrigatória a apresentação de amostra do item 2.");
  const item = achar(juntarExigencias({ textoFonte: texto }).exigencias, /amostra do item 2/);
  assert.ok(item, "a amostra sumiu junto com a visita negada");
  assert.equal(item.categoria, "amostra");
  const motivo = marcarIncomuns([item])[0].motivoIncomum || "";
  assert.match(motivo, /exige amostra/);
  assert.doesNotMatch(motivo, /visita técnica obrigatória/);
});

test("seção de lances/julgamento não é descartada: amostra do primeiro colocado é extraída", () => {
  const texto = fonteAuditoria("7. DA FASE DE LANCES E DO JULGAMENTO\n7.1. Os lances serão públicos.\n7.5. O licitante classificado em primeiro lugar deverá apresentar amostra no prazo de 3 dias úteis.");
  assert.ok(achar(juntarExigencias({ textoFonte: texto }).exigencias, /primeiro lugar deverá apresentar amostra/));
});

test("ME/EPP: item no singular, licitação exclusiva, 'exclusivamente' não conta, amostra vence a categoria", () => {
  const motivo = (texto) => marcarIncomuns([{ texto }])[0].motivoIncomum || "";
  assert.match(motivo("Para o item 4 a participação é exclusiva para microempresas e empresas de pequeno porte."), /ME\/EPP/);
  assert.match(motivo("A presente licitação é exclusiva para ME/EPP, nos termos do art. 48 da LC 123."), /ME\/EPP/);
  assert.doesNotMatch(motivo("Os itens 1 e 2 serão entregues exclusivamente na sede da Secretaria."), /ME\/EPP/);
  const ambos = "Para os itens 3 e 5, exclusivos para ME/EPP, será exigida amostra.";
  assert.equal(classificar({ texto: ambos }), "amostra");
  assert.match(motivo(ambos), /exige amostra.*ME\/EPP|ME\/EPP.*exige amostra/);
  assert.equal(classificar({ texto: "Para os itens 3 e 5 a participação é exclusiva a ME/EPP." }), "proposta");
});

// Terceira revisão 27/12/2026: bordas da negação.
test("negação restrita a ME/EPP mantém a amostra para as demais, com motivo próprio", () => {
  for (const frase of ["8.1. A amostra não será exigida para ME.", "8.1. Não será exigida amostra das ME e EPP."]) {
    const texto = fonteAuditoria(`8. DAS CONDIÇÕES\n${frase}`);
    const item = achar(juntarExigencias({ textoFonte: texto }).exigencias, /amostra/i);
    assert.ok(item, `sumiu: ${frase}`);
    assert.match(marcarIncomuns([item])[0].motivoIncomum, /amostra \(dispensada para ME\/EPP\)/, frase);
  }
});

test("'não serão aceitas propostas sem amostra' é exigência; 'nem' continua a negação", () => {
  const exige = fonteAuditoria("8. DAS CONDIÇÕES GERAIS\n8.1. Não serão aceitas propostas sem amostra.");
  assert.ok(achar(juntarExigencias({ textoFonte: exige }).exigencias, /sem amostra/));
  const nada = fonteAuditoria("8. DAS CONDIÇÕES GERAIS\n8.1. Não será exigida amostra, nem será obrigatória a visita técnica.");
  assert.equal(juntarExigencias({ textoFonte: nada }).exigencias.length, 0);
});

test("negação restrita a item e 'devendo' mantêm a exigência (revisão 27/12)", () => {
  const ler = (frase) => juntarExigencias({ textoFonte: `--- Edital.pdf (#1) ---\n[Página 6]\n6. DO OBJETO\n${frase}` }).exigencias;
  assert.equal(ler("8.1. Não será exigida amostra do item 3.").length, 1);
  assert.equal(ler("8.1. Não será exigida amostra, nem será obrigatória a visita técnica, devendo a licitante apresentar atestado.").length, 1);
  assert.equal(ler("8.1. Não será exigida amostra.").length, 0);
});
