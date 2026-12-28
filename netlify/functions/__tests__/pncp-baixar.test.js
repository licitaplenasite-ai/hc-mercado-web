const test = require("node:test");
const assert = require("node:assert/strict");
const { handler } = require("../pncp-baixar.js");

// Supabase falso: token "valido" é cliente aprovado; qualquer outro é sessão inválida. O resto é o PNCP.
function comArquivo(bytes, fn) {
  const original = global.fetch;
  const chamadasPncp = [];
  global.fetch = async (url, opcoes = {}) => {
    const u = String(url);
    const auth = (opcoes.headers && opcoes.headers.Authorization) || "";
    if (u.includes("/auth/v1/user")) return auth === "Bearer valido" ? Response.json({ id: "u1", email: "a@b.c" }) : new Response("", { status: 401 });
    if (u.includes("/rest/v1/clientes")) return Response.json([{ status: "aprovado" }]);
    chamadasPncp.push(u);
    return new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
  };
  return fn(chamadasPncp).finally(() => { global.fetch = original; });
}
const comToken = { authorization: "Bearer valido", origin: "https://licitaplena.com.br" };
const evento = (extra, headers = comToken) => ({ httpMethod: "GET", headers, queryStringParameters: { cnpj: "89971758000180", ano: "2026", sequencial: "1381", documento: "10", nome: "Edital", ...extra } });
const queryDe = (link) => Object.fromEntries(new URL(link, "https://x").searchParams);

test.before(() => { process.env.SUPABASE_SERVICE_ROLE_KEY ??= "segredo-de-teste"; });

test("sem token: 401 e nada é buscado no PNCP", () => comArquivo(Buffer.from("%PDF-1.4 x"), async (pncp) => {
  const r = await handler(evento({}, {}));
  assert.equal(r.statusCode, 401);
  assert.equal(pncp.length, 0);
  const r2 = await handler(evento({}, { authorization: "Bearer falso" }));
  assert.equal(r2.statusCode, 401);
  assert.equal(pncp.length, 0);
}));

test("CORS só para a origem do site, nunca *", () => comArquivo(Buffer.from("x"), async () => {
  const r = await handler(evento({}, { origin: "https://evil.com" }));
  assert.equal(r.headers["Access-Control-Allow-Origin"], "https://licitaplena.com.br");
}));

test("com token válido: segue e baixa", () => comArquivo(Buffer.from("%PDF-1.4 x"), async (pncp) => {
  const r = await handler(evento({}));
  assert.equal(r.statusCode, 200);
  assert.match(r.headers["Content-Disposition"], /^attachment; filename="Edital\.pdf"$/);
  assert.equal(pncp.length, 1);
}));

test("assinar=1: devolve link de 5 min que abre sem token; vencido ou adulterado não abre", () => comArquivo(Buffer.from("%PDF-1.4 x"), async (pncp) => {
  const r = await handler(evento({ assinar: "1", ver: "1" }));
  assert.equal(r.statusCode, 200);
  assert.equal(pncp.length, 0);
  const { link } = JSON.parse(r.body);
  assert.match(link, /^\/api\/pncp-baixar\?.*&exp=\d+&sig=[0-9a-f]{64}&ver=1$/);
  const q = queryDe(link);
  assert.ok(Number(q.exp) - Date.now() / 1000 <= 300);
  const ok = await handler({ httpMethod: "GET", headers: {}, queryStringParameters: q });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.headers["Content-Type"], "application/pdf");
  for (const ruim of [{ ...q, documento: "11" }, { ...q, sig: q.sig.replace(/.$/, (c) => (c === "0" ? "1" : "0")) }, { ...q, exp: String(Math.floor(Date.now() / 1000) - 1) }, { ...q, exp: String(Math.floor(Date.now() / 1000) + 3600) }]) {
    const r2 = await handler({ httpMethod: "GET", headers: {}, queryStringParameters: ruim });
    assert.equal(r2.statusCode, 401, JSON.stringify(ruim));
  }
}));

test("ver=1 com PDF: abre na tela (inline), só emoldurado pelo próprio site", () => comArquivo(Buffer.from("%PDF-1.4 x"), async () => {
  const r = await handler(evento({ ver: "1" }));
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Content-Type"], "application/pdf");
  assert.match(r.headers["Content-Disposition"], /^inline; filename="Edital\.pdf"$/);
  assert.equal(r.headers["Content-Security-Policy"], "frame-ancestors 'self'");
  assert.equal(r.headers["X-Frame-Options"], "SAMEORIGIN");
}));

test("sem ver=1, ou arquivo que não é PDF: continua baixando", () => comArquivo(Buffer.from("PK\u0003\u0004zip"), async () => {
  const r = await handler(evento({ ver: "1" }));
  assert.match(r.headers["Content-Disposition"], /^attachment;/);
  const r2 = await handler(evento({}));
  assert.match(r2.headers["Content-Disposition"], /^attachment;/);
}));

test("falha na rede não devolve o detalhe técnico da exceção ao visitante (auditoria 23/11)", () => comArquivo(null, async () => {
  const anterior = global.fetch;
  global.fetch = async (url, o) => { if (/supabase/.test(String(url))) return anterior(url, o); throw new Error("connect ECONNREFUSED 10.0.0.1:443 segredo-interno"); };
  const r = await handler(evento({}));
  assert.equal(r.statusCode, 502);
  assert.doesNotMatch(r.body, /ECONNREFUSED|segredo|10\.0\.0\.1/);
}));
