const test = require("node:test");
const assert = require("node:assert/strict");
const { buscarLinhas } = require("../netlify/functions/prospeccao.js");

const lote = (n, nivel) => Array.from({ length: n }, (_, i) => ({ id: `${nivel}${i}` }));

test("buscarLinhas: níveis juntos, na ordem nome -> especificação, cortados no limite", async () => {
  const pedidos = [];
  const consultar = async (nivel, limite) => { pedidos.push([nivel, limite]); return lote(nivel === "inicio" ? 3 : 2, nivel); };
  const r = await buscarLinhas(["inicio", "nome", "espec"], consultar, 4);
  assert.deepEqual(pedidos, [["inicio", 5], ["nome", 5], ["espec", 5]]);
  assert.deepEqual(r.linhas.map((l) => l.id), ["inicio0", "inicio1", "inicio2", "nome0"]);
  assert.equal(r.truncado, true);
  assert.equal(r.parcial, false);
});

test("buscarLinhas: nível de baixo que falha vira parcial com o que veio antes; o 1º que falha é erro", async () => {
  const falhaNo = (ruim) => async (nivel) => { if (nivel === ruim) throw new Error("HTTP 500"); return lote(1, nivel); };
  const r = await buscarLinhas(["inicio", "nome", "espec"], falhaNo("nome"), 200);
  assert.deepEqual(r.linhas.map((l) => l.id), ["inicio0"]); // espec depois da falha não entra (a ordem ficaria furada)
  assert.equal(r.parcial, true);
  assert.equal(r.truncado, true);
  await assert.rejects(buscarLinhas(["inicio", "nome", "espec"], falhaNo("inicio"), 200), /HTTP 500/);
  const semPalavras = await buscarLinhas([null], async () => lote(2, "x"), 200);
  assert.deepEqual([semPalavras.linhas.length, semPalavras.truncado, semPalavras.parcial], [2, false, false]);
});
