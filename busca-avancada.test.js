const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("./busca-avancada.js");
const base = require("./data/municipios-centroides.json");
const indice = B.criarIndice(base);

test("haversine: Manaus a Belém ~1290 km, mesmo ponto = 0", () => {
  const manaus = B.coordenada(indice, "Manaus", "AM"), belem = B.coordenada(indice, "BELÉM", "pa");
  assert.ok(manaus && belem, "centroides existem e casam sem acento/caixa");
  const d = B.distanciaKm(manaus, belem);
  assert.ok(d > 1250 && d < 1330, String(d));
  assert.equal(B.distanciaKm(manaus, manaus), 0);
});
test("base cobre os 27 estados e ~5570 municípios", () => {
  assert.ok(base.m.length >= 5570);
  assert.equal(new Set(base.m.map((l) => l[1])).size, 27);
});
test("origem do texto 'Cidade - UF' e sugestões sem acento", () => {
  assert.equal(B.origemDoTexto(indice, "Manaus - AM").uf, "AM");
  assert.equal(B.origemDoTexto(indice, "Cidade Que Nao Existe - AM"), null);
  assert.equal(B.origemDoTexto(indice, "Manaus").uf, "AM");
  assert.equal(B.origemDoTexto(indice, "Bom Jesus"), null, "nome repetido em vários estados exige a UF");
  assert.ok(B.sugerirCidades(indice, "sao pau").includes("São Paulo - SP"));
  assert.deepEqual(B.sugerirCidades(indice, "m"), []);
});
test("raio: 100 km de Manaus fica no AM; 600 km de São Paulo inclui RJ e MG", () => {
  assert.deepEqual(B.ufsNoRaio(indice, B.origemDoTexto(indice, "Manaus - AM"), 100), ["AM"]);
  const sp = B.ufsNoRaio(indice, B.origemDoTexto(indice, "São Paulo - SP"), 600);
  for (const u of ["SP", "RJ", "MG", "PR"]) assert.ok(sp.includes(u), u);
  assert.ok(!sp.includes("AM"));
});
test("dentroDoRaio: perto true, longe false, município desconhecido null", () => {
  const o = B.origemDoTexto(indice, "Campinas - SP");
  assert.equal(B.dentroDoRaio(indice, o, 50, "SÃO PAULO", "SP"), false);
  assert.equal(B.dentroDoRaio(indice, o, 120, "SÃO PAULO", "SP"), true);
  assert.equal(B.dentroDoRaio(indice, o, 50, "Manaus", "AM"), false);
  assert.equal(B.dentroDoRaio(indice, o, 50, "", "SP"), null);
});
test("regiões: 27 UFs sem repetição", () => {
  const todas = Object.values(B.REGIOES).flat();
  assert.equal(todas.length, 27);
  assert.equal(new Set(todas).size, 27);
});
test("exclusões: ignora acento e caixa, lista vazia não exclui", () => {
  assert.equal(B.textoExcluido("Aquisição de Veículos LEVES", "veiculo, obra"), true);
  assert.equal(B.textoExcluido("Material de limpeza", "veiculo, obra"), false);
  assert.equal(B.textoExcluido("qualquer", ""), false);
});
test("limparFiltro: só campos permitidos, limites e UF/raio inválidos descartados", () => {
  const f = B.limparFiltro({ palavrasRaw: " limpeza ", ufs: ["am", "xx1", "AM"], regiao: "Atlantida", raio: { municipio: "Manaus", uf: "am", km: 99999 }, cpf: "123", municipio: "Manaus" });
  assert.deepEqual(f, { palavrasRaw: "limpeza", ufs: ["AM"], municipio: "Manaus" });
  const g = B.limparFiltro({ palavrasRaw: "a", regiao: "Sul", raio: { municipio: "Manaus", uf: "am", km: 150.4 }, excluir: "obra" });
  assert.deepEqual(g.raio, { municipio: "Manaus", uf: "AM", km: 150 });
  assert.equal(g.regiao, "Sul");
  assert.equal(B.limparFiltro(null).palavrasRaw, "");
});
test("nome do filtro: espaços normalizados, vazio e longo recusados", () => {
  assert.equal(B.nomeValido("  Limpeza   AM "), "Limpeza AM");
  assert.equal(B.nomeValido("   "), null);
  assert.equal(B.nomeValido("x".repeat(61)), null);
});
test("descrição para a IA perde e-mail, telefone, CPF/CNPJ e links", () => {
  const t = B.limparDescricao("vendo limpeza, falar com joao@x.com ou (92) 99999-1234, CNPJ 11.222.333/0001-81 CPF 123.456.789-09 https://site.com/x www.site.com");
  assert.ok(!/@|\d{3}|http|www/.test(t), t);
  assert.ok(t.startsWith("vendo limpeza"));
  assert.equal(B.limparDescricao("a".repeat(500)).length, 300);
});
test("sugestão da IA: limpa, sem repetição, sem dado pessoal, com tetos", () => {
  const s = B.sanitizarSugestao({ palavras: ["Limpeza", "limpeza", "ab", "x@y.com", "detergente, extra", 5, null], variacoes: ["Limpezas", "LIMPEZA", "cnpj 12345678"], exclusoes: Array.from({ length: 20 }, (_, i) => `termo ${i}ab`) });
  assert.deepEqual(s.palavras, ["limpeza", "detergente extra"]);
  assert.deepEqual(s.variacoes, ["limpezas"]);
  assert.equal(s.exclusoes.length, 8);
  assert.deepEqual(B.sanitizarSugestao("lixo"), { palavras: [], variacoes: [], exclusoes: [] });
});
test("extrairJson aceita cerca de texto e recusa lixo", () => {
  assert.deepEqual(B.extrairJson('```json\n{"palavras":["a"]}\n```'), { palavras: ["a"] });
  assert.equal(B.extrairJson("sem json"), null);
  assert.equal(B.extrairJson("{quebrado"), null);
});
test("momento do aviso: hora de Brasília e antecedência em dias", () => {
  // prazo 20/11 17:00 BRT = 20:00Z; aviso 2 dias antes às 07h BRT = 18/11 10:00Z
  assert.equal(new Date(B.momentoDoAviso("2026-11-20T20:00:00Z", 2, 7)).toISOString(), "2026-11-18T10:00:00.000Z");
  assert.equal(new Date(B.momentoDoAviso("2026-11-20T20:00:00Z", 0, 8)).toISOString(), "2026-11-20T11:00:00.000Z");
  // prazo 01:00Z de 21/11 ainda é 20/11 em Brasília
  assert.equal(new Date(B.momentoDoAviso("2026-11-21T01:00:00Z", 1, 8)).toISOString(), "2026-11-19T11:00:00.000Z");
  assert.equal(B.momentoDoAviso("lixo", 1, 8), null);
});

test("prazoBrasilia: prazo do PNCP sem fuso é Brasília, em qualquer fuso do navegador", () => {
  assert.equal(B.prazoBrasilia("2026-11-21T00:30:00").toISOString(), "2026-11-21T03:30:00.000Z");
  assert.equal(B.prazoBrasilia("2026-11-21 00:30").toISOString(), "2026-11-21T03:30:00.000Z");
  assert.equal(B.prazoBrasilia("2026-11-21T03:30:00+00:00").toISOString(), "2026-11-21T03:30:00.000Z");
  // 00:30 de 21/11 em Brasília: aviso no dia 21, não no 20.
  assert.equal(new Date(B.momentoDoAviso("2026-11-21T00:30:00", 0, 8)).toISOString(), "2026-11-21T11:00:00.000Z");
});

test("limparFiltro guarda os campos da busca v2 e só aceita true nas chaves", () => {
  const f = B.limparFiltro({ palavrasRaw: "café", limitar: "torrado", modalidade: "pregao", portal: "BLL", periodoPor: "abertura", mePp: true, excluirSrp: "sim", jornal: true });
  assert.deepEqual(f, { palavrasRaw: "café", modalidade: "pregao", portal: "BLL", limitar: "torrado", periodoPor: "abertura", mePp: true, jornal: true });
  assert.equal(B.limparFiltro({ palavrasRaw: "x", periodoPor: "outro" }).periodoPor, undefined);
});
test("ufsParaRestaurar: busca com raio não volta com os estados do raio marcados no campo UF", () => {
  // Regressão: o filtro salvo trazia em ufs os estados alcançados pelo raio e o campo reabria com todos marcados.
  assert.deepEqual(B.ufsParaRestaurar({ ufs: ["DF", "GO", "MG"], raio: { municipio: "Brasília", uf: "DF", km: 200 } }), []);
  assert.deepEqual(B.ufsParaRestaurar({ ufs: ["AM", "PA"], palavrasRaw: "x" }), ["AM", "PA"]);
  assert.deepEqual(B.ufsParaRestaurar({ uf: "AM" }), ["AM"], "filtro antigo com uma UF só");
  assert.deepEqual(B.ufsParaRestaurar({ palavrasRaw: "x" }), []);
  assert.deepEqual(B.ufsParaRestaurar(null), []);
});
test("resumoUfs: campo UF fechado mostra Todos, até 2 siglas ou 'AM, PA +2'", () => {
  assert.equal(B.resumoUfs([]), "Todos os estados");
  assert.equal(B.resumoUfs(undefined), "Todos os estados");
  assert.equal(B.resumoUfs(["AM"]), "AM");
  assert.equal(B.resumoUfs(["AM", "PA"]), "AM, PA");
  assert.equal(B.resumoUfs(["AM", "PA", "RR", "AC"]), "AM, PA +2");
  assert.equal(B.resumoUfs(Array.from({ length: 27 }, (_, i) => `U${i}`)), "Todos os estados");
});

test("extrasDoBoletim: grava excluir/limitar com termos inteiros e omite campo vazio", () => {
  assert.deepEqual(B.extrasDoBoletim(" obra ; veículo,\n reforma predial ", " papel sulfite, A4 "), { excluir: "obra, veículo, reforma predial", limitar: "papel sulfite, A4" });
  assert.deepEqual(B.extrasDoBoletim("", "  , "), {});
  assert.deepEqual(B.extrasDoBoletim(undefined, null), {});
});

test("passaNoBoletim: tira o que tem palavra excluída e exige todas as de 'precisa ter'", () => {
  const f = { excluir: "obra, veículo", limitar: "papel, A4" };
  assert.equal(B.passaNoBoletim("Aquisição de papel A4 para a Secretaria", f), true);
  assert.equal(B.passaNoBoletim("Aquisição de papel A4 e VEICULO", f), false, "sem acento e maiúscula também exclui");
  assert.equal(B.passaNoBoletim("Aquisição de papel ofício", f), false, "falta A4");
  assert.equal(B.passaNoBoletim("Qualquer objeto", {}), true);
  assert.equal(B.passaNoBoletim("Qualquer objeto", null), true);
});

// Auditoria 27/12: pedaço de palavra excluía demais ("ar" em "hospitalar") e o plural não excluía o singular.
test("textoExcluido e passaNoBoletim: palavra inteira com plural (regra do CasarTermos)", () => {
  assert.equal(B.textoExcluido("Material hospitalar", "ar"), false);
  assert.equal(B.textoExcluido("Aquisição de ar condicionado", "ar"), true);
  assert.equal(B.textoExcluido("Aquisição de pneu aro 15", "pneus"), true);
  assert.equal(B.textoExcluido("Serviço de manobra", "obra"), false);
  // Regra do dono: palavra inteira. "mão de obra" tem a palavra "obra", então excluir "obra" tira também.
  assert.equal(B.textoExcluido("Contratação de mão de obra", "obra"), true);
  assert.equal(B.passaNoBoletim("Aquisição de pneu aro 15", { limitar: "pneus" }), true, "limitar aceita o plural");
  assert.equal(B.passaNoBoletim("Aquisição de pneu aro 15", { limitar: "de" }), true, "termo sem palavra útil não é exigido");
});
