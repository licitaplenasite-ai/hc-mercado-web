// Regressão 23/11: o link "Acessar o boletim" ficava em "Carregando a edição..." e às vezes caía em "Não foi possível
// carregar esta edição agora". A edição buscava oportunidades_abertas por numero_controle_pncp, coluna sem índice:
// varria a tabela inteira a cada bloco de 80. A chave primária é o próprio numeroControlePNCP.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const inicio = html.indexOf("    async function carregarHistoricoDasEdicoes(");
const fim = html.indexOf("    async function carregarEdicoes(", inicio);

test("o histórico das edições do boletim busca as oportunidades pela chave primária", () => {
  assert.ok(inicio > 0 && fim > inicio);
  const corpo = html.slice(inicio, fim);
  assert.match(corpo, /from\("oportunidades_abertas"\)\.select\("dado"\)\.in\("chave",/);
  assert.doesNotMatch(corpo, /\.in\("numero_controle_pncp"/);
});

test("a chave das oportunidades continua sendo o numeroControlePNCP", () => {
  const robo = fs.readFileSync(require.resolve("./scripts/atualizar_dados.js"), "utf8");
  assert.match(robo, /function chaveOportunidade\(r\) \{\n\s+return r\.numeroControlePNCP \|\|/);
});

// Dono, 14/12: a tela "Edições do boletim" (chips de datas, "Voltar ao boletim de hoje", lista com "Vence em") saiu.
test("não existe mais a tela de edições: a navegação do boletim é só pelo calendário", () => {
  assert.doesNotMatch(html, /id="bol-edicao-hoje"|>Voltar ao boletim de hoje</);
  assert.doesNotMatch(html, /<h3[^>]*>Edições do boletim<\/h3>/);
  assert.match(html, /function desenharEdicoes\(\) \{\s+alvoEdicoes\.hidden = true;\s+\}/);
});

// Regressão 19/12: conta nova recebe o 1º e-mail pelo segmento do cadastro, sem filtro salvo, e o link caía numa tela sem edital.
test("sem filtro salvo, o boletim mostra as edições já enviadas antes de pedir o filtro", () => {
  const corpo = html.slice(html.indexOf("async function gerarBoletim("));
  const comEdicoes = corpo.indexOf("if (!palavras.length && !(window.__filtrosBoletimOutras || []).length && (window.__bolEdicoesLista || []).length)");
  const vazio = corpo.indexOf("if (!palavras.length) {");
  assert.ok(comEdicoes > 0 && comEdicoes < vazio);
  assert.match(corpo.slice(comEdicoes, vazio), /renderizarBoletimComCalendario\(\[\], ""\);\s+return;/);
});
