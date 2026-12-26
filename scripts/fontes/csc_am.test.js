// Adaptador do CSC/AM lendo a página real de licitações salva em 26/12/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const csc = require("./csc_am");
const { paraLinha } = require("./comum");
const { coletarFonte } = require("../coletar_fontes_extras");

const html = fs.readFileSync(path.join(__dirname, "..", "fixtures", "fontes", "csc_am", "licitacao.html"), "utf8");

test("CSC/AM: lista com número, modalidade, publicação, objeto e pasta do edital", async () => {
  const pedidos = [];
  const itens = await csc.listar({ cliente: { texto: async (url) => { pedidos.push(url); return html; } }, linhasPncp: null });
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
  await assert.rejects(csc.listar({ cliente: { texto: async () => "<html></html>" }, linhasPncp: null }), /CSC\/AM: a página de licitações veio sem concorrências/);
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

// Linha do PNCP no formato que linhasPncpEstaduaisAm() lê (SECOM publica com o próprio CNPJ, não o do CSC).
const SECOM = { municipio: "MANAUS", numero: "2", ano: "2026", objeto: "Serviço de Publicidade prestados por intermédio de Agência de Propaganda para as autarquias" };

test("CSC/AM: concorrência já no PNCP (órgão estadual do AM, mesmo número, ano e objeto) sai como fechada", async () => {
  const cliente = { texto: async () => html };
  const com = await csc.listar({ cliente, hojeIso: "2026-02-20", linhasPncp: [SECOM] });
  assert.equal(com[0].aberto, false);
  assert.equal(com[0].duplicadoPncp, true);
  assert.equal(com.filter((i) => i.duplicadoPncp).length, 1);
  const outroObjeto = await csc.listar({ cliente, hojeIso: "2026-02-20", linhasPncp: [{ ...SECOM, objeto: "Aquisição de medicamentos hospitalares diversos" }] });
  assert.equal(outroObjeto[0].aberto, true, "o número sozinho não basta");
});

test("CSC/AM: técnica e preço fica ~50 dias sem prazo; menor preço ~15; o robô respeita a janela do item", async (t) => {
  const itens = csc.itensDaPagina(html);
  assert.equal(itens[0].janelaSemPrazoDias, 50);
  assert.equal(csc.itensDaPagina(html.replace(/TIPO TÉCNICA E PREÇO/g, "MENOR PREÇO"))[0].janelaSemPrazoDias, 15);
  const haDias = (n) => new Date(Date.now() - 3 * 3600000 - n * 86400000).toISOString().slice(0, 10) + "T00:00:00";
  const base = { ...itens[0], encerramento: null };
  const lista = [
    { ...base, idExterno: "TEC-40", publicacao: haDias(40), janelaSemPrazoDias: 50 },
    { ...base, idExterno: "MENOR-20", publicacao: haDias(20), janelaSemPrazoDias: 15 },
    { ...base, idExterno: "SEM-20", publicacao: haDias(20), janelaSemPrazoDias: undefined },
  ];
  t.mock.method(console, "log", () => {});
  const r = await coletarFonte({ FONTE: csc.FONTE, ORGAO: csc.ORGAO, listar: async () => lista, detalhe: async (i) => i }, { simular: true, desdeIso: "2026-01-01", cliente: {} });
  assert.deepEqual(r.linhas.map((l) => l.chave).sort(), ["fonte:csc_am:SEM-20", "fonte:csc_am:TEC-40"]);
});

test("CSC/AM: sem concorrência dentro do prazo, o log diz que 0 abertas é esperado (sem reprovar)", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const itens = await csc.listar({ cliente: { texto: async () => html }, hojeIso: "2026-12-26", linhasPncp: null });
  assert.equal(itens.length, 10);
  assert.match(log.mock.calls.map((c) => c.arguments[0]).join("\n"), /\[csc_am\] Nenhuma concorrência dentro do prazo mínimo de propostas \(a mais nova é de 2026-02-12\); 0 abertas é esperado/);
  log.mock.resetCalls();
  await csc.listar({ cliente: { texto: async () => html }, hojeIso: "2026-03-01", linhasPncp: null });
  assert.equal(log.mock.callCount(), 0);
});
