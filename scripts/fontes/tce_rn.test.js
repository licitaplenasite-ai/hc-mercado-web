const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const rn = require("./tce_rn");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "tce_rn");
const LISTA = JSON.parse(fs.readFileSync(path.join(FIX, "lista-recorte.json"), "utf8"));
const DETALHE = JSON.parse(fs.readFileSync(path.join(FIX, "detalhe-1-185840.json"), "utf8"));
const HOJE = "2026-12-26";

test("TCE-RN: lista fica só com a janela de publicação (fora: 2016 e datas digitadas no futuro)", () => {
  const itens = rn.filtrarLista(LISTA, "Pregão Eletrônico", HOJE);
  assert.ok(itens.length > 0);
  assert.ok(itens.every((i) => i.publicacao >= "2026-11-11" && i.publicacao <= "2027-01-10T23"));
  assert.ok(!itens.some((i) => /^2027-09/.test(i.publicacao)));
  const i = itens.find((x) => x.idExterno === "185840");
  assert.equal(i.numero, "22");
  assert.equal(i.ano, 2026);
  assert.equal(i.orgao.nome, "FUNDO DE SAÚDE DE MOSSORÓ");
  assert.throws(() => rn.filtrarLista({ erro: 1 }, "x", HOJE), /API mudou/);
});

test("TCE-RN: detalhe dá prazo, edital https sem espaço e fecha pela data da sessão", () => {
  const { resumo, anexos } = rn.resumoDoDetalhe(DETALHE);
  assert.equal(resumo.encerramento, "2026-12-10T09:00:00");
  assert.equal(resumo.modalidade, "SRP - Pregão Eletrônico");
  assert.equal(resumo.srp, true);
  assert.equal(resumo.fechado, false);
  assert.match(resumo.linkEdital, /^https:\/\/siaiconsultas\.tce\.rn\.gov\.br\/downloadanexoportalgestor\/\S+\.pdf$/);
  assert.ok(anexos.length >= 3 && anexos.every((a) => /^https:\/\/\S+$/.test(a.url)));
  const [item] = rn.filtrarLista(LISTA, "Pregão Eletrônico", HOJE).filter((x) => x.idExterno === "185840");
  assert.equal(rn.aplicarResumo(item, resumo, HOJE).aberto, false);
  assert.equal(rn.aplicarResumo(item, resumo, "2026-12-10").aberto, true);
  assert.equal(rn.aplicarResumo(item, { ...resumo, fechado: true }, "2026-12-10").aberto, false);
  const linha = paraLinha(rn.FONTE, rn.aplicarResumo(item, resumo, "2026-12-10"));
  assert.equal(linha.chave, "fonte:tce_rn:185840");
  assert.equal(linha.dado.link, resumo.linkEdital);
  assert.equal(rn.dataHora("31/02/2026x", "09:00"), null);
});

test("TCE-RN: listar() lê detalhe só do que falta na memória e deixa fora o que não leu", async () => {
  const pedidas = [];
  const clienteLista = { json: async (url) => (pedidas.push(url), /Modalidade\w*=9$/.test(url) ? LISTA : []) };
  const cliente = { json: async (url) => (pedidas.push(url), { ...DETALHE, processamentoView: { ...DETALHE.processamentoView, dataAberturaRecebimento: "05/01/2027" } }) };
  const janela = rn.filtrarLista(LISTA, "Pregão Eletrônico", HOJE);
  const conhecido = janela[0];
  const memoria = { [conhecido.idExterno]: { encerramento: "2026-12-01T09:00:00", linkEdital: null, versao: conhecido.versao } };
  const itens = await rn.listar({ cliente, clienteLista, hojeIso: HOJE, linhasPncp: null, memoria, pausaMs: 0 });
  assert.equal(pedidas.filter((u) => /IdModalidade/.test(u)).length, Object.keys(rn.MODALIDADES).length);
  const detalhes = pedidas.filter((u) => /Anexo38Edital\/1\//.test(u));
  assert.equal(detalhes.length, janela.length - 1);
  assert.ok(!detalhes.some((u) => u.endsWith(`/${conhecido.idExterno}`)));
  assert.equal(itens.find((i) => i.idExterno === conhecido.idExterno).aberto, false);
  assert.ok(itens.filter((i) => i.idExterno !== conhecido.idExterno).every((i) => i.aberto && i.encerramento === "2027-01-05T09:00:00"));
  // Detalhe que falha: o edital fica fora nesta rodada (sem prazo não vai ao painel).
  let tentativas = 0;
  const quebrado = { json: async () => { tentativas += 1; throw new Error("HTTP 500"); } };
  const semDetalhe = await rn.listar({ cliente: quebrado, clienteLista, hojeIso: HOJE, linhasPncp: null, memoria: {}, pausaMs: 0 });
  assert.ok(semDetalhe.every((i) => !i.aberto));
  assert.equal(tentativas, 3);
});
