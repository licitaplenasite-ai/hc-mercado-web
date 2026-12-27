// Regressão 27/12: em Convênios o filtro de estado parecia "travado no Amazonas". As caixas marcavam, mas a lista só
// mudava no botão Buscar (coberto pelo menu aberto no iPad/celular) e seguia com o AM do cadastro. Agora marcar ou
// desmarcar estado (e trocar município) filtra na hora, e o recorte aceita várias UFs com o nome completo do robô.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const trecho = (de, ate) => {
  const i = html.indexOf(de);
  const f = html.indexOf(ate, i);
  assert.ok(i > 0 && f > i, `trecho não achado: ${de}`);
  return html.slice(i, f);
};

function montarRecorte() {
  const ctx = {};
  vm.runInNewContext(`
    const ESTADOS_BR = [["AM", "Amazonas"], ["PA", "Pará"], ["SP", "São Paulo"], ["ES", "Espírito Santo"]];
    const normalizar = (s) => String(s || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().trim();
    const bateComSegmento = (texto, palavras) => palavras.some((p) => normalizar(texto).includes(normalizar(p)));
    ${trecho("  const SIGLAS_UF_VALIDAS", "  function ufsDoSelect(")}
    ${trecho("  const NOME_PARA_SIGLA_UF", "  // A página pública do Portal")}
    ${trecho("  function recortarConvenios(", "  function renderizarConvenios(")}
    this.recortar = recortarConvenios;`, ctx);
  return ctx.recortar;
}

const dados = { registros: [
  { convenente: "A", uf: "AMAZONAS", dataPublicacao: "2026-12-01" },
  { convenente: "B", uf: "PARA", dataPublicacao: "2026-12-02" },
  { convenente: "C", uf: "SAO PAULO", dataPublicacao: "2026-12-03" },
  { convenente: "D", uf: "ESPIRITO SANTO", dataPublicacao: "2026-12-04" },
] };
const nomes = (lista) => lista.map((r) => r.convenente).sort().join("");

test("recorte de convênios: uma, várias e nenhuma UF (nenhuma = todos os estados)", () => {
  const recortar = montarRecorte();
  assert.equal(nomes(recortar(dados, ["AM"], "", [])), "A");
  assert.equal(nomes(recortar(dados, ["AM", "PA"], "", [])), "AB");
  assert.equal(nomes(recortar(dados, ["SP", "ES"], "", [])), "CD");
  assert.equal(nomes(recortar(dados, [], "", [])), "ABCD");
});

test("mudar estado ou município refaz a busca na hora, só depois da 1ª abertura da tela", () => {
  const linha = html.split("\n").find((l) => l.includes('["cv-uf", "cv-municipio"].forEach'));
  assert.ok(linha, "ouvinte de change do filtro de UF sumiu");
  const ouvintes = {};
  let buscas = 0;
  const ctx = {
    cvBuscaSeq: 0,
    executarBuscaConvenios: () => { buscas += 1; },
    document: { getElementById: (id) => ({ addEventListener: (tipo, fn) => { ouvintes[id + ":" + tipo] = fn; } }) },
  };
  vm.runInNewContext(`${linha}\nthis.abrir = () => { cvBuscaSeq = 1; };`, ctx);
  ouvintes["cv-uf:change"]();
  assert.equal(buscas, 0, "antes de abrir a tela, a restauração do filtro não dispara busca");
  ctx.abrir();
  ouvintes["cv-uf:change"]();
  ouvintes["cv-municipio:change"]();
  assert.equal(buscas, 2);
});
