const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// Palavra cortada no filtro do Boletim ("Engenhari") vai no cabeçalho do e-mail: o painel avisa antes de salvar.
const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
function extrairFuncao(nome) {
  const inicio = html.search(new RegExp(`  function ${nome}\\(`));
  assert.ok(inicio >= 0, `Função ${nome} deve existir`);
  return html.slice(inicio, html.indexOf("\n  }", inicio) + 4);
}
const contexto = vm.createContext({ TermosMercado: require("../termos-mercado.js") });
vm.runInContext(["normalizar", "palavrasDoFiltroBoletim", "sugerirCorrecaoPalavras"].map(extrairFuncao).join("\n")
  + "\nglobalThis.sugerir = sugerirCorrecaoPalavras;", contexto);
const sugerir = (raw) => JSON.parse(JSON.stringify(contexto.sugerir(raw)));

test("Engenhari sugere engenharia, sem mexer na lista", () => {
  const r = sugerir("Engenhari, obras, execução de obra");
  assert.deepEqual(r.sugestoes, [{ de: "Engenhari", para: "engenharia" }]);
  assert.deepEqual(r.palavras, ["Engenhari", "obras", "execução de obra"]);
});

test("palavra cortada que já existe inteira na lista é removida", () => {
  const r = sugerir("eficiência energétic, eficiência energética, obras");
  assert.deepEqual(r.removidas, [{ de: "eficiência energétic", por: "eficiência energética" }]);
  assert.deepEqual(r.palavras, ["eficiência energética", "obras"]);
  assert.deepEqual(r.sugestoes, []);
});

test("palavras normais não geram aviso", () => {
  const r = sugerir("obras, pintura predial, papel, limpeza");
  assert.deepEqual(r.sugestoes, []);
  assert.deepEqual(r.removidas, []);
});

test("show não vira showroom se o alvo não existe na lista nem no vocabulário", () => {
  assert.deepEqual(sugerir("show, obras").sugestoes, []);
  assert.deepEqual(sugerir("show, showroom").removidas, []); // dois termos válidos
});
