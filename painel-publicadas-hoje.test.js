// 29/12 (revisão): "publicadas hoje" é contado pelo card de mercado do painel e pela faixa do Dashboard
// (busca-extra-ui.js). Quem chega em até 1 min reaproveita a mesma consulta; depois disso, ou se der erro, consulta de novo.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const linha = (arquivo) => {
  const m = /const contarPublicadasHoje = .*\n/.exec(fs.readFileSync(require.resolve("./" + arquivo), "utf8"));
  assert.ok(m, arquivo + ": contarPublicadasHoje sumiu");
  return m[0];
};

test("painel e faixa do Dashboard usam a mesma regra", () => {
  assert.equal(linha("painel.html").trim(), linha("busca-extra-ui.js").trim());
});

function montar() {
  const relogio = { agora: 1000000 }, consultas = [];
  const respostas = [];
  const ctx = { window: {}, Date: { now: () => relogio.agora }, Promise };
  const cliente = { from: () => ({ select: () => ({ eq: (c, dia) => { consultas.push(dia); return respostas.shift() || Promise.resolve({ count: 7, error: null }); } }) }) };
  vm.runInNewContext(linha("painel.html") + "\nthis.contar = contarPublicadasHoje;", ctx);
  return { contar: (dia) => ctx.contar(cliente, dia), relogio, consultas, respostas };
}

test("até 1 min reaproveita; depois consulta de novo", async () => {
  const { contar, relogio, consultas } = montar();
  await contar("2026-12-29");
  relogio.agora += 30000;
  await contar("2026-12-29");
  assert.equal(consultas.length, 1);
  relogio.agora += 31000;
  assert.equal((await contar("2026-12-29")).count, 7);
  assert.equal(consultas.length, 2, "card de mercado reconfere a cada 30 min e recebe número novo");
});

test("outro dia não reaproveita", async () => {
  const { contar, consultas } = montar();
  await contar("2026-12-29");
  await contar("2026-12-30");
  assert.equal(consultas.length, 2);
});

test("erro não fica guardado", async () => {
  const { contar, consultas, respostas } = montar();
  respostas.push(Promise.resolve({ count: null, error: { message: "falhou" } }));
  assert.ok((await contar("2026-12-29")).error);
  assert.equal((await contar("2026-12-29")).count, 7);
  assert.equal(consultas.length, 2);
  respostas.push(Promise.reject(new Error("rede")));
  await assert.rejects(contar("2026-12-30"));
  await contar("2026-12-30");
  assert.equal(consultas.length, 4);
});
