const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./seletor-ufs.js");

test("normalizarUfs: lista ou texto, só siglas válidas, sem repetir", () => {
  assert.deepEqual(S.normalizarUfs("am, PA,am"), ["AM", "PA"]);
  assert.deepEqual(S.normalizarUfs(["rr", "XX", null, "Todos", "AM"]), ["RR", "AM"]);
  for (const vazio of [undefined, null, "", []]) assert.deepEqual(S.normalizarUfs(vazio), []);
  assert.deepEqual(S.normalizarUfs("AM"), ["AM"], "formato antigo, de uma UF só");
});

test("ufsDoFiltro: nenhum ou os 27 marcados = sem filtro", () => {
  assert.equal(S.ESTADOS.length, 27);
  assert.deepEqual(S.ufsDoFiltro(S.ESTADOS.map(([sigla]) => sigla)), []);
  assert.deepEqual(S.ufsDoFiltro("AM,PA"), ["AM", "PA"]);
  assert.deepEqual(S.ufsDoFiltro(""), []);
});

test("resumoUfs: texto curto do campo fechado", () => {
  assert.equal(S.resumoUfs([]), "Todos os estados");
  assert.equal(S.resumoUfs(S.ESTADOS.map(([sigla]) => sigla)), "Todos os estados");
  assert.equal(S.resumoUfs(["AM"]), "AM");
  assert.equal(S.resumoUfs(["AM", "PA"]), "AM, PA");
  assert.equal(S.resumoUfs(["AM", "PA", "RR", "AC"]), "AM, PA +2");
});
