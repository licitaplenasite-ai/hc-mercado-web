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

function montarOuvintes() {
  const ini = html.indexOf("  let cvBuscaAgendada = 0;");
  const fim = html.indexOf("}));", ini) + 4;
  assert.ok(ini > 0 && fim > ini, "ouvinte de change do filtro de UF sumiu");
  const ouvintes = {};
  const fila = [];
  const log = [];
  const municipio = { value: "Manaus" };
  const ctx = {
    cvBuscaSeq: 0,
    setTimeout: (fn) => { fila.push(fn); return fila.length; },
    executarBuscaConvenios: () => log.push("busca:" + (municipio.value || "todos")),
    document: { getElementById: (id) => ({ addEventListener: (tipo, fn) => { (ouvintes[id + ":" + tipo] ||= []).push(fn); } }) },
  };
  vm.runInNewContext(`${html.slice(ini, fim)}\nthis.abrir = () => { cvBuscaSeq = 1; };`, ctx);
  // Ouvinte de popularSelectsMunicipio: registrado depois (após carregar os municípios) e zera o município.
  ouvintes["cv-uf:change"].push(() => { municipio.value = ""; log.push("zera"); });
  const mudar = (id) => ouvintes[id + ":change"].forEach((fn) => fn());
  const esvaziar = () => { while (fila.length) fila.shift()(); };
  return { ctx, mudar, esvaziar, log, fila };
}

test("antes da 1ª abertura da tela, mudar estado não dispara busca (restauração do filtro)", () => {
  const { mudar, esvaziar, log } = montarOuvintes();
  mudar("cv-uf");
  esvaziar();
  assert.deepEqual(log, ["zera"]);
});

test("dois changes seguidos geram uma busca só", () => {
  const { ctx, mudar, esvaziar, log } = montarOuvintes();
  ctx.abrir();
  mudar("cv-uf");
  mudar("cv-municipio");
  esvaziar();
  assert.equal(log.filter((x) => x.startsWith("busca")).length, 1);
  mudar("cv-municipio");
  esvaziar();
  assert.equal(log.filter((x) => x.startsWith("busca")).length, 2, "depois de rodar, nova mudança agenda outra busca");
});

test("trocar de UF busca depois de zerar o município (AM + Manaus, marca PA: não fica só Manaus)", () => {
  const { ctx, mudar, esvaziar, log } = montarOuvintes();
  ctx.abrir();
  mudar("cv-uf");
  esvaziar();
  assert.deepEqual(log, ["zera", "busca:todos"]);
});
