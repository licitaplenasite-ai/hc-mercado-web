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
  assert.deepEqual(filtrar([{ id: "pau", municipio: "Pau-d'Arco" }], { municipioFiltro: "pau  d arco" }), ["pau"], "hífen, apóstrofo e espaço duplo");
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
    { id: "fieam-hoje", encerramento: "2026-12-27T00:00:00" }, // só a data: vale até 23:59 de hoje
    { id: "fieam-ontem", encerramento: "2026-12-26T00:00:00" },
  ];
  assert.deepEqual(filtrar(lista, { situacaoFiltro: "recebendo_proposta" }), ["aberto", "sem-data", "fieam-hoje"]);
  assert.equal(filtrar(lista, { situacaoFiltro: "todos" }).length, 7, "'Todas' não filtra");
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
  assert.equal(numeroComAno("5/2025", 2026), "5/2025", "ano diferente já no número");
  assert.equal(numeroComAno("010/26", 2026), "010/26", "ano com 2 dígitos");
});

test("valor 0 no cartão sai como 'Não informado'", () => {
  assert.match(html, /campoBoletimMeta\("Valor total estimado", Number\(r\.valorTotalEstimado\) \? formatarMoedaItem/);
});

test("resultado da busca sem duplicado entre fontes e do mais recente para o mais antigo", () => {
  assert.match(html, /resultados = semDuplicadoEntreFontes\(resultados, \{ localExigido: true \}\)\.sort\(\(a, b\) => quando\(b\) - quando\(a\)\);/);
});

test("busca: texto padrão igual em municípios diferentes não junta; mesmo município junta; vínculo do robô junta", () => {
  const dedup = new Function(`${["normalizar", "controlePncpDe", "semDuplicadoEntreFontes"].map(funcao).join("\n")}; return semDuplicadoEntreFontes;`)();
  const texto = "aquisição de gêneros alimentícios para a merenda escolar da rede municipal de ensino, conforme termo de referência";
  const coari = { id: "coari-pncp", numeroControlePNCP: "1-1-000001/2026", objeto: texto, uf: "AM", municipio: "Coari", publicacao: "2026-12-20" };
  const tefe = { id: "tefe-diario", fonte: "Diário AAM", numeroControlePNCP: "fonte:x:1", objeto: texto, uf: "AM", municipio: "Tefé", publicacao: "2026-12-20" };
  const semMunicipio = { id: "sem-mun", fonte: "Diário AAM", numeroControlePNCP: "fonte:x:2", objeto: texto, uf: "AM", publicacao: "2026-12-20" };
  const coariDiario = { ...tefe, id: "coari-diario", numeroControlePNCP: "fonte:x:3", municipio: "Coari" };
  const ligado = { ...semMunicipio, id: "ligado", numeroControlePNCP: "fonte:x:4", numeroControlePncpVinculado: "1-1-000001/2026", vinculoRegra: 2 };
  const ids = (l, o) => dedup(l, o).map((r) => r.id);
  assert.deepEqual(ids([coari, tefe, semMunicipio, coariDiario, ligado], { localExigido: true }), ["coari-pncp", "tefe-diario", "sem-mun"]);
  // Calendário do boletim continua como antes (texto longo igual junta sem olhar o local).
  assert.deepEqual(ids([coari, tefe]), ["coari-pncp"]);
});

test("busca ao vivo copia número e ano da compra (cartão e filtro de número), e item com erro não fica guardado", () => {
  assert.match(html, /numeroCompra: item\.numero \|\| null,\n\s*anoCompra: item\.ano \|\| null,/);
  assert.match(html, /if \(!dados \|\| dados\.erro \|\| !Array\.isArray\(dados\.itens\)\) return false;/);
  assert.match(html, /if \(dados && !dados\.erro\) entrada\.em = Date\.now\(\);/);
  assert.deepEqual(filtrar([{ id: "vivo", numeroCompra: "0042", anoCompra: "2026" }, { id: "outro", numeroCompra: "7", anoCompra: "2026" }], { codigoFiltro: "0042/2026" }), ["vivo"]);
});

test("Encontrar junta os estados numa consulta (27 = nacional); o boletim segue uma consulta por estado", () => {
  const consultasPorUf = new Function(`${html.match(/ {2}const UFS_SEPARADAS_MAX = .*\n/)[0]}${funcao("consultasPorUf")}; return consultasPorUf;`)();
  const todas = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");
  assert.deepEqual(consultasPorUf([], true), [""]);
  assert.deepEqual(consultasPorUf(todas, true), [""]);
  assert.deepEqual(consultasPorUf(["AM", "PA"], true), ["AM", "PA"], "poucos estados: uma por estado, mais fundo em cada um");
  assert.deepEqual(consultasPorUf(["AC", "AM", "AP", "PA", "RO", "RR", "TO"], true), ["AC|AM|AP|PA|RO|RR|TO"]);
  assert.deepEqual(consultasPorUf(todas, false), todas, "boletim sem mudança");
  assert.match(html, /opPaginasPorTermo, \{ status: situacaoFiltro, ufsJuntas: true \}\)/);
});
