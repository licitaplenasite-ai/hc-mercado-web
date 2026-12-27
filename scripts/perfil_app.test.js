const test = require("node:test");
const assert = require("node:assert/strict");
const { tipoPelaAssinatura, problemaDaFoto, encaixeQuadrado, mensagemErroEnvio, MAX_FOTO_MB, podeComecarPuxar, estadoPuxar, LIMIAR_PUXAR } = require("../perfil-app");

const bytes = (...v) => Uint8Array.from(v);
const texto = (t) => Uint8Array.from(t, (c) => c.charCodeAt(0));

test("foto: tipo pelo conteúdo, não pela extensão", () => {
  assert.equal(tipoPelaAssinatura(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  assert.equal(tipoPelaAssinatura(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)), "image/png");
  assert.equal(tipoPelaAssinatura(texto("RIFF\x00\x00\x00\x00WEBPVP8 ")), "image/webp");
  assert.equal(tipoPelaAssinatura(texto("<svg xmlns=")), null, "SVG pode levar script");
  assert.equal(tipoPelaAssinatura(texto("RIFF\x00\x00\x00\x00WAVE")), null, "RIFF que não é WEBP");
  assert.equal(tipoPelaAssinatura(texto("\x00\x00\x00\x18ftypheic")), null, "HEIC");
  assert.equal(tipoPelaAssinatura(texto("%PDF-1.7")), null);
  assert.equal(tipoPelaAssinatura(bytes(0xff, 0xd8)), null, "curto demais");
  assert.equal(tipoPelaAssinatura(bytes()), null);
});

test("foto: tamanho até 5 MB, vazio e tipo recusado dizem o que fazer", () => {
  const mb = 1024 * 1024;
  assert.equal(problemaDaFoto({ tamanho: MAX_FOTO_MB * mb, tipo: "image/png" }), null, "exatamente 5 MB passa");
  assert.match(problemaDaFoto({ tamanho: MAX_FOTO_MB * mb + 1, tipo: "image/png" }), /grande demais \(5,0 MB\).*até 5 MB/);
  assert.match(problemaDaFoto({ tamanho: 12.4 * mb, tipo: "image/jpeg" }), /12,4 MB/);
  assert.match(problemaDaFoto({ tamanho: 100, tipo: null }), /JPG, PNG ou WEBP/);
  assert.match(problemaDaFoto({ tamanho: 0, tipo: "image/jpeg" }), /vazio/);
});

test("foto: a imagem inteira cabe no quadrado, centrada, sem corte", () => {
  for (const [w, h] of [[1200, 400], [400, 1200], [4032, 3024], [512, 512], [100, 30]]) {
    const e = encaixeQuadrado(w, h);
    assert.ok(e.lado <= 512 && e.lado >= 64, `lado ${e.lado}`);
    assert.ok(e.dx >= 0 && e.dy >= 0 && e.dx + e.dw <= e.lado && e.dy + e.dh <= e.lado, `cabe ${w}x${h}`);
    assert.ok(Math.abs(e.dw / e.dh - w / h) < 0.05, `proporção ${w}x${h}`);
    assert.ok(Math.abs(e.dx * 2 + e.dw - e.lado) <= 1 && Math.abs(e.dy * 2 + e.dh - e.lado) <= 1, "centrada");
  }
  assert.deepEqual(encaixeQuadrado(1200, 400), { lado: 512, dx: 31, dy: 181, dw: 451, dh: 150 });
  assert.equal(encaixeQuadrado(100, 30).lado, 200, "logo pequena não é esticada além de 2x");
  assert.equal(encaixeQuadrado(10, 10).lado, 64);
});

test("foto: erro do servidor vira mensagem clara com o código", () => {
  assert.match(mensagemErroEnvio(400, '{"message":"Bucket not found"}'), /armazenamento.*404-bucket/);
  assert.match(mensagemErroEnvio(403, '{"message":"new row violates row-level security policy"}'), /permissão.*403/);
  assert.match(mensagemErroEnvio(400, '{"message":"jwt expired"}'), /sessão venceu/);
  assert.match(mensagemErroEnvio(401, ""), /sessão venceu/);
  assert.match(mensagemErroEnvio(413, ""), /grande demais/);
  assert.match(mensagemErroEnvio(400, '{"message":"mime type image/png is not supported"}'), /formato.*415/);
  assert.match(mensagemErroEnvio(500, "boom"), /erro 500/);
  assert.match(mensagemErroEnvio(0, ""), /erro de rede/);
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
