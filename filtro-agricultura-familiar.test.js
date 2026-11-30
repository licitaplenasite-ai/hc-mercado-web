// Chamada pública da agricultura familiar (PNAE/PAA) e credenciamento de fornecedores não podem sumir nos robôs dos
// diários (filtro de fomento/OSC) e o filtro pronto tem de achá-los sem pegar compra comum. Textos no formato real
// dos avisos (modelo FNDE/Resolução CD/FNDE 06/2020 e objetos do PNCP de 30/11/2026).
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("./filtro-agricultura-familiar");
const ext = require("./scripts/fontes/diario_extracao");
const T = require("./scripts/fontes/avisos_texto");
const { limparFiltro } = require("./busca-avancada");

const PNAE = "AVISO DE CHAMADA PÚBLICA Nº 001/2027. A Prefeitura Municipal de Parintins, por meio da Secretaria Municipal de Educação, torna público que realizará Chamada Pública para aquisição de gêneros alimentícios da Agricultura Familiar e do Empreendedor Familiar Rural ou suas organizações, destinados ao Programa Nacional de Alimentação Escolar – PNAE, conforme Lei nº 11.947/2009 e Resolução CD/FNDE nº 06/2020. Grupos formais (cooperativas e associações sem fins lucrativos), grupos informais e fornecedores individuais deverão apresentar a documentação de habilitação e o Projeto de Venda até 15/02/2027. Seleção de projetos de venda conforme art. 35.";
const PNCP_URUCURITUBA = "Credenciamento de agricultores para Aquisição de frutas e verduras provenientes da agricultura familiar";
const CREDENCIAMENTO_ALIMENTO = "CHAMAMENTO PÚBLICO PARA CREDENCIAMENTO de fornecedores de hortifrutigranjeiros para a merenda escolar";

test("filtro pronto acha PNAE, PAA e credenciamento de alimento; ignora compra comum", () => {
  for (const t of [PNAE, PNCP_URUCURITUBA, CREDENCIAMENTO_ALIMENTO, "Aquisição de alimentos do Programa de Aquisição de Alimentos – PAA, modalidade Compra com Doação Simultânea", "Exige DAP/CAF ativa"]) assert.ok(F.casa(t), t);
  for (const t of ["Credenciamento de clínicas para exames de imagem", "Pregão eletrônico para aquisição de gêneros alimentícios", "Chamada pública para seleção de artistas", "Fertilizante fosfato diamônico (DAP)", ""]) assert.ok(!F.casa(t), t);
  // O filtro pronto passa pela mesma limpeza dos filtros salvos.
  assert.equal(limparFiltro(F.FILTRO).palavrasRaw, F.FILTRO.palavrasRaw);
});

test("diário do AM: chamada pública PNAE não é fomento/OSC e o título vira chamamento", () => {
  assert.equal(ext.ehFomento("chamamento", PNAE), false);
  assert.equal(ext.classificar("CHAMADA PÚBLICA Nº 001/2027"), "chamamento");
  assert.equal(ext.classificar("AVISO DE CHAMADA PÚBLICA Nº 01/2027 - PNAE"), "chamamento");
  assert.equal(ext.classificar("INEXIGIBILIDADE Nº 005/2027 - CHAMAMENTO PÚBLICO PARA CREDENCIAMENTO"), "chamamento");
  assert.equal(ext.classificar("AVISO DE INEXIGIBILIDADE - CREDENCIAMENTO Nº 3/2027"), "credenciamento");
  assert.equal(ext.classificar("DISPENSA DE LICITAÇÃO - CHAMADA PÚBLICA Nº 2/2027"), "chamamento");
  // Ratificação e extrato continuam encerrando o processo; inexigibilidade comum segue fora.
  assert.equal(ext.classificar("EXTRATO DE INEXIGIBILIDADE - CREDENCIAMENTO"), "resultado");
  assert.equal(ext.classificar("RATIFICAÇÃO DE INEXIGIBILIDADE"), "resultado");
  assert.equal(ext.classificar("AVISO DE INEXIGIBILIDADE Nº 4/2027"), "inexigibilidade");
  // Fomento cultural e MROSC continuam fora.
  assert.ok(ext.ehFomento("chamamento", "Chamamento Público com recursos da Política Nacional Aldir Blanc"));
  assert.ok(ext.ehFomento("chamamento", "Chamamento para celebrar termo de colaboração com organizações da sociedade civil, Lei nº 13.019/2014"));
});

test("DOU e Querido Diário: chamada pública PNAE e credenciamento com inexigibilidade são oportunidade", () => {
  assert.equal(T.ehFomentoAviso(PNAE), false);
  assert.equal(T.classificar("AVISO DE CHAMADA PÚBLICA Nº 1/2027", PNAE), "oportunidade");
  assert.equal(T.classificar("AVISO DE INEXIGIBILIDADE - CHAMAMENTO PÚBLICO Nº 3/2027", CREDENCIAMENTO_ALIMENTO), "oportunidade");
  assert.equal(T.tipoDoTrecho("AVISO DE CHAMAMENTO PÚBLICO - INEXIGIBILIDADE Nº 003/2027 - CREDENCIAMENTO"), "oportunidade");
  assert.equal(T.classificar("EXTRATO DE INEXIGIBILIDADE - CREDENCIAMENTO", ""), "ignorar");
  assert.equal(T.classificar("AVISO DE INEXIGIBILIDADE", "contratação de show"), "ignorar");
  assert.equal(T.classificar("AVISO DE CHAMAMENTO PÚBLICO", "seleção de projetos culturais da Lei Aldir Blanc"), "ignorar");
});
