// Todo workflow do GitHub Actions precisa ser YAML válido e ter "on" e "jobs". Workflow inválido não roda e não
// avisa ninguém: de 03/12 a 07/12/2026 o chat-portais.yml ficou assim (um "run:" de uma linha com ": " no meio do
// comando) e o vigia do chat do pregoeiro parou em silêncio.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PASTA = path.join(__dirname, "..", ".github", "workflows");
const arquivos = fs.readdirSync(PASTA).filter((a) => /\.ya?ml$/.test(a));
// js-yaml vem com o eslint (devDependency), não é dependência direta: sem ele fica só a checagem mínima abaixo.
// shortcut: a checagem mínima só pega o caso do incidente e a falta de "on"/"jobs", não todo YAML inválido;
// se o js-yaml sumir do node_modules, pôr um parser YAML como devDependency.
let yaml = null;
try { yaml = require("js-yaml"); } catch { /* sem parser: só a checagem mínima */ }

// "run:" de uma linha só, sem aspas nem bloco (| ou >), com ": " no comando: o YAML lê como mapa dentro de texto e recusa.
const runQuebrado = (texto) => texto.split(/\r?\n/).findIndex((l) => /^\s*(- )?run: (?![|>'"]).*: /.test(l)) + 1;

test("a checagem mínima pega o caso real do incidente e deixa passar o bloco |", () => {
  assert.equal(runQuebrado('jobs:\n  a:\n    steps:\n      - name: x\n        run: node x.js --parei "Para religar: GitHub"'), 5);
  assert.equal(runQuebrado('        run: |\n          node x.js --parei "Para religar: GitHub"\n      - run: npm ci'), 0);
});

test("há workflows para conferir", () => assert.ok(arquivos.length > 0));

for (const arquivo of arquivos) {
  test(`workflow ${arquivo}: YAML válido, com "on" e "jobs"`, () => {
    const texto = fs.readFileSync(path.join(PASTA, arquivo), "utf8");
    assert.equal(runQuebrado(texto), 0, `linha com "run:" de uma linha só contendo ": " (use o bloco "run: |")`);
    assert.match(texto, /^["']?on["']?:/m, 'falta "on"');
    assert.match(texto, /^jobs:/m, 'falta "jobs"');
    if (!yaml) return;
    const doc = yaml.load(texto); // lança erro com linha e coluna se o YAML for inválido
    assert.ok(doc?.on, 'falta "on"');
    assert.ok(doc?.jobs && Object.keys(doc.jobs).length > 0, 'falta "jobs"');
  });
}
