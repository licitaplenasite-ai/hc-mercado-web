const test = require("node:test");
const assert = require("node:assert/strict");
const { comoLogado } = require("./fixtures/login-aprovado");
const handler = comoLogado(require("../pncp-itens").handler);

const evento = { queryStringParameters: { cnpj: "12345678000190", ano: "2026", sequencial: "7" } };

test("pncp-itens: lista com itens fica guardada (2ª abertura não vai ao PNCP); lista vazia não fica", async () => {
  require("../_cache_publico")._limparMemoria();
  const original = global.fetch;
  let chamadas = 0, vazio = true;
  global.fetch = async () => {
    chamadas += 1;
    return { ok: true, json: async () => (vazio ? [] : [{ numeroItem: 1, descricao: "Papel A4", quantidade: 10 }]) };
  };
  try {
    const a = await handler(evento);
    assert.deepEqual(JSON.parse(a.body).itens, []);
    vazio = false;
    const b = await handler(evento);
    assert.equal(JSON.parse(b.body).itens.length, 1, "vazio não foi guardado: tentou o PNCP de novo");
    assert.equal(b.headers["X-Dados-Origem"], "ao-vivo");
    const antes = chamadas;
    const c = await handler(evento);
    assert.equal(c.headers["X-Dados-Origem"], "cache");
    assert.equal(chamadas, antes);
  } finally {
    global.fetch = original;
  }
});

test("pncp-itens: PNCP fora no meio da paginação vira erro, não lista cortada guardada; 404 na 1ª página é compra sem itens", async () => {
  require("../_cache_publico")._limparMemoria();
  const original = global.fetch;
  const cheia = Array.from({ length: 100 }, (_, i) => ({ numeroItem: i + 1, descricao: `Item ${i + 1}` }));
  let modo = "falha-pag2";
  global.fetch = async (url) => {
    if (modo === "404") return { ok: false, status: 404 };
    if (modo === "503") return { ok: false, status: 503 };
    return /pagina=1&/.test(url) ? { ok: true, json: async () => cheia } : { ok: false, status: 503 };
  };
  const ev = (seq) => ({ queryStringParameters: { cnpj: "12345678000190", ano: "2026", sequencial: seq } });
  try {
    const a = JSON.parse((await handler(ev("8"))).body);
    assert.match(a.erro, /PNCP indisponível \(503\)/);
    assert.deepEqual(a.itens, []);
    modo = "503";
    assert.match(JSON.parse((await handler(ev("9"))).body).erro, /503/, "5xx na 1ª página não vira '0 itens'");
    modo = "404";
    const c = JSON.parse((await handler(ev("10"))).body);
    assert.equal(c.erro, null);
    assert.deepEqual(c.itens, []);
  } finally {
    global.fetch = original;
  }
});
