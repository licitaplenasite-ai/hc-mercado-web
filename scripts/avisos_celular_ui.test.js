const test = require("node:test");
const assert = require("node:assert/strict");
const { situacaoAvisos, contarTeste, LIMITE_TESTES } = require("../avisos-celular");

const IPHONE_17 = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
const IPHONE_16_3 = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1";
const IPHONE_16_4 = IPHONE_16_3.replace(/16_3/, "16_4").replace("16.3", "16.4");
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("Android e computador com push: liga direto", () => {
  assert.equal(situacaoAvisos({ ua: ANDROID, temPush: true }), "pronto");
  assert.equal(situacaoAvisos({ ua: WINDOWS, plataforma: "Win32", temPush: true, permissao: "granted" }), "pronto");
});

test("iPhone no Safari, fora da Tela de Início: pede instalar (mesmo sem PushManager)", () => {
  assert.equal(situacaoAvisos({ ua: IPHONE_17, temPush: false }), "iphone-instalar");
  assert.equal(situacaoAvisos({ ua: IPHONE_16_4, temPush: false }), "iphone-instalar");
});

test("iPhone aberto pelo ícone: igual ao Android", () => {
  assert.equal(situacaoAvisos({ ua: IPHONE_17, instalado: true, temPush: true }), "pronto");
});

test("iPad em modo computador é reconhecido pelo toque e pela versão do Safari", () => {
  assert.equal(situacaoAvisos({ ua: IPAD_DESKTOP, plataforma: "MacIntel", toques: 5, temPush: true }), "iphone-instalar");
  assert.equal(situacaoAvisos({ ua: IPAD_DESKTOP, plataforma: "MacIntel", toques: 0, temPush: true }), "pronto", "Mac de verdade");
});

test("iOS antes do 16.4: sem suporte, mesmo instalado", () => {
  assert.equal(situacaoAvisos({ ua: IPHONE_16_3 }), "ios-antigo");
  assert.equal(situacaoAvisos({ ua: IPHONE_16_3, instalado: true }), "ios-antigo");
  assert.equal(situacaoAvisos({ ua: IPHONE_17, instalado: true, temPush: false }), "ios-antigo", "instalado sem PushManager");
});

test("permissão negada: bloqueado (explica como liberar)", () => {
  assert.equal(situacaoAvisos({ ua: ANDROID, temPush: true, permissao: "denied" }), "bloqueado");
  assert.equal(situacaoAvisos({ ua: IPHONE_17, instalado: true, temPush: true, permissao: "denied" }), "bloqueado");
});

test("navegador sem push (fora do iPhone): sem suporte", () => {
  assert.equal(situacaoAvisos({ ua: WINDOWS, temPush: false }), "sem-suporte");
  assert.equal(situacaoAvisos(), "sem-suporte");
});

test("aviso de teste: no máximo LIMITE_TESTES por dia, zera no dia seguinte", () => {
  let r = null;
  for (let i = 1; i <= LIMITE_TESTES; i++) { r = contarTeste(r, "2026-12-03"); assert.deepEqual(r, { dia: "2026-12-03", n: i }); }
  assert.equal(contarTeste(r, "2026-12-03"), null);
  assert.deepEqual(contarTeste(r, "2026-12-04"), { dia: "2026-12-04", n: 1 });
  assert.deepEqual(contarTeste({ dia: "2026-12-03", n: "lixo" }, "2026-12-03"), { dia: "2026-12-03", n: 1 });
});
