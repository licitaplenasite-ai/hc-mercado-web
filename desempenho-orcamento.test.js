// Orçamento de peso do sistema (29/12, dono: "o sistema ficou lento"). Cada carga do painel baixa e monta tudo isto;
// crescer sem perceber é como a lentidão volta. Os limites ficam ~3% acima do tamanho de 29/12: passou, alguém precisa
// olhar o que entrou (mover para arquivo com defer, carregar só ao usar) antes de subir o número aqui.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const ler = (f) => fs.readFileSync(require.resolve("./" + f), "utf8");
const cabeca = (html) => html.slice(0, html.indexOf("</head>"));
const scriptsSincronos = (trecho) => [...trecho.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)].filter((m) => !/\b(defer|async)\b/.test(m[0])).map((m) => m[1]);

const LIMITE_BYTES = { "painel.html": 792000, "sistema.html": 18000, "app.html": 18500, "casca.js": 29500, "trava-sessao.js": 25700 };
const LIMITE_SCRIPTS_NO_HEAD = { "painel.html": 32, "sistema.html": 5, "app.html": 4 };

test("telas da área interna dentro do orçamento de bytes", () => {
  for (const [f, max] of Object.entries(LIMITE_BYTES)) {
    const n = Buffer.byteLength(ler(f));
    assert.ok(n <= max, `${f} tem ${n} bytes (limite ${max}): veja o que cresceu antes de subir o limite`);
  }
});

test("scripts que travam a montagem no <head> não aumentam", () => {
  for (const [f, max] of Object.entries(LIMITE_SCRIPTS_NO_HEAD)) {
    const n = scriptsSincronos(cabeca(ler(f))).length;
    assert.ok(n <= max, `${f} tem ${n} scripts síncronos no <head> (limite ${max}): use defer ou carregue ao usar`);
  }
});

test("de fora do site, só o Supabase trava a montagem do painel (planilha xlsx só no clique, com defer)", () => {
  const html = ler("painel.html");
  const externos = scriptsSincronos(html).filter((src) => /^https?:/.test(src));
  assert.deepEqual(externos.map((s) => new URL(s).hostname), ["cdn.jsdelivr.net"]);
  assert.match(html, /<script defer src="https:\/\/cdn\.sheetjs\.com\//);
});

test("véu de carregamento da casca some de verdade (display:none) e para as animações infinitas", () => {
  const app = ler("app.html");
  assert.match(app, /#casca-carregando\[hidden\]\{display:none\}/);
  assert.match(app, /prefers-reduced-motion:reduce\)\{\.casca-veu-marca,\.casca-veu-barra::after\{animation:none\}/);
});

// 29/12: cada createClient liga o seu renovador de token ("Multiple GoTrueClient instances", 3 renovações por tela).
// Quem roda sozinho ao abrir painel/Hoje/Processos usa o cliente da página, window.__lpSb (trava-sessao.js cria).
test("um cliente Supabase por página ao abrir painel, Hoje e Processos", () => {
  const arquivos = ["trava-sessao.js", "painel.html", "processos.html", "app-comercial.js", "monitor-processo-ui.js", "documentos-pastas-ui.js", "avisos-celular.js", "chat-ia-ui.js", "aviso-chat.js"];
  for (const f of arquivos) {
    for (const linha of ler(f).split("\n").filter((l) => /supabase\.createClient\(/.test(l))) {
      assert.match(linha, /__lpSb \|\| \(/, `${f} cria cliente próprio: use window.__lpSb || (window.__lpSb = ...)`);
    }
  }
});
