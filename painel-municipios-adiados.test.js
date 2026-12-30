// Lentidão 29/12: sem estado marcado, o painel montava 2 × 5.570 <option> de município a cada carga (85% dos elementos
// da página). Agora a lista nacional só é montada quando a pessoa abre o select; o filtro restaurado continua valendo.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const ini = html.indexOf("  function renderOpcoesMunicipio(");
const fim = html.indexOf("\n  }\n", ini) + 4;
assert.ok(ini > 0 && fim > ini, "renderOpcoesMunicipio sumiu");

function montar() {
  const ctx = {};
  vm.runInNewContext(`
    const normalizarUfs = (u) => (Array.isArray(u) ? u : u ? [u] : []);
    const escapeHtml = (s) => String(s);
    ${html.slice(ini, fim)}
    this.render = renderOpcoesMunicipio;`, ctx);
  return ctx.render;
}

function select() {
  const ouvintes = {};
  const sel = {
    value: "", dataset: {}, html: "",
    set innerHTML(v) { this.html = v; const valores = [...v.matchAll(/value="([^"]*)"/g)].map((m) => m[1]); if (!valores.includes(this.value)) this.value = ""; this.valores = valores; },
    addEventListener: (tipo, fn) => { (ouvintes[tipo] ||= []).push(fn); },
    disparar: (tipo) => (ouvintes[tipo] || []).forEach((fn) => fn()),
  };
  return sel;
}

const MUNICIPIOS = [{ nome: "Manaus", uf: "AM" }, { nome: "Tabatinga", uf: "AM" }, { nome: "Belém", uf: "PA" }];

test("sem estado: só 'Todos os municípios' até abrir; ao abrir, a lista nacional inteira", () => {
  const render = montar();
  const sel = select();
  render(sel, [], MUNICIPIOS);
  assert.deepEqual(sel.valores, [""]);
  sel.disparar("pointerdown");
  assert.deepEqual(sel.valores, ["", "Manaus", "Tabatinga", "Belém"]);
  assert.equal(sel.dataset.municipiosAdiados, undefined);
});

test("com estado: lista do estado na hora, sem esperar abrir", () => {
  const render = montar();
  const sel = select();
  render(sel, ["AM"], MUNICIPIOS);
  assert.deepEqual(sel.valores, ["", "Manaus", "Tabatinga"]);
});

test("filtro restaurado sem estado: o município salvo continua escolhido", () => {
  const render = montar();
  const sel = select();
  render(sel, [], MUNICIPIOS, "Belém");
  sel.value = "Belém";
  assert.deepEqual(sel.valores, ["", "Belém"]);
  assert.equal(sel.value, "Belém");
  sel.disparar("focus");
  assert.equal(sel.valores.length, 4);
  assert.equal(sel.value, "Belém", "abrir a lista não perde a escolha");
});

test("trocou para um estado depois de adiar: abrir não volta para a lista nacional", () => {
  const render = montar();
  const sel = select();
  render(sel, [], MUNICIPIOS);
  render(sel, ["PA"], MUNICIPIOS);
  sel.disparar("pointerdown");
  assert.deepEqual(sel.valores, ["", "Belém"]);
});
