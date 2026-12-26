// Regressão 26/12: "Todos os estados" em Convênios e Emendas Federais desenhava os ~1.500 convênios de uma vez (tabela
// de ~200 mil px, um ouvinte por linha) e congelava o iPad. Agora desenha uma página por vez (paginacao-ui.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const paginacao = require("./paginacao-ui.js");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const inicio = html.indexOf("  function renderizarConvenios(");
const fim = html.indexOf("  // Guarda \"ufs\" (lista)", inicio);
assert.ok(inicio > 0 && fim > inicio);

function montar(total) {
  const els = {};
  const el = (id) => (els[id] ||= { id, innerHTML: "", filhos: [], replaceChildren(...f) { this.filhos = f; }, scrollIntoView() {} });
  const navs = [];
  const ctx = {
    document: { getElementById: el },
    window: { LicitaPaginacao: { ...paginacao, barra: (_doc, op) => { navs.push(op); return "NAV"; } } },
    recortarConvenios: (dados) => dados.registros,
    escapeHtml: (s) => String(s ?? ""), formatarValor: (v) => "R$ " + v, formatarDataIso: (s) => s || "-",
    siglaUf: (v) => v, linkConvenio: () => null,
  };
  vm.runInNewContext(`${html.slice(inicio, fim)}\nthis.renderizarConvenios = renderizarConvenios;`, ctx);
  const registros = Array.from({ length: total }, (_, i) => ({ convenente: "C" + i, uf: "AM", dataPublicacao: "2026-01-01" }));
  ctx.renderizarConvenios({ atualizadoEm: "2026-12-26T00:00:00Z", registros }, [], "", []);
  return { els, navs };
}
const linhas = (s) => (s.match(/<tr class="linha-clicavel"/g) || []).length;

test("todos os estados (1.600 convênios) desenha só 25 linhas e a barra de páginas", () => {
  const { els, navs } = montar(1600);
  assert.equal(linhas(els["cv-tabela"].innerHTML), 25);
  assert.match(els["cv-resultado"].innerHTML, /Convênios encontrados<\/h3><div class="valor">1600</);
  assert.deepEqual(els["cv-paginas"].filhos, ["NAV"]);
  navs[0].mudar({ pagina: 64, tamanho: 25 });
  assert.equal(linhas(els["cv-tabela"].innerHTML), 25);
  assert.match(els["cv-tabela"].innerHTML, /data-idx="1599"/);
});

test("lista curta não mostra barra de páginas", () => {
  const { els } = montar(7);
  assert.equal(linhas(els["cv-tabela"].innerHTML), 7);
  assert.deepEqual(els["cv-paginas"].filhos, []);
});

test("menu de estados fecha com toque fora (pointerdown, o Safari do iPad não manda click)", () => {
  const trecho = html.slice(html.indexOf("  function criarSeletorUfs("), html.indexOf("  function carregarTodosMunicipios("));
  assert.match(trecho, /addEventListener\("pointerdown", \(evento\) => \{\s*if \(!componente\.contains/);
});

// 26/12: o CSV da CGU traz o município em maiúsculas e sem acento ("MAUA"); quem escolhe "Mauá" não achava nada.
test("filtro de município e palavras-chave ignoram acento e maiúsculas (Mauá x MAUA)", () => {
  const trecho = (de, ate) => html.slice(html.indexOf(de), html.indexOf(ate, html.indexOf(de)));
  const ctx = { CasarTermos: require("./casar-termos.js"), ufEstaSelecionada: () => true, siglaUf: (v) => v };
  vm.runInNewContext(`${trecho("  function normalizar(txt)", "  // Regra única com o boletim")}
${trecho("  function bateComSegmento(", "  // Tags automáticas")}
${trecho("  function recortarConvenios(", "  function renderizarConvenios(")}
this.recortarConvenios = recortarConvenios;`, ctx);
  const dados = { registros: [
    { municipio: "MAUA", objeto: "PAVIMENTACAO DE VIAS", convenente: "MUNICIPIO DE MAUA" },
    { municipio: "SAO PAULO", objeto: "SAUDE", convenente: "X" },
  ] };
  assert.deepEqual(Array.from(ctx.recortarConvenios(dados, [], "Mauá", []), (r) => r.municipio), ["MAUA"]);
  assert.deepEqual(Array.from(ctx.recortarConvenios(dados, [], "São Paulo", []), (r) => r.municipio), ["SAO PAULO"]);
  assert.deepEqual(Array.from(ctx.recortarConvenios(dados, [], "", ["Pavimentação"]), (r) => r.municipio), ["MAUA"]);
});
