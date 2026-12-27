// proposta-lote: só leitura, com o token do usuário; acha o processo por UASG + número/ano; nunca devolve item de outra organização.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { handler } = require("../proposta-lote");

const U = "11111111-1111-4111-8111-111111111111";
const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const EMP = "aaaaaaaa-0000-4000-8000-000000000002";
const P1 = "aaaaaaaa-0000-4000-8000-000000000004";
const P2 = "aaaaaaaa-0000-4000-8000-000000000005";
const I1 = "aaaaaaaa-0000-4000-8000-0000000000a1";
const I2 = "aaaaaaaa-0000-4000-8000-0000000000a2";
const COMPRA = "16013705000332026"; // UASG 160137, pregão 05, número 33, ano 2026

const item = (id, identificador, valor) => ({ id, organizacao_id: ORG, processo_id: P1, identificador, quantidade: "10", valor_unitario_proposta: valor, marca: "Acme", modelo: null, fabricante: "Fab", valor_unitario_minimo: "9.00", numero_ordem: identificador });

function instalar({ processos, itens = [item(I1, "1", "10.00"), item(I2, "2", null)], propostas = null }) {
  const chamadas = [];
  global.fetch = async (url, op = {}) => {
    const u = new URL(url), h = op.headers || {};
    chamadas.push({ caminho: u.pathname, busca: u.search, auth: h.Authorization, metodo: op.method || "GET" });
    if (u.pathname === "/auth/v1/user") return h.Authorization === "Bearer T" ? Response.json({ id: U }) : new Response("{}", { status: 401 });
    if (u.pathname === "/rest/v1/clientes") return Response.json([{ status: "aprovado" }]);
    if (u.pathname === "/rest/v1/operacao_processos") return Response.json(processos);
    if (u.pathname === "/rest/v1/operacao_propostas") return typeof propostas === "number" ? new Response("{}", { status: propostas }) : propostas ? Response.json(propostas) : new Response("{}", { status: 404 });
    if (u.pathname === "/rest/v1/operacao_itens_resultado") {
      const pid = u.searchParams.get("processo_id").slice(3); // a RLS devolve só linhas do processo pedido
      const linhas = itens.map((i) => ({ ...i, processo_id: pid }));
      return new Response(JSON.stringify(linhas), { headers: { "content-type": "application/json", "content-range": `0-${itens.length - 1}/${itens.length}`, "preference-applied": "count=exact" } });
    }
    return new Response("{}", { status: 404 });
  };
  return chamadas;
}
const ev = (q = { compra: COMPRA }, headers = { authorization: "Bearer T" }, httpMethod = "GET") => ({ httpMethod, headers, queryStringParameters: q });
async function comFetch(fn) { const a = global.fetch; try { return await fn(); } finally { global.fetch = a; } }
const proc = (id, numero) => ({ id, empresa_id: EMP, organizacao_id: ORG, numero, objeto: "Hortifruti" });

test("sem token, método errado ou compra inválida: recusa sem ler o banco de processos", () => comFetch(async () => {
  const c = instalar({ processos: [] });
  assert.equal((await handler(ev({ compra: COMPRA }, {}))).statusCode, 401);
  assert.equal((await handler(ev({ compra: COMPRA }, undefined, "POST"))).statusCode, 405);
  assert.equal((await handler(ev({ compra: "123" }))).statusCode, 400);
  assert.ok(!c.some((x) => x.caminho === "/rest/v1/operacao_processos"));
}));

test("processo único: devolve só os itens com valor, com o token do usuário e cabeçalho no-store", () => comFetch(async () => {
  const c = instalar({ processos: [proc(P1, "33/2026"), proc(P2, "34/2026")] });
  const r = await handler(ev());
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Cache-Control"], "no-store");
  const corpo = JSON.parse(r.body);
  assert.equal(corpo.processo.processoId, P1);
  assert.deepEqual(corpo.itens, [{ item: "1", quantidade: "10", valorUnitario: "10.00", marca: "Acme", modelo: null, fabricante: "Fab", valorMinimo: "9.00" }]);
  assert.ok(c.filter((x) => x.metodo !== "GET").length === 0);
  assert.match(c.find((x) => x.caminho === "/rest/v1/operacao_processos").busca, /uasg=eq\.160137/);
  for (const x of c.filter((y) => y.caminho.startsWith("/rest/"))) assert.equal(x.auth, "Bearer T");
}));

test("número com zeros à esquerda casa; ano ou número diferentes não; nenhum processo: processo null", () => comFetch(async () => {
  instalar({ processos: [proc(P1, "000033/2026")] });
  assert.equal(JSON.parse((await handler(ev())).body).processo.processoId, P1);
  instalar({ processos: [proc(P1, "33/2025"), proc(P2, "pregão 33")] });
  assert.deepEqual(JSON.parse((await handler(ev())).body), { ok: true, compra: COMPRA, processo: null });
}));

test("dois processos da mesma compra: pede escolha; com ?processo devolve o escolhido; processo alheio vira null", () => comFetch(async () => {
  instalar({ processos: [proc(P1, "33/2026"), proc(P2, "33/2026")] });
  assert.equal(JSON.parse((await handler(ev())).body).escolher.length, 2);
  assert.equal(JSON.parse((await handler(ev({ compra: COMPRA, processo: P2 }))).body).processo.processoId, P2);
  assert.equal(JSON.parse((await handler(ev({ compra: COMPRA, processo: "bbbbbbbb-0000-4000-8000-000000000004" }))).body).processo, null);
}));

test("anticonluio: conta quantas empresas (CNPJ) da conta têm processo nesta compra", () => comFetch(async () => {
  const EMP2 = "aaaaaaaa-0000-4000-8000-000000000003";
  instalar({ processos: [proc(P1, "33/2026"), { ...proc(P2, "33/2026"), empresa_id: EMP2 }] });
  assert.equal(JSON.parse((await handler(ev())).body).empresasNaCompra, 2);
  assert.equal(JSON.parse((await handler(ev({ compra: COMPRA, processo: P1 }))).body).empresasNaCompra, 2);
  instalar({ processos: [proc(P1, "33/2026"), proc(P2, "33/2026")] });
  assert.equal(JSON.parse((await handler(ev())).body).empresasNaCompra, 1);
  instalar({ processos: [proc(P1, "33/2026")] });
  assert.equal(JSON.parse((await handler(ev())).body).empresasNaCompra, 1);
}));

test("itens do processo sem valor: a proposta antiga (Minhas propostas) vale, com 4 casas e só item sem problema", () => comFetch(async () => {
  const itensProposta = [
    { item: "1", quantidade: "10", estimado: "2.5", valorUnitario: "2.4567", marca: "BIC", modelo: "Cristal", fabricante: null, piso: "2" },
    { item: "2", quantidade: "5", estimado: "2.5", valorUnitario: "3" }, // acima do estimado: fica de fora
    { item: "3", quantidade: "1", valorUnitario: null },
  ];
  const c = instalar({ processos: [proc(P1, "33/2026")], itens: [item(I1, "1", null)], propostas: [{ processo_id: P1, organizacao_id: ORG, status: "rascunho", itens: itensProposta }] });
  const corpo = JSON.parse((await handler(ev())).body);
  assert.equal(corpo.origem, "minhas-propostas");
  assert.equal(corpo.pendentes, 1);
  assert.deepEqual(corpo.itens, [{ item: "1", quantidade: "10", valorUnitario: "2.4567", marca: "BIC", modelo: "Cristal", fabricante: null, valorMinimo: "2" }]);
  assert.match(c.find((x) => x.caminho === "/rest/v1/operacao_propostas").busca, new RegExp(`processo_id=eq\\.${P1}&organizacao_id=eq\\.${ORG}`));
}));

test("itens do processo com valor ganham da proposta antiga, sem ler operacao_propostas (tela única, 27/12)", () => comFetch(async () => {
  const c = instalar({ processos: [proc(P1, "33/2026")], propostas: [{ processo_id: P1, organizacao_id: ORG, status: "pronta", itens: [{ item: "1", valorUnitario: "1" }] }] });
  const corpo = JSON.parse((await handler(ev())).body);
  assert.equal(corpo.origem, undefined);
  assert.equal(corpo.itens[0].valorUnitario, "10.00");
  assert.ok(!c.some((x) => x.caminho === "/rest/v1/operacao_propostas"));
}));

test("piso: valorMinimo vem do valor mínimo do item do processo; sem mínimo vai null; proposta antiga não entra", () => comFetch(async () => {
  const c = instalar({ processos: [proc(P1, "33/2026")], itens: [item(I1, "1", "10.00"), { ...item(I2, "2", "8.00"), valor_unitario_minimo: null }],
    propostas: [{ processo_id: P1, organizacao_id: ORG, status: "pronta", itens: [{ item: "1", valorUnitario: "9", piso: "1" }] }] });
  const corpo = JSON.parse((await handler(ev())).body);
  assert.deepEqual(corpo.itens.map((i) => [i.item, i.valorMinimo]), [["1", "9.00"], ["2", null]]);
  assert.ok(!c.some((x) => x.caminho === "/rest/v1/operacao_propostas"));
}));

test("Minhas propostas: linha de outro processo é ignorada; erro do banco (não 404) não manda lote vazio", () => comFetch(async () => {
  const semValor = [item(I1, "1", null)];
  instalar({ processos: [proc(P1, "33/2026")], itens: semValor, propostas: [{ processo_id: P2, organizacao_id: ORG, status: "pronta", itens: [{ item: "9", valorUnitario: "1" }] }] });
  assert.deepEqual(JSON.parse((await handler(ev())).body).itens, []);
  instalar({ processos: [proc(P1, "33/2026")], itens: semValor, propostas: 500 });
  assert.equal((await handler(ev())).statusCode, 503);
}));

test("Minhas propostas sem nenhum item pronto: cai nos itens do processo, como antes", () => comFetch(async () => {
  const c = instalar({ processos: [proc(P1, "33/2026")], propostas: [{ processo_id: P1, organizacao_id: ORG, status: "rascunho", itens: [{ item: "1", valorUnitario: null }, { item: "2", estimado: "1", valorUnitario: "5" }] }] });
  const corpo = JSON.parse((await handler(ev())).body);
  assert.equal(corpo.origem, undefined);
  assert.deepEqual(corpo.itens.map((i) => i.item), ["1"]);
  assert.ok(c.some((x) => x.caminho === "/rest/v1/operacao_itens_resultado"));
}));
