const test = require("node:test");
const assert = require("node:assert/strict");
const { recorteQuadrado, podeComecarPuxar, estadoPuxar, LIMIAR_PUXAR } = require("../perfil-app");

test("foto: recorte quadrado central em foto deitada, em pé e quadrada", () => {
  assert.deepEqual(recorteQuadrado(4032, 3024), { sx: 504, sy: 0, lado: 3024 });
  assert.deepEqual(recorteQuadrado(3024, 4032), { sx: 0, sy: 504, lado: 3024 });
  assert.deepEqual(recorteQuadrado(256, 256), { sx: 0, sy: 0, lado: 256 });
  assert.deepEqual(recorteQuadrado(101, 100), { sx: 1, sy: 0, lado: 100 });
});

test("puxar: só no app instalado, com a página no topo e fora de área com rolagem própria", () => {
  assert.equal(podeComecarPuxar({ instalado: true, rolagemPagina: 0, dentroDeArea: false }), true);
  assert.equal(podeComecarPuxar({ instalado: false, rolagemPagina: 0, dentroDeArea: false }), false, "Safari tem o gesto dele");
  assert.equal(podeComecarPuxar({ instalado: true, rolagemPagina: 120, dentroDeArea: false }), false, "página rolada");
  assert.equal(podeComecarPuxar({ instalado: true, rolagemPagina: 0, dentroDeArea: true }), false, "lista do chat, tabela ou modal");
  assert.equal(podeComecarPuxar({ instalado: true, rolagemPagina: -30, dentroDeArea: false }), true, "repique do iOS no topo");
});

test("puxar: atualiza a partir do limiar; o desenho anda metade do dedo, com teto", () => {
  assert.deepEqual(estadoPuxar(LIMIAR_PUXAR - 1), { mostrado: (LIMIAR_PUXAR - 1) / 2, atualiza: false });
  assert.equal(estadoPuxar(LIMIAR_PUXAR).atualiza, true);
  assert.deepEqual(estadoPuxar(-40), { mostrado: 0, atualiza: false });
  assert.equal(estadoPuxar(1000).mostrado, 90);
});
