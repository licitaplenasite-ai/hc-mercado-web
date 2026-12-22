const test = require("node:test");
const assert = require("node:assert/strict");
const { contarFalha, deveReprovar, erroDeRede, buscar } = require("./tolerancia_fontes");

test("queda pontual de uma fonte só chega ao alerta na 3ª falha seguida", () => {
  assert.deepEqual(contarFalha(null), { seguidas: 1, alerta: false });
  assert.deepEqual(contarFalha({ falhasSeguidas: 1 }), { seguidas: 2, alerta: false });
  assert.deepEqual(contarFalha({ falhasSeguidas: 2 }), { seguidas: 3, alerta: true });
  // Rodada boa zera: a fonte que voltou não carrega falha antiga.
  assert.deepEqual(contarFalha({ falhasSeguidas: 0, ok: true }), { seguidas: 1, alerta: false });
});

test("rodada reprova com fonte em alerta ou com todas as fontes falhando, não com uma queda pontual", () => {
  assert.equal(deveReprovar({ alertas: 0, falhas: 1, total: 3 }), false);
  assert.equal(deveReprovar({ alertas: 1, falhas: 1, total: 3 }), true);
  assert.equal(deveReprovar({ alertas: 0, falhas: 3, total: 3 }), true);
  assert.equal(deveReprovar({ alertas: 0, falhas: 0, total: 0 }), false);
});

test("erro de rede diz a URL e a causa escondida em e.cause", () => {
  const e = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  assert.equal(erroDeRede(e, "https://x.gov.br/a").message, "fetch failed (ECONNRESET) em https://x.gov.br/a");
  const t = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  assert.equal(erroDeRede(t, "https://x.gov.br/b").message, "tempo esgotado em https://x.gov.br/b");
});

test("buscar: uma nova tentativa só para rede sem resposta", async () => {
  const falha = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  let n = 0;
  const r = await buscar("https://x.gov.br", { esperaMs: 1, fetchFn: async () => { n += 1; if (n === 1) throw falha(); return { status: 200 }; } });
  assert.deepEqual([r.status, n], [200, 2]);

  n = 0;
  await assert.rejects(buscar("https://x.gov.br/c", { esperaMs: 1, fetchFn: async () => { n += 1; throw falha(); } }), /ECONNRESET\) em https:\/\/x\.gov\.br\/c$/);
  assert.equal(n, 2, "desiste depois da segunda");

  // HTTP com erro volta como resposta (quem chama decide) e tempo esgotado não repete.
  n = 0;
  const r429 = await buscar("https://x.gov.br", { esperaMs: 1, fetchFn: async () => { n += 1; return { status: 429 }; } });
  assert.deepEqual([r429.status, n], [429, 1]);
  n = 0;
  await assert.rejects(buscar("https://x.gov.br/d", { esperaMs: 1, fetchFn: async () => { n += 1; throw Object.assign(new Error("t"), { name: "TimeoutError" }); } }), /tempo esgotado/);
  assert.equal(n, 1);
});
