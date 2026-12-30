// 30/12: mix-blend-mode em camada de tela cheia (grão sobre o topo e seções escuras) fazia o Chrome no Windows com GPU
// Intel travar 1 em cada 3 quadros ao rolar (iPad/Safari não sentia). Proibido no CSS do site; use opacidade normal.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

test("nenhum CSS ou HTML do site usa mix-blend-mode", () => {
  const raiz = __dirname;
  const achados = [];
  for (const nome of fs.readdirSync(raiz)) {
    if (!/\.(css|html)$/.test(nome)) continue;
    const texto = fs.readFileSync(path.join(raiz, nome), "utf8");
    texto.split("\n").forEach((linha, i) => {
      if (/mix-blend-mode\s*:\s*(?!normal)/.test(linha)) achados.push(`${nome}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(achados, [], `mix-blend-mode trava a rolagem no Chrome do Windows: ${achados.join(", ")}`);
});
