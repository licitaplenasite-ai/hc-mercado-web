const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Só as funções puras: sem document, o arquivo não monta nenhuma coluna.
function carregar() {
  const ctx = { window: {}, Event: class { constructor(tipo) { this.type = tipo; } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "filtros-coluna.js"), "utf8"), ctx);
  return ctx.window.FiltrosColuna;
}
function opcao(valor, defaultSelected = false) { return { value: valor, defaultSelected, selected: defaultSelected }; }
function select(opcoes, multiple = false) {
  const el = { tagName: "SELECT", type: multiple ? "select-multiple" : "select-one", multiple, options: opcoes, eventos: [] };
  if (!multiple && !opcoes.some((o) => o.defaultSelected) && opcoes[0]) opcoes[0].selected = true; // como o navegador
  Object.defineProperty(el, "selectedIndex", { // como o DOM: índice da 1ª marcada; atribuir marca só ela
    get: () => opcoes.findIndex((o) => o.selected),
    set: (i) => { opcoes.forEach((o, j) => { o.selected = j === i; }); },
  });
  el.dispatchEvent = (ev) => el.eventos.push(ev.type);
  return el;
}

const { preenchido, limpar } = carregar();

test("texto e caixa contam como preenchidos só quando saem do valor inicial", () => {
  const texto = { tagName: "INPUT", type: "text", value: "", defaultValue: "", dispatchEvent() {} };
  assert.equal(preenchido(texto), false);
  texto.value = "limpeza";
  assert.equal(preenchido(texto), true);
  limpar(texto);
  assert.equal(texto.value, "");
  const caixa = { tagName: "INPUT", type: "checkbox", checked: true, defaultChecked: true, dispatchEvent() {} };
  assert.equal(preenchido(caixa), false);
  caixa.checked = false;
  assert.equal(preenchido(caixa), true);
  limpar(caixa);
  assert.equal(caixa.checked, true);
});

test("select simples sem padrão no HTML começa na 1ª opção e o Limpar volta para ela", () => {
  const el = select([opcao(""), opcao("AM"), opcao("PA")]);
  assert.equal(preenchido(el), false);
  el.options[0].selected = false; el.options[2].selected = true;
  assert.equal(preenchido(el), true);
  limpar(el);
  assert.deepEqual(el.options.map((o) => o.selected), [true, false, false]);
  assert.deepEqual(el.eventos, ["input", "change"]); // a tela fica sabendo, como se o cliente tivesse trocado
});

test("select com opção padrão (defaultSelected) volta para ela, não para a 1ª", () => {
  const el = select([opcao("7"), opcao("30", true), opcao("90")]);
  assert.equal(preenchido(el), false);
  el.options[1].selected = false; el.options[0].selected = true;
  assert.equal(preenchido(el), true);
  limpar(el);
  assert.deepEqual(el.options.map((o) => o.selected), [false, true, false]);
});

test("select múltiplo: nenhum marcado é o inicial; Brasil inteiro conta e o Limpar desmarca tudo", () => {
  const el = select([opcao("AM"), opcao("PA"), opcao("RR")], true);
  assert.equal(preenchido(el), false);
  el.options.forEach((o) => { o.selected = true; });
  assert.equal(preenchido(el), true);
  limpar(el);
  assert.deepEqual(el.options.map((o) => o.selected), [false, false, false]);
});

test("select múltiplo com padrões volta exatamente aos padrões", () => {
  const el = select([opcao("AM", true), opcao("PA"), opcao("RR", true)], true);
  assert.equal(preenchido(el), false);
  el.options[0].selected = false;
  assert.equal(preenchido(el), true);
  el.options[1].selected = true;
  limpar(el);
  assert.deepEqual(el.options.map((o) => o.selected), [true, false, true]);
});

test("select com milhares de opções (municípios) não trava: contar e limpar seguem lineares", () => {
  const el = select(Array.from({ length: 6000 }, (_, i) => opcao(String(i))));
  el.options[5999].selected = true; el.options[0].selected = false;
  const t = Date.now();
  for (let i = 0; i < 20; i++) preenchido(el);
  limpar(el);
  assert.ok(Date.now() - t < 1000, "O(n²) volta a travar a tela a cada troca de filtro");
  assert.equal(el.options[0].selected, true);
});
