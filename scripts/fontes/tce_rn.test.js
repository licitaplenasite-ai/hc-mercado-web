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

test("TCE-RN: memória junta a antiga (na janela) com a lida agora; rodada parcial não apaga", () => {
  const antiga = { a: { encerramento: "2026-12-30", publicacao: "2026-12-20T10:00:00" }, velho: { encerramento: "2026-10-01", publicacao: "2026-09-01T10:00:00" } };
  const m = rn.juntarMemoria(antiga, { b: { encerramento: "2027-01-05", publicacao: "2026-12-24" } }, HOJE);
  assert.deepEqual(Object.keys(m).sort(), ["a", "b"]);
});

test("TCE-RN: detalhe sem data não vai à memória; 10 lidos sem data é erro; sessão perto de hoje é relida", async () => {
  const itens = Array.from({ length: 10 }, (_, i) => ({ idExterno: String(i), aberto: true, objeto: "x", publicacao: "2026-12-20", versao: "v", orgao: { nome: "X", uf: "RN" } }));
  const semData = { json: async () => ({ ...DETALHE, processamentoView: {} }) };
  const base = { memoria: {}, tempoRestanteMs: () => Infinity, pausaMs: 0, hojeIso: HOJE };
  await assert.rejects(rn.completarComDetalhes(itens, { ...base, cliente: semData }), /nenhum com data/);
  const poucos = await rn.completarComDetalhes(itens.slice(0, 2), { ...base, cliente: semData });
  assert.deepEqual(poucos.memoria, {});
  assert.ok(poucos.itens.every((i) => !i.aberto));
  // Sessão amanhã na memória: relê e pega a remarcação; se a releitura falhar, vale a memória.
  const memoria = { 0: { encerramento: "2026-12-27T09:00:00", versao: "v", publicacao: "2026-12-20" } };
  const remarcado = { json: async () => ({ ...DETALHE, processamentoView: { dataAberturaRecebimento: "08/01/2027" } }) };
  const r = await rn.completarComDetalhes(itens.slice(0, 1), { ...base, memoria, cliente: remarcado });
  assert.equal(r.itens[0].encerramento, "2027-01-08");
  assert.equal(r.memoria[0].encerramento, "2027-01-08");
  const caiu = await rn.completarComDetalhes(itens.slice(0, 1), { ...base, memoria, cliente: { json: async () => { throw new Error("HTTP 500"); } } });
  assert.equal(caiu.itens[0].encerramento, "2026-12-27T09:00:00");
  assert.ok(caiu.itens[0].aberto);
});

test("TCE-RN: link com % solto vira null; data sem hora fica só data", () => {
  assert.equal(rn.urlArquivo("https://x/a%zz.pdf"), null);
  assert.equal(rn.urlArquivo("https://x/a b.pdf"), "https://x/a%20b.pdf");
  assert.equal(rn.dataHora("10/12/2026", ""), "2026-12-10");
});

test("TCE-RN: lista que falha não derruba as outras; todas sem resposta de rede = erro com o motivo (bloqueio de IP)", async () => {
  const cliente = { json: async () => { throw new Error("não devia ler detalhe"); } };
  const rede = Object.assign(new Error("fetch failed (UND_ERR_CONNECT_TIMEOUT) em https://siaiconsultas.tce.rn.gov.br/x"), { rede: true });
  const parcial = { json: async (url) => { if (/Modalidade\w*=9$/.test(url)) return LISTA; throw rede; } };
  const itens = await rn.listar({ cliente, clienteLista: parcial, hojeIso: HOJE, linhasPncp: null, memoria: {}, pausaMs: 0 });
  assert.ok(itens.length > 0, "a modalidade que respondeu entra");
  const caido = { json: async () => { throw rede; } };
  await assert.rejects(rn.listar({ cliente, clienteLista: caido, hojeIso: HOJE, linhasPncp: null, memoria: {}, pausaMs: 0 }), /não respondeu ao robô \(fetch failed \(UND_ERR_CONNECT_TIMEOUT\).*bloqueio de IP de datacenter/);
  const http = { json: async () => { throw new Error("HTTP 500 em x"); } };
  await assert.rejects(rn.listar({ cliente, clienteLista: http, hojeIso: HOJE, linhasPncp: null, memoria: {}, pausaMs: 0 }), /nenhuma lista de editais respondeu \(HTTP 500 em x\)/);
});
