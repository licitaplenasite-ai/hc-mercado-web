const assert = require("node:assert/strict");
const test = require("node:test");
const T = require("./termos-mercado.js");

const temas = (texto) => T.sugerir(texto).map((s) => s.tema);
const termos = (texto) => T.sugerir(texto).flatMap((s) => s.termos);

test("dicionário tem ~150 temas, cada um com gatilhos e termos sem repetir dentro do tema", () => {
  assert.ok(T.TEMAS.length >= 150, `só ${T.TEMAS.length} temas`);
  for (const t of T.TEMAS) {
    assert.ok(t.gatilhos.length && t.termos.length, t.tema);
    assert.equal(new Set(t.termos.map((x) => x.toLowerCase())).size, t.termos.length, `termo repetido em ${t.tema}`);
  }
});

test("acento e plural não importam: gênero alimentício = generos alimenticios", () => {
  assert.equal(T.chave("Gêneros Alimentícios"), T.chave("genero alimenticio"));
  assert.equal(T.chave("papéis"), "papel");
  assert.equal(T.chave("refeições"), "refeicao");
  assert.equal(T.chave("computadores"), "computador");
  assert.equal(T.chave("materiais de limpeza"), T.chave("material limpeza"));
  assert.deepEqual(temas("generos alimenticios")[0], "Gêneros alimentícios");
  assert.deepEqual(temas("gênero alimentício")[0], "Gêneros alimentícios");
});

test("jeito popular leva aos termos dos órgãos (pedido do dono)", () => {
  const merenda = termos("merenda");
  for (const t of ["alimentação escolar", "PNAE", "agricultura familiar", "chamada pública agricultura familiar", "hortifrutigranjeiros"]) assert.ok(merenda.includes(t), t);
  assert.ok(termos("gênero alimentício").includes("credenciamento de gêneros alimentícios"));
  assert.ok(termos("computador").includes("equipamentos de informática"));
  assert.ok(termos("limpeza").includes("material de limpeza"));
  assert.ok(termos("remédio").includes("medicamentos"));
  assert.equal(temas("ônibus escolar")[0], "Transporte escolar");
  // Ampliação: leilão, credenciamento, concessão, locação de imóvel, segurança e modalidades.
  assert.ok(termos("leilão").includes("bens inservíveis"));
  assert.ok(termos("carona").includes("adesão à ata de registro de preços"));
  assert.ok(termos("pregao").includes("pregão eletrônico"));
  assert.ok(termos("srp").includes("ata de registro de preços"));
  assert.ok(termos("aluguel").includes("locação de imóvel"));
  assert.ok(termos("cantina").includes("permissão de uso"));
  assert.ok(termos("viatura").includes("viaturas policiais"));
  assert.ok(termos("leiloeiro").includes("credenciamento de leiloeiros"));
});

test("frase longa acha o tema de dentro; digitando pela metade também", () => {
  assert.equal(temas("aquisição de gêneros alimentícios para a secretaria")[0], "Gêneros alimentícios");
  assert.ok(temas("merend").includes("Alimentação escolar (merenda)"));
  assert.ok(temas("vários, coisas, computador").includes("Computadores e informática"));
});

test("termo desconhecido, vazio ou curto não quebra e não inventa", () => {
  assert.deepEqual(T.sugerir("xyzzyqwe"), []);
  assert.deepEqual(T.sugerir(""), []);
  assert.deepEqual(T.sugerir(null), []);
  assert.deepEqual(T.sugerir(" , ,"), []);
  assert.deepEqual(T.sugerir("p"), []);
  assert.ok(T.sugerir("material").length <= 3);
});

test("o que já está no campo volta na lista (a tela mostra marcado) junto com as variações", () => {
  const lista = termos("Material de Limpeza");
  assert.ok(lista.includes("material de limpeza") && lista.includes("produtos de limpeza"));
  assert.ok(T.temNoCampo("Material de Limpeza", "material de limpeza"));
  assert.ok(!T.temNoCampo("material de limpeza", "materiais de limpeza"));
});

test("marcar adiciona com vírgula sem duplicar; desmarcar tira só aquele", () => {
  assert.equal(T.alternarTermo("merenda", "PNAE", true), "merenda, PNAE");
  assert.equal(T.alternarTermo("merenda, pnae", "PNAE", true), "merenda, PNAE");
  assert.equal(T.alternarTermo("merenda, PNAE, alimentação escolar", "pnae", false), "merenda, alimentação escolar");
  assert.equal(T.alternarTermo("", "café", true), "café");
  assert.ok(T.temNoCampo("merenda, Gêneros alimenticios", "gêneros alimentícios"));
});

test("contador de frases do script conta uma vez por objeto e ignora borda em palavra de ligação", () => {
  const { contarNgramas, objetosDe } = require("./scripts/termos_mercado_ngramas.js");
  const objetos = objetosDe({ registros: [{ objeto: "Aquisição de gêneros alimentícios" }, { objeto: "AQUISICAO DE GENEROS ALIMENTICIOS, gêneros alimentícios" }] });
  assert.equal(objetos.length, 2);
  const mapa = new Map(contarNgramas(objetos));
  assert.equal(mapa.get("generos alimenticios"), 2);
  assert.equal(mapa.get("aquisicao de generos alimenticios"), 2);
  assert.ok(!mapa.has("aquisicao de"));
});

// Ao vivo, 14/12: gráfica sem filtro via sugestões de obras e "manutenção preventiva e corretiva" em dois grupos.
test("ramo pela razão social: gráfica recebe gráfica e impressos, construtora recebe obras", () => {
  const grafica = T.sugerir("RYMO IMAGEM E PRODUTOS GRAFICOS DA AMAZONIA LTDA");
  assert.equal(grafica[0].tema, "Gráfica e impressos");
  assert.ok(grafica.every((t) => !/obra|reforma|manuten/i.test(t.tema)));
  assert.ok(grafica[0].termos.includes("serviços gráficos") && grafica[0].termos.includes("comunicação visual"));
  assert.equal(T.sugerir("CONSTRUTORA ALFA ENGENHARIA LTDA")[0].tema, "Obras e construção");
  assert.deepEqual(T.sugerir("HCM LTDA"), [], "sem ramo no nome: nada sugerido (a tela mostra os filtros prontos)");
});

test("termo que dois temas têm aparece uma vez só nas sugestões", () => {
  const temas = T.sugerir("manutenção preventiva e corretiva, manutenção de equipamentos, manutenção predial");
  const termos = temas.flatMap((t) => t.termos).map((t) => t.toLowerCase());
  assert.equal(termos.length, new Set(termos).size);
  assert.equal(termos.filter((t) => t === "manutenção preventiva e corretiva").length, 1);
});

// Ao vivo, 14/12: trocar o seletor para a RYMO (sem filtro) mostrava o formulário sem sugestão nenhuma; a caixa só
// desenhava no foco do campo. O painel preenche o campo e avisa (lp:termos-redesenhar), a caixa desenha na hora.
test("troca de empresa: o painel avisa o campo e as sugestões do ramo aparecem sem clicar", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const ouvintes = {};
  const caixa = { hidden: true, innerHTML: "", addEventListener() {}, querySelectorAll: () => [] };
  const campo = { id: "bol-palavras", value: "", parentElement: { append(el) { Object.assign(el, caixa); } }, setAttribute() {},
    getAttribute: () => null, addEventListener(ev, fn) { ouvintes[ev] = fn; } };
  const janela = { TermosMercado: T, clearTimeout() {}, setTimeout() {}, __filtroBoletimEmpresaNome: "HCM LTDA" };
  let criada;
  const documento = { createElement: () => (criada = { addEventListener() {}, querySelectorAll: () => [] }),
    getElementById: (id) => (id === "bol-palavras" ? campo : null) };
  vm.runInNewContext(fs.readFileSync(require.resolve("./termos-mercado-ui.js"), "utf8"), { window: janela, document: documento });
  ouvintes["lp:termos-redesenhar"]();
  assert.equal(criada.hidden, false);
  assert.match(criada.innerHTML, /Filtros prontos/, "empresa sem ramo no nome: filtros prontos");
  janela.__filtroBoletimEmpresaNome = "RYMO IMAGEM E PRODUTOS GRAFICOS DA AMAZONIA LTDA";
  ouvintes["lp:termos-redesenhar"]();
  assert.equal(criada.hidden, false);
  assert.match(criada.innerHTML, /Pelo ramo da sua empresa[\s\S]*Gráfica e impressos[\s\S]*serviços gráficos/);
  const painel = fs.readFileSync(require.resolve("./painel.html"), "utf8");
  const preencher = painel.match(/ {2}function preencherConfigBoletim\(\) \{[\s\S]*?\n {2}\}/)[0];
  assert.match(preencher, /bol-palavras"\)\.dispatchEvent\(new Event\("lp:termos-redesenhar"\)\)/);
  assert.match(painel, /function trocarFiltroBoletimDaEmpresa\(\) \{[\s\S]*?preencherConfigBoletim\(\);/);
});
