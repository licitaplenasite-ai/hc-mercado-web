// Regressão 26/12: registros antigos do blob `convenios` não tinham `numero` e o link "Publicação" caía na
// tela de pesquisa do Portal. O robô completa o número pelo id (/convenios/id) sem quebrar os demais campos.
const test = require("node:test");
const assert = require("node:assert/strict");
const { completarNumeros } = require("./scripts/coletar_convenios");

function simularApi(respostas) {
  const chamadas = [];
  global.fetch = async (url) => {
    chamadas.push(url);
    const id = /[?&]id=([^&]+)/.exec(url)[1];
    const corpo = respostas[id];
    if (corpo === undefined) return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(corpo) };
  };
  return chamadas;
}

test("completa o número só de quem tem id e ainda não tem número", async () => {
  const chamadas = simularApi({ 11: { id: 11, dimConvenio: { numero: 945123 } } });
  const registros = [
    { id: 11, numeroProcesso: "473672023", convenente: "X" },
    { id: 22, numero: "111", numeroProcesso: "p" },
    { numeroProcesso: "sem id" },
  ];
  assert.equal(await completarNumeros(registros), 1);
  assert.deepEqual(registros[0], { id: 11, numero: "945123", numeroProcesso: "473672023", convenente: "X" });
  assert.equal(registros[1].numero, "111");
  assert.equal(chamadas.length, 1);
  assert.match(chamadas[0], /\/api-de-dados\/convenios\/id\?id=11$/);
});

test("para depois de 3 falhas seguidas (API fora ou id sumido) sem apagar nada", async () => {
  const chamadas = simularApi({});
  const registros = [1, 2, 3, 4, 5].map((id) => ({ id }));
  assert.equal(await completarNumeros(registros), 0);
  assert.equal(chamadas.length, 3);
  assert.ok(registros.every((r) => !("numero" in r)));
});
