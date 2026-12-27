const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { consolidarEmpresas } = require("./coletar_empresas");

// Regressão 27/12: data/empresas.json não voltava entre rodadas e o enriquecimento recomeçava do zero
// ("58797 de 58797 precisam"). Com a base restaurada, o enriquecimento fica e a contagem não dobra.
test("base restaurada mantém enriquecimento e recontagem não soma por cima", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "empresas-"));
  const cnpj = "11222333000181", fora = "99888777000166";
  fs.writeFileSync(path.join(dir, "empresas.json"), JSON.stringify({ registros: [
    { cnpj, quantidadeContratos: 2, valorTotalContratado: 300, enriquecimento: { enriquecidoEm: "2026-12-01T00:00:00Z" }, sicaf: { x: 1 } },
    { cnpj: fora, quantidadeContratos: 5, valorTotalContratado: 50, enriquecimento: { enriquecidoEm: "2026-11-01T00:00:00Z" } },
  ] }));
  fs.writeFileSync(path.join(dir, "contratos_recentes.json"), JSON.stringify({ registros: [
    { cnpjFornecedor: "11.222.333/0001-81", valor: 100, dataAssinatura: "2026-12-10" },
    { cnpjFornecedor: cnpj, valor: 200, dataAssinatura: "2026-12-11" },
  ] }));
  for (let rodada = 0; rodada < 2; rodada++) {
    const saida = await consolidarEmpresas(dir);
    fs.writeFileSync(path.join(dir, "empresas.json"), JSON.stringify(saida));
  }
  const { registros } = JSON.parse(fs.readFileSync(path.join(dir, "empresas.json"), "utf8"));
  const a = registros.find((r) => r.cnpj === cnpj), b = registros.find((r) => r.cnpj === fora);
  assert.equal(a.quantidadeContratos, 2);
  assert.equal(a.valorTotalContratado, 300);
  assert.equal(a.enriquecimento.enriquecidoEm, "2026-12-01T00:00:00Z");
  assert.deepEqual(a.sicaf, { x: 1 });
  assert.equal(b.quantidadeContratos, 5, "fora da janela mantém a última contagem");
  assert.ok(b.enriquecimento);
});
