// Trava contra a página inicial voltar a ficar lenta (pedido do dono, 29/12: "não quero que esse problema volte").
// Medido em 29/12: o CSS das fontes do Google segurava a primeira pintura ~0,5 s e o brilho do botão do topo
// animava "left" para sempre (estilo + layout + pintura a cada quadro, mesmo parado). Estas regras são estáticas:
// rodam no npm test sem navegador.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ler = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");
const html = ler("index.html");
const semNoscript = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, "");
const cssInline = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
const cssTodo = [cssInline, ler("marca.css"), ler("ds-tokens.css")].join("\n");

// Só transform e opacity rodam no compositor (fora da linha principal). Qualquer outra propriedade numa
// animação infinita custa trabalho da página o tempo todo.
const PERMITIDAS = new Set(["transform", "opacity", "offset"]);

function quadrosChave(css) {
  const mapa = {};
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const props = new Set([...m[2].matchAll(/([\w-]+)\s*:/g)].map((p) => p[1]));
    mapa[m[1]] = [...(mapa[m[1]] || []), ...props];
  }
  return mapa;
}

test("animação infinita da landing só mexe em transform/opacity (nada de left, sombra ou tamanho)", () => {
  const quadros = quadrosChave(cssTodo);
  const infinitas = [...cssTodo.matchAll(/animation\s*:\s*([^;}]*\binfinite\b[^;}]*)/g)].map((m) => m[1]);
  assert.ok(infinitas.length > 0, "nenhuma animação infinita encontrada: o leitor deste teste quebrou?");
  const ruins = [];
  for (const decl of infinitas) {
    const nome = decl.split(/\s+/).find((t) => quadros[t]);
    assert.ok(nome, `animação infinita sem @keyframes conhecido: "${decl}"`);
    const fora = quadros[nome].filter((p) => !PERMITIDAS.has(p));
    if (fora.length) ruins.push(`${nome}: ${fora.join(", ")}`);
  }
  assert.deepEqual(ruins, [], "anime só transform/opacity; o resto repinta a página a cada quadro");
});

test("toda imagem da landing tem width e height (sem pulo de layout ao carregar)", () => {
  const semTamanho = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/\swidth=/.test(t) || !/\sheight=/.test(t));
  assert.deepEqual(semTamanho, []);
});

test("nenhum CSS de fora do site trava a primeira pintura", () => {
  const travando = [...semNoscript.matchAll(/<link\b[^>]*>/g)].map((m) => m[0])
    .filter((t) => /\srel=["']?stylesheet/.test(t) && /href=["']?https?:\/\//.test(t));
  assert.deepEqual(travando, [], "use rel=preload + onload (ver as fontes no <head> do index.html)");
});

test("peso da landing dentro do limite", () => {
  const inline = [...html.matchAll(/<(style|script)\b[^>]*>([\s\S]*?)<\/\1>/g)].reduce((s, m) => s + m[2].length, 0);
  assert.ok(html.length <= 125000, `index.html com ${html.length} caracteres (limite 125000): tire peso antes de crescer`);
  assert.ok(inline <= 64000, `CSS/JS dentro do index.html com ${inline} caracteres (limite 64000)`);
});
