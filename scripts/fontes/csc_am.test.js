// Adaptador do CSC/AM lendo a página real de licitações salva em 26/12/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const csc = require("./csc_am");
const { paraLinha } = require("./comum");

const html = fs.readFileSync(path.join(__dirname, "..", "fixtures", "fontes", "csc_am", "licitacao.html"), "utf8");

test("CSC/AM: lista com número, modalidade, publicação, objeto e pasta do edital", async () => {
  const pedidos = [];
  const itens = await csc.listar({ cliente: { texto: async (url) => { pedidos.push(url); return html; } } });
  assert.deepEqual(pedidos, ["https://www.csc.am.gov.br/site/licitacao"]);
  assert.equal(itens.length, 10);
  const [cc002] = itens;
  assert.equal(cc002.idExterno, "CC-002/2026");
  assert.deepEqual([cc002.modalidade, cc002.numero, cc002.ano, cc002.processo], ["Concorrência - Presencial", "002", 2026, "CC 002/2026"]);
  assert.equal(cc002.publicacao, "2026-02-12T00:00:00");
  assert.equal(cc002.encerramento, null);
  assert.match(cc002.objeto, /^CONTRATAÇÃO, TIPO TÉCNICA E PREÇO .*SECOM$/);
  assert.match(cc002.linkEdital, /^https:\/\/drive\.google\.com\/drive\/folders\//);
  const presencial = itens.find((i) => i.processo === "CONCORRÊNCIA PRESENCIAL 002/2024");
  assert.equal(presencial.idExterno, "CONCORRÊNCIA-PRESENCIAL-002/2024");
  assert.equal(presencial.modalidade, "Concorrência - Presencial");
});

test("CSC/AM: número com ano de 2 ou 4 dígitos; texto sem número é ignorado", () => {
  assert.deepEqual(csc.numeroDoProcesso("TP 005/23"), { sigla: "TP", numero: "005", ano: 2023 });
  assert.deepEqual(csc.numeroDoProcesso("CC 017/2025"), { sigla: "CC", numero: "017", ano: 2025 });
  assert.equal(csc.numeroDoProcesso("Edital"), null);
  assert.equal(csc.itensDaPagina('<div class="lic-item"><span class="lic-num">sem número</span></div>').length, 0);
});

test("CSC/AM: página sem concorrências é estrutura mudada", async () => {
  await assert.rejects(csc.listar({ cliente: { texto: async () => "<html></html>" } }), /CSC\/AM: a página de licitações veio sem concorrências/);
});

test("CSC/AM: vira linha com chave fonte:csc_am e link https", () => {
  const [item] = csc.itensDaPagina(html);
  const linha = paraLinha(csc.FONTE, item);
  assert.equal(linha.chave, "fonte:csc_am:CC-002/2026");
  assert.equal(linha.publicacao, "2026-02-12");
  assert.match(linha.dado.link, /^https:\/\//);
  assert.equal(linha.dado.linkSistemaOrigem, "https://www.csc.am.gov.br/site/licitacao");
  assert.equal(csc.anexos(item).length, 1);
});
