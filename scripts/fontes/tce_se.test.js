const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const se = require("./tce_se");
const { paraLinha } = require("./comum");
const { municipioDoNome } = require("./tc_pncp");

const HTML = fs.readFileSync(path.join(__dirname, "..", "fixtures", "fontes", "tce_se", "editais-20261226.html"), "utf8");

test("TCE-SE: relatório vira 108 editais com unidade gestora, datas e link https do edital", () => {
  const linhas = se.lerListagem(HTML);
  assert.equal(linhas.length, 108);
  assert.equal(new Set(linhas.map((l) => l.id)).size, 108);
  assert.deepEqual({ ...linhas[1], objeto: linhas[1].objeto.slice(0, 39) }, {
    id: "145490", unidade: "CAMARA MUNICIPAL DE SIRIRI", numero: "1/2026", modalidade: "CONCORRÊNCIA PÚBLICA",
    objeto: "Contratação de empresa especializada na", publicacao: "2026-10-30T00:00:00", sessao: "2026-12-28T00:00:00",
  });
  assert.ok(linhas.every((l) => l.unidade && l.publicacao && l.sessao));
  assert.throws(() => se.lerListagem("<html>outra coisa</html>"), /estrutura mudou/);
});

test("TCE-SE: aberto pela sessão inaugural; chave fonte:tce_se:<id> e link do PDF", () => {
  const [l] = se.lerListagem(HTML).filter((x) => x.id === "145490");
  assert.equal(se.itemDaLinha(l, "2026-12-28").aberto, true);
  assert.equal(se.itemDaLinha(l, "2026-12-29").aberto, false);
  const linha = paraLinha(se.FONTE, se.itemDaLinha(l, "2026-12-26"));
  assert.equal(linha.chave, "fonte:tce_se:145490");
  assert.equal(linha.dado.link, "https://www.tce.se.gov.br/ReportsViewPDF/ViewLicitacao.aspx?id=145490");
  assert.equal(linha.dado.anoCompra, 2026);
  assert.equal(linha.encerramento, "2026-12-28");
});

test("TCE-SE: listar() tira o que já está no PNCP (mesmo município, número e objeto)", async () => {
  const cliente = { texto: async () => HTML };
  const [l] = se.lerListagem(HTML).filter((x) => x.id === "145490");
  const pncp = [{ municipio: "Siriri", numero: "1", ano: "2026", objeto: l.objeto }];
  const itens = await se.listar({ cliente, hojeIso: "2026-12-26", linhasPncp: pncp });
  const siriri = itens.find((i) => i.idExterno === "145490");
  assert.equal(siriri.aberto, false);
  assert.equal(siriri.duplicadoPncp, true);
  assert.equal(siriri.orgao.municipio, "Siriri");
  assert.equal(itens.filter((i) => i.duplicadoPncp).length, 1);
  assert.equal((await se.listar({ cliente, hojeIso: "2026-12-26", linhasPncp: null })).length, 108);
});

test("tc_pncp: município pelo fim do nome, o mais longo ganha", () => {
  assert.equal(municipioDoNome("PREFEITURA MUNICIPAL DE NOSSA SENHORA DA GLORIA", ["Glória", "Nossa Senhora da Glória"]), "Nossa Senhora da Glória");
  assert.equal(municipioDoNome("FUNDO DE SAÚDE DE MOSSORÓ", ["Mossoró", "Natal"]), "Mossoró");
  assert.equal(municipioDoNome("COMPANHIA DE ÁGUAS E ESGOTOS DO RN", ["Natal"]), "");
});
