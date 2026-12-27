const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// Mesmo padrão dos outros testes do painel: extrai o trecho real do painel.html e roda
// isolado, sem navegador. Cobre as regras novas de prazo, filtro rápido e endereço (#seção).
const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
const inicioPrazo = html.indexOf("  function classePrazoKanban(");
const fimPrazo = html.indexOf('  document.querySelectorAll(".seletor-empresa-acompanhamento")', inicioPrazo);
assert.ok(inicioPrazo > 0 && fimPrazo > inicioPrazo, "bloco de prazos deve existir no painel");
const codigoPrazo = html.slice(inicioPrazo, fimPrazo);
const codigoHash = html.match(/ {2}function secaoDoHash\(hash, alvos\) \{[\s\S]*?\n {2}\}/)[0];
const codigoFiltro = html.match(/ {2}function aplicarFiltroRapidoBoletim\(container, modo\) \{[\s\S]*?\n {2}\}/)[0];

function carregar(extra = {}) {
  const contexto = vm.createContext({ idOportunidade: (r) => r.numeroControlePNCP, ...extra });
  vm.runInContext(codigoPrazo + codigoHash + codigoFiltro, contexto);
  return contexto;
}

// 18/11/2026 às 23:30 em Brasília.
const AGORA = Date.parse("2026-11-18T23:30:00-03:00");

test("vence em X dias conta dias civis de Brasília, não blocos de 24 horas", () => {
  const { diasParaPrazo, textoPrazo } = carregar();
  assert.equal(diasParaPrazo("2026-11-19T08:00:00", AGORA), 1, "amanhã cedo é 1 dia, mesmo faltando menos de 24h");
  assert.equal(textoPrazo("2026-11-19T08:00:00", AGORA), "Vence em 1 dia");
  assert.equal(textoPrazo("2026-11-18T23:59:00", AGORA), "Vence hoje");
  assert.equal(textoPrazo("2026-11-25T10:00:00", AGORA), "Vence em 7 dias");
  assert.equal(textoPrazo("2026-11-18T10:00:00", AGORA), "Encerrado");
  // Horário com fuso explícito: 02h45 UTC do dia 19 ainda é dia 18 (23h45) em Brasília.
  assert.equal(textoPrazo("2026-11-19T02:45:00Z", AGORA), "Vence hoje");
  // Só a data vale até o fim daquele dia.
  assert.equal(textoPrazo("2026-11-18", AGORA), "Vence hoje");
  assert.equal(textoPrazo("2026-11-17", AGORA), "Encerrado");
});

test("prazo ausente ou inválido não vira número", () => {
  const { diasParaPrazo, textoPrazo, classePrazoKanban } = carregar();
  for (const valor of [null, undefined, "", "sem data"]) {
    assert.equal(diasParaPrazo(valor, AGORA), null);
    assert.equal(textoPrazo(valor, AGORA), null);
    assert.equal(classePrazoKanban(valor, AGORA), null);
  }
});

test("o resultado não depende do fuso do computador", () => {
  const anterior = process.env.TZ;
  process.env.TZ = "America/Manaus";
  try {
    const { textoPrazo } = carregar();
    assert.equal(textoPrazo("2026-11-19T08:00:00", AGORA), "Vence em 1 dia");
    assert.equal(textoPrazo("2026-11-18T23:59:00", AGORA), "Vence hoje");
  } finally {
    if (anterior === undefined) delete process.env.TZ;
    else process.env.TZ = anterior;
  }
});

test("classe de prazo e filtro de 3 dias usam a mesma contagem", () => {
  const { classePrazoKanban, venceEmAteDias } = carregar();
  assert.equal(classePrazoKanban("2026-11-21T10:00:00", AGORA), "perto");
  assert.equal(classePrazoKanban("2026-11-22T10:00:00", AGORA), "ok");
  assert.equal(classePrazoKanban("2026-11-18T10:00:00", AGORA), "vencido");
  assert.equal(venceEmAteDias("2026-11-21T10:00:00", 3, AGORA), true);
  assert.equal(venceEmAteDias("2026-11-18T23:59:00", 3, AGORA), true);
  assert.equal(venceEmAteDias("2026-11-22T10:00:00", 3, AGORA), false);
  assert.equal(venceEmAteDias("2026-11-18T10:00:00", 3, AGORA), false, "encerrado não entra em vence em 3 dias");
  assert.equal(venceEmAteDias(null, 3, AGORA), false);
});

test("boletim ordena por prazo: mais urgente primeiro, sem prazo depois, encerrados no fim", () => {
  const { ordenarPorPrazo } = carregar();
  const lista = [
    { id: "encerrado-antigo", encerramento: "2026-11-01T10:00:00" },
    { id: "sem-prazo-1", encerramento: null },
    { id: "cinco-dias", encerramento: "2026-11-23T10:00:00" },
    { id: "encerrado-recente", encerramento: "2026-11-18T09:00:00" },
    { id: "amanha", encerramento: "2026-11-19T09:00:00" },
    { id: "sem-prazo-2" },
  ];
  assert.deepEqual([...ordenarPorPrazo(lista, AGORA).map((r) => r.id)],
    ["amanha", "cinco-dias", "sem-prazo-1", "sem-prazo-2", "encerrado-recente", "encerrado-antigo"]);
  assert.equal(lista[0].id, "encerrado-antigo", "não altera a lista original");
  assert.equal(ordenarPorPrazo([], AGORA).length, 0);
});

test("o que vence esta semana junta Boletim e Funil sem repetir edital", () => {
  const { prazosDaSemana } = carregar();
  const boletim = [
    { numeroControlePNCP: "A", objeto: "Limpeza", encerramento: "2026-11-20T10:00:00" },
    { numeroControlePNCP: "B", objeto: "Papel", encerramento: "2026-12-10T10:00:00" },
    { numeroControlePNCP: "C", objeto: "Encerrado", encerramento: "2026-11-10T10:00:00" },
  ];
  const funil = {
    A: { objeto: "Limpeza", encerramento: "2026-11-20T10:00:00" },
    D: { objeto: "Veículos", encerramento: "2026-11-19T10:00:00" },
    E: { objeto: "Sem status", encerramento: "2026-11-19T10:00:00" },
  };
  const itens = prazosDaSemana(boletim, funil, { A: "interesse", D: "participando" }, AGORA);
  assert.deepEqual(JSON.parse(JSON.stringify(itens.map((i) => [i.id, i.origem]))), [["D", "funil"], ["A", "funil"]]);
  assert.equal(prazosDaSemana(null, null, null, AGORA).length, 0);
});

test("filtro rápido 'Vencem em 3 dias' esconde o que vence depois ou já encerrou", () => {
  const agora = Date.now();
  const iso = (dias) => new Date(agora + dias * 24 * 60 * 60 * 1000).toISOString();
  const cards = [
    { dataset: { id: "1", encerramento: iso(1) } },
    { dataset: { id: "2", encerramento: iso(10) } },
    { dataset: { id: "3", encerramento: iso(-1) } },
    { dataset: { id: "4", encerramento: "" } },
  ].map((c) => { c.oculto = false; c.classList = { toggle: (_classe, valor) => { c.oculto = valor; } }; return c; });
  const { aplicarFiltroRapidoBoletim } = carregar({ lerConjunto: () => new Set() });
  const container = { querySelectorAll: () => cards };
  aplicarFiltroRapidoBoletim(container, "vence-3");
  assert.deepEqual(cards.map((c) => c.oculto), [false, true, true, true]);
  aplicarFiltroRapidoBoletim(container, "todos");
  assert.deepEqual(cards.map((c) => c.oculto), [false, false, false, false]);
});

test("endereço #seção só abre seções que existem no menu", () => {
  const { secaoDoHash } = carregar();
  const alvos = ["dashboard", "boletim", "precos"];
  assert.equal(secaoDoHash("#precos", alvos), "precos");
  assert.equal(secaoDoHash("precos", alvos), "precos");
  assert.equal(secaoDoHash("#Precos", alvos), null);
  assert.equal(secaoDoHash("#nao-existe", alvos), null);
  assert.equal(secaoDoHash("", alvos), null);
  assert.equal(secaoDoHash(null, alvos), null);
  assert.equal(secaoDoHash("#%E0%A4%A", alvos), null, "hash malformado não quebra a página");
  assert.equal(secaoDoHash("#__proto__", alvos), null);
});

// Cartão acompanhado (Boletim, Encontrar Licitações e Funil) → processo no sistema.
const codigoLink = html.match(/ {2}function linkSistemaProcesso\(empresaId, processoId\) \{[\s\S]*?\n {2}\}/)[0];
const codigoLinkCard = html.match(/ {2}function atualizarLinkSistemaCard\(card, statusMapa, kanbanMapa\) \{[\s\S]*?\n {2}\}/)[0];

test("link 'Abrir no sistema' só sai com empresa e processo uuid", () => {
  const contexto = vm.createContext({});
  vm.runInContext(codigoLink, contexto);
  const E = "aaaaaaaa-0000-4000-8000-000000000001", P = "bbbbbbbb-0000-4000-8000-000000000002";
  assert.equal(contexto.linkSistemaProcesso(E, P), `/sistema?empresa=${E}&processo=${P}`);
  for (const [e, p] of [[E, null], [null, P], [E, "x&processo=y"], ["../painel", P], [E, 123], [E, ` ${P}`]]) {
    assert.equal(contexto.linkSistemaProcesso(e, p), null);
  }
});

test("cartão ganha o link só quando acompanhado pela empresa ativa com processo salvo; sem status o link sai", () => {
  const E = "aaaaaaaa-0000-4000-8000-000000000001", P = "bbbbbbbb-0000-4000-8000-000000000002";
  const criados = [];
  const contexto = vm.createContext({
    empresaOperacionalId: E, empresaAcompanhamentoPronta: true,
    document: { createElement: () => { const a = { removido: false, remove() { this.removido = true; } }; criados.push(a); return a; } },
  });
  vm.runInContext(codigoLink + codigoLinkCard, contexto);
  let link = null;
  const acoes = { append: (a) => { link = a; } };
  const card = { dataset: { id: "ed1" }, querySelector: (s) => (s === ".link-sistema" ? (link && !link.removido ? link : null) : acoes) };
  contexto.atualizarLinkSistemaCard(card, { ed1: "interesse" }, { ed1: { processoId: P } });
  assert.equal(link.href, `/sistema?empresa=${E}&processo=${P}`);
  assert.equal(link.textContent, "Abrir no sistema");
  contexto.atualizarLinkSistemaCard(card, {}, { ed1: { processoId: P } });
  assert.equal(link.removido, true, "tirou do acompanhamento, o link some");
  contexto.atualizarLinkSistemaCard(card, { ed1: "interesse" }, {});
  assert.equal(criados.length, 1, "sem processo salvo não cria link");
  contexto.empresaAcompanhamentoPronta = false;
  contexto.atualizarLinkSistemaCard(card, { ed1: "interesse" }, { ed1: { processoId: P } });
  assert.equal(criados.length, 1, "empresa ainda carregando não mostra link");
});

// Baixar planilha: mesmas colunas do cartão, sem fórmula executável e com CSV que o Excel pt-BR abre.
const trecho = (nome) => html.match(new RegExp(String.raw` {2}function ${nome}\(.*\) \{[\s\S]*?\n {2}\}`))[0];
const codigoPlanilha = ["numeroComAno", "formatarPrazoPropostas", "identificacaoCompra", "celulaPlanilhaSegura", "linhasPlanilhaOportunidades", "csvDeLinhasPlanilha"].map(trecho).join("\n");

test("planilha traz cabeçalho e os campos do cartão, com prazo em texto e valor como número", () => {
  const contexto = carregar();
  vm.runInContext(codigoPlanilha, contexto);
  const linhas = contexto.linhasPlanilhaOportunidades([
    { encerramento: "2026-11-25T10:00:00", objeto: "Limpeza", orgao: "Prefeitura", municipio: "Manaus", uf: "AM", modalidadeNome: "Pregão Eletrônico", numeroCompra: "19", anoCompra: 2026, valorTotalEstimado: 1234.5, link: "https://pncp.gov.br/x" },
    { objeto: "Sem prazo", uf: "PA", valorTotalEstimado: null },
  ], AGORA);
  assert.deepEqual(Array.from(linhas[0]), ["Prazo", "Data do prazo", "Objeto", "Órgão", "Município/UF", "Modalidade e número", "Valor estimado (R$)", "Link do edital"]);
  assert.deepEqual(Array.from(linhas[1]), ["Vence em 7 dias", "25/11/2026 10:00 (horário de Brasília)", "Limpeza", "Prefeitura", "Manaus / AM", "Pregão Eletrônico 19/2026", 1234.5, "https://pncp.gov.br/x"]);
  assert.deepEqual(Array.from(linhas[2]), ["Prazo não informado", "Não informado", "Sem prazo", "", "PA", "", "Não informado", ""]);
});

test("célula que começa com = + - @ tab ou retorno recebe apóstrofo (injeção de fórmula)", () => {
  const contexto = carregar();
  vm.runInContext(codigoPlanilha, contexto);
  for (const perigoso of ["=HYPERLINK(\"x\")", "+1", "-2+3", "@SOMA(A1)", "\tcmd", "\r=1"]) {
    assert.equal(contexto.celulaPlanilhaSegura(perigoso), "'" + perigoso);
  }
  assert.equal(contexto.celulaPlanilhaSegura("Aquisição = 2 lotes"), "Aquisição = 2 lotes", "sinal no meio não é fórmula");
  assert.equal(contexto.celulaPlanilhaSegura(null), "");
  const [, linha] = contexto.linhasPlanilhaOportunidades([{ objeto: "=1+1", orgao: "@org" }], AGORA);
  assert.equal(linha[2], "'=1+1");
  assert.equal(linha[3], "'@org");
});

test("CSV de reserva: BOM, separador ponto e vírgula e escape de ; aspas e quebra de linha", () => {
  const contexto = carregar();
  vm.runInContext(codigoPlanilha, contexto);
  const csv = contexto.csvDeLinhasPlanilha([["Objeto", "Valor"], ["a;b", 10.5], ["diz \"sim\"", 3], ["linha 1\nlinha 2", "x"]]);
  assert.ok(csv.startsWith("﻿"), "BOM faz o Excel ler UTF-8");
  assert.equal(csv.slice(1), 'Objeto;Valor\r\n"a;b";10,5\r\n"diz ""sim""";3\r\n"linha 1\nlinha 2";x');
});

// Auditoria 14/12: SENAC/SESC e fontes extras só têm a data da sessão (dataSessao). O cartão dizia "Vence em 2 dias" e a
// planilha "Prazo não informado"; na ordem por prazo o edital ia para o grupo "sem prazo".
test("planilha e ordem por prazo usam o prazo efetivo (sessão) igual ao cartão", () => {
  const contexto = carregar();
  vm.runInContext(codigoPlanilha, contexto);
  const [, linha] = contexto.linhasPlanilhaOportunidades([{ objeto: "SENAC", dataSessao: "2026-11-20T09:00:00", encerramento: null }], AGORA);
  assert.equal(linha[0], "Vence em 2 dias");
  assert.equal(linha[1], "20/11/2026 09:00 (horário de Brasília)");
  const ordem = contexto.ordenarPorPrazo([{ id: "sem" }, { id: "longe", encerramento: "2026-11-30T10:00:00" }, { id: "sessao", dataSessao: "2026-11-20T09:00:00" }], AGORA);
  assert.deepEqual([...ordem.map((r) => r.id)], ["sessao", "longe", "sem"]);
});

test("'Para qual empresa' no cartão: escolha com várias empresas, nome com uma, cadastro só com CNPJ livre no plano", () => {
  const codigo = html.match(/ {2}function htmlEmpresaCartao\(\) \{[\s\S]*?\n {2}\}/)[0];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const rodar = (vars) => {
    const ctx = vm.createContext({ escapeHtml: esc, ...vars });
    vm.runInContext(codigo + "; this.r = htmlEmpresaCartao();", ctx);
    return ctx.r;
  };
  const hcm = { id: "a", razao_social: "HCM LTDA" }, cliente = { id: "b", razao_social: "Cliente <Novo>" };
  const varias = rodar({ empresasAcompanhamento: [hcm, cliente], empresaOperacionalId: "b", empresaAcompanhamentoPronta: true, planoDaConta: { max_cnpjs: 3 }, acessoEmpresaRestrita: false });
  assert.match(varias, /Para qual empresa<select class="seletor-empresa-acompanhamento seletor-empresa-cartao">/);
  assert.match(varias, /<option value="b" selected>Cliente &lt;Novo&gt;<\/option>/, "empresa ativa vem marcada e o nome é escapado");
  assert.match(varias, /href="operacao.html\?nova=empresa">\+ Cadastrar empresa/);
  const uma = rodar({ empresasAcompanhamento: [hcm], empresaOperacionalId: "a", empresaAcompanhamentoPronta: true, planoDaConta: { max_cnpjs: 1 }, acessoEmpresaRestrita: false });
  assert.doesNotMatch(uma, /<select/);
  assert.match(uma, /Empresa: <b>HCM LTDA<\/b>/);
  assert.doesNotMatch(uma, /Cadastrar empresa/, "plano de 1 CNPJ já usado: sem convite para cadastrar outro");
  const cheia = rodar({ empresasAcompanhamento: [hcm, cliente], empresaOperacionalId: "a", empresaAcompanhamentoPronta: false, planoDaConta: { max_cnpjs: 2 }, acessoEmpresaRestrita: false });
  assert.match(cheia, /seletor-empresa-cartao" disabled>/, "troca em andamento: seletor desligado");
  assert.doesNotMatch(cheia, /Cadastrar empresa/);
  const restrito = rodar({ empresasAcompanhamento: [hcm], empresaOperacionalId: "a", empresaAcompanhamentoPronta: true, planoDaConta: { max_cnpjs: 3 }, acessoEmpresaRestrita: true });
  assert.doesNotMatch(restrito, /Cadastrar empresa/, "usuário restrito a uma empresa não cadastra CNPJ");
  const semPlano = rodar({ empresasAcompanhamento: [], empresaOperacionalId: null, empresaAcompanhamentoPronta: false, planoDaConta: {}, acessoEmpresaRestrita: false });
  assert.equal(semPlano, '<a class="link-cadastrar-empresa" href="operacao.html?nova=empresa">+ Cadastrar empresa</a>');
});
