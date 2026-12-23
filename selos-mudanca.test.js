const assert = require("node:assert/strict");
const test = require("node:test");
const S = require("./selos-mudanca.js");

const AGORA = Date.parse("2026-12-23T12:00:00Z");
const rotulos = (edital, monitor, agora = AGORA) => S.selosDoEdital(edital, monitor, agora).map((s) => s.rotulo);
const mud = (tipo, detalhe, ocorrido_em = "2026-12-20T13:00:00.000Z") => ({ tipo, detalhe, ocorrido_em, detectado_em: ocorrido_em });

test("sem mudança conhecida: nenhum selo", () => {
  assert.deepEqual(rotulos({ situacaoCompraNome: "Divulgada no PNCP", publicacao: "2026-12-10T09:00:00" }, null), []);
  assert.deepEqual(rotulos({}, { situacao: "Divulgada no PNCP", mudancas: [] }), []);
  // Atualização no mesmo dia da publicação não é retificação.
  assert.deepEqual(rotulos({ publicacao: "2026-12-10T09:00:00", dataAtualizacao: "2026-12-10T18:00:00" }, null), []);
  // Mensagem de chat e resultado não contam como alteração do edital.
  assert.deepEqual(rotulos({}, { mudancas: [mud("chat", {}), mud("resultado", {})] }), []);
});

test("SUSPENSA pela situação do PNCP; a do monitor vence a do robô", () => {
  assert.deepEqual(rotulos({ situacaoCompraNome: "Suspensa" }, null), ["SUSPENSA"]);
  assert.deepEqual(rotulos({ situacaoCompraNome: "Divulgada no PNCP" }, { situacao: "Suspensa", verificado_em: "2026-12-20T10:00:00Z", mudancas: [] }), ["SUSPENSA"]);
  assert.deepEqual(rotulos({ situacaoCompraNome: "Revogada" }, null), ["REVOGADA"]);
  assert.equal(S.selosDoEdital({ situacaoCompraNome: "Suspensa" }, null)[0].tipo, "parada");
});

test("monitor parado (processo arquivado) não prende SUSPENSA: vale a situação mais nova do robô", () => {
  const monitor = { situacao: "Suspensa", verificado_em: "2026-12-05T10:00:00Z", mudancas: [] };
  const edital = { situacaoCompraNome: "Divulgada no PNCP", publicacao: "2026-12-01T09:00:00", dataAtualizacao: "2026-12-10T08:00:00" };
  assert.deepEqual(rotulos(edital, monitor), ["ATUALIZADA EM 10/12"]);
  // Monitor verificado depois da atualização do robô: vale o monitor.
  assert.deepEqual(rotulos(edital, { ...monitor, verificado_em: "2026-12-11T10:00:00Z" }), ["SUSPENSA", "ATUALIZADA EM 10/12"]);
  // Sem verificado_em o monitor não decide a situação.
  assert.deepEqual(rotulos({ situacaoCompraNome: "Divulgada no PNCP" }, { situacao: "Suspensa", mudancas: [] }), []);
});

test("REABERTA: saiu de suspensa e voltou a correr", () => {
  const m = [mud("situacao", { de: "Suspensa", para: "Divulgada no PNCP" })];
  assert.deepEqual(rotulos({}, { situacao: "Divulgada no PNCP", mudancas: m }), ["REABERTA", "ATUALIZADA EM 20/12"]);
  // Suspensa de novo depois: vale a situação atual.
  assert.deepEqual(rotulos({}, { situacao: "Suspensa", verificado_em: "2026-12-21T10:00:00Z", mudancas: m }), ["SUSPENSA", "ATUALIZADA EM 20/12"]);
  // Mais de 15 dias depois da reabertura: só "Atualizada em".
  assert.deepEqual(rotulos({}, { mudancas: m }, Date.parse("2027-01-10T12:00:00Z")), ["ATUALIZADA EM 20/12"]);
  // A última mudança de situação não foi a reabertura: sem REABERTA.
  const depois = [...m, mud("situacao", { de: "Divulgada no PNCP", para: "Em julgamento" }, "2026-12-21T13:00:00.000Z")];
  assert.deepEqual(rotulos({}, { mudancas: depois }), ["ATUALIZADA EM 21/12"]);
});

test("PRORROGADA quando a data nova é depois da antiga; antecipada no contrário; vale a última", () => {
  const prorrogou = mud("data", { campo: "encerramento", de: "2026-12-22T12:00:00.000Z", para: "2027-01-05T12:00:00.000Z" }, "2026-12-18T10:00:00.000Z");
  assert.deepEqual(rotulos({}, { mudancas: [prorrogou] }), ["PRORROGADA", "ATUALIZADA EM 18/12"]);
  const antecipou = mud("data", { campo: "abertura", de: "2027-01-05T12:00:00.000Z", para: "2027-01-02T12:00:00.000Z" }, "2026-12-21T10:00:00.000Z");
  assert.deepEqual(rotulos({}, { mudancas: [prorrogou, antecipou] }), ["DATA ANTECIPADA", "ATUALIZADA EM 21/12"]);
  assert.match(S.selosDoEdital({}, { mudancas: [prorrogou] })[0].titulo, /de 22\/12 para 05\/01/);
});

test("ATUALIZADA EM: a mais recente entre monitor e PNCP, no dia de Brasília", () => {
  assert.deepEqual(rotulos({ publicacao: "2026-12-10T09:00:00", dataAtualizacao: "2026-12-15T08:00:00" }, null), ["ATUALIZADA EM 15/12"]);
  // 02:00 UTC do dia 16 ainda é dia 15 em Brasília.
  assert.deepEqual(rotulos({}, { mudancas: [mud("retificacao", {}, "2026-12-16T02:00:00.000Z")] }), ["ATUALIZADA EM 15/12"]);
  assert.deepEqual(rotulos({ publicacao: "2026-12-10", dataAtualizacao: "2026-12-19T08:00:00" },
    { mudancas: [mud("arquivo_novo", {}, "2026-12-17T15:00:00.000Z")] }), ["ATUALIZADA EM 19/12"]);
});

test("cartão com dado ruim fica sem selo e não derruba a lista", async () => {
  const alvo = (ok) => ({ hidden: true, innerHTML: "", ok });
  const cards = [0, 1].map((i) => ({ dataset: { idx: String(i) }, alvoSelo: alvo(), querySelector() { if (i === 0) throw new Error("ruim"); return this.alvoSelo; } }));
  const lista = { querySelectorAll: () => cards };
  await S.aplicarNaLista(lista, [{}, { situacaoCompraNome: "Suspensa" }], null);
  assert.match(cards[1].alvoSelo.innerHTML, /SUSPENSA/);
  assert.equal(cards[1].alvoSelo.hidden, false);
});

test("htmlSelos escapa o texto", () => {
  assert.equal(S.htmlSelos([{ rotulo: "<b>", tipo: "parada", titulo: '"x"' }]), '<span class="selo-mudanca selo-parada" title="&quot;x&quot;">&lt;b&gt;</span>');
});

test("lerMonitor: duas leituras em lote e junta por nº de controle", async () => {
  const chamadas = [];
  const consulta = (tabela, linhas) => {
    const q = { select: () => q, in: (c, v) => { chamadas.push([tabela, c, v.length]); return q; }, neq: () => q, order: () => q, limit: () => q,
      then: (ok) => ok({ data: linhas, error: null }) };
    return q;
  };
  const sb = { from: (t) => t === "operacao_monitor_processos"
    ? consulta(t, [{ processo_id: "p1", numero_controle_pncp: "A", situacao: "Suspensa", verificado_em: "2026-12-20T10:00:00Z" },
      { processo_id: "p2", numero_controle_pncp: "A", situacao: "Divulgada no PNCP", verificado_em: "2026-12-01T10:00:00Z" }])
    : consulta(t, [{ processo_id: "p1", tipo: "retificacao", detalhe: {}, ocorrido_em: null, detectado_em: "2026-12-20T15:00:00Z" }]) };
  const mapa = await S.lerMonitor(sb, ["A", "B", "A", null]);
  assert.deepEqual(chamadas, [["operacao_monitor_processos", "numero_controle_pncp", 2], ["operacao_monitor_mudancas", "processo_id", 2], ["operacao_monitor_mudancas", "tipo", 10]]);
  assert.equal(mapa.get("A").situacao, "Suspensa"); // a do processo verificado por último
  assert.equal(mapa.get("A").mudancas.length, 1);
  assert.equal(mapa.has("B"), false);
  assert.equal((await S.lerMonitor(sb, [])).size, 0);
});
