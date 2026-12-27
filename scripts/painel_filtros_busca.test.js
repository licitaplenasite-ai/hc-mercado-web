// Auditoria 27/12: filtros da busca "Encontrar Licitações" (painel.html, buscarOportunidades) rodando o trecho real.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const BA = require("../busca-avancada.js");
const BX = require("../busca-extra.js");

const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8").replace(/\r/g, "");
const funcao = (nome) => html.match(new RegExp(` {2}function ${nome}\\([\\s\\S]*?\\n {2}\\}`))[0];
const apoio = ["normalizar", "numeroComAno", "instantePrazo", "prazoEfetivo"].map(funcao).join("\n")
  + "\n" + html.match(/ {2}const SITUACAO_SEM_PROPOSTA = .*\n/)[0] + funcao("recebendoProposta");
const i = html.indexOf("      if (situacaoFiltro !== \"todos\")");
const j = html.indexOf("      resultados = window.BuscaExtra.filtrarExtra");
assert.ok(i > 0 && j > i, "trecho dos filtros da busca deve existir");
const corpo = html.slice(i, j);
const AGORA = Date.parse("2026-12-27T13:00:00-03:00");

function filtrar(resultados, opcoes) {
  const v = { situacaoFiltro: "todos", excluirFiltro: "", raio: null, municipioFiltro: "", uasgFiltro: "", esferaFiltro: "", valorMinFiltro: null,
    valorMaxFiltro: null, codigoFiltro: "", orgaoFiltro: "", dataDe: "", dataAte: "", extra: {}, avisoFonte: "", ...opcoes };
  const f = new Function("resultados", "BA", "classificarEsfera", "window", ...Object.keys(v),
    `const Date = globalThis.Date; Date.now = () => ${AGORA};\n${apoio}\n${corpo}return resultados;`);
  return f(resultados, BA, () => "", { BuscaExtra: BX }, ...Object.values(v)).map((r) => r.id);
}

test("faixa de valor: sem valor (null, vazio, 0) fica de fora também só com o máximo", () => {
  const lista = [{ id: "null", valorTotalEstimado: null }, { id: "vazio", valorTotalEstimado: "" }, { id: "sem" }, { id: "zero", valorTotalEstimado: 0 }, { id: "500", valorTotalEstimado: 500 }];
  assert.deepEqual(filtrar(lista, { valorMaxFiltro: 1000 }), ["500"]);
  assert.deepEqual(filtrar(lista, { valorMinFiltro: 1 }), ["500"]);
});

test("busca ao vivo copia o valor total estimado da API", () => {
  assert.match(html, /valorTotalEstimado: item\.valor_total_estimado \?\? null/);
});

test("órgão sem acento, município pelo nome inteiro e UASG sem zeros à esquerda", () => {
  assert.deepEqual(filtrar([{ id: "ok", orgao: "SECRETARIA DE SAÚDE" }, { id: "nao", orgao: "SEDUC" }], { orgaoFiltro: "saude" }), ["ok"]);
  const municipios = [{ id: "bv", municipio: "Boa Vista" }, { id: "ramos", municipio: "Boa Vista do Ramos" },
    { id: "diario-coari", municipio: "Coari", fonte: "Diário" }, { id: "sistema-s", fonte: "SENAC" }];
  assert.deepEqual(filtrar(municipios, { municipioFiltro: "boa vista" }), ["bv", "sistema-s"]);
  assert.deepEqual(filtrar([{ id: "a", codigoUnidade: "070022" }, { id: "b", codigoUnidade: "70023" }, { id: "c" }], { uasgFiltro: "70022" }), ["a"]);
  assert.deepEqual(filtrar([{ id: "a", codigoUnidade: "70022" }], { uasgFiltro: "070022" }), ["a"]);
});

test("Recebendo proposta: fim das propostas já passado sai; sem data, vale a situação da fonte", () => {
  const lista = [
    { id: "urucara", encerramento: "2026-12-17T09:00:00", situacaoCompraNome: "Divulgada no PNCP" },
    { id: "aberto", encerramento: "2027-01-10T09:00:00" },
    { id: "bll-habilitacao", situacaoCompraNome: "HABILITAÇÃO" },
    { id: "sem-data", situacaoCompraNome: "Recebendo propostas" },
    { id: "revogado", encerramento: "2027-01-10T09:00:00", situacaoCompraNome: "Revogada" },
  ];
  assert.deepEqual(filtrar(lista, { situacaoFiltro: "recebendo_proposta" }), ["aberto", "sem-data"]);
  assert.equal(filtrar(lista, { situacaoFiltro: "todos" }).length, 5, "'Todas' não filtra");
});

test("excluir por palavra inteira: 'ar' não tira 'material hospitalar'", () => {
  assert.deepEqual(filtrar([{ id: "hosp", objeto: "Material hospitalar" }, { id: "ar", objeto: "Ar condicionado" }], { excluirFiltro: "ar" }), ["hosp"]);
});

test("número com o ano já dentro não repete o ano", () => {
  const numeroComAno = new Function(`${funcao("numeroComAno")}; return numeroComAno;`)();
  assert.equal(numeroComAno("010/2026", 2026), "010/2026");
  assert.equal(numeroComAno("33", "2026"), "33/2026");
  assert.equal(numeroComAno("", 2026), "");
  assert.equal(numeroComAno("10", null), "");
});

test("valor 0 no cartão sai como 'Não informado'", () => {
  assert.match(html, /campoBoletimMeta\("Valor total estimado", Number\(r\.valorTotalEstimado\) \? formatarMoedaItem/);
});

test("resultado da busca sem duplicado entre fontes e do mais recente para o mais antigo", () => {
  assert.match(html, /resultados = semDuplicadoEntreFontes\(resultados\)\.sort\(\(a, b\) => quando\(b\) - quando\(a\)\);/);
});
