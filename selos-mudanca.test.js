const assert = require("node:assert/strict");
const test = require("node:test");
const S = require("./selos-mudanca.js");

const rotulos = (edital, monitor) => S.selosDoEdital(edital, monitor).map((s) => s.rotulo);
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
  assert.deepEqual(rotulos({ situacaoCompraNome: "Divulgada no PNCP" }, { situacao: "Suspensa", mudancas: [] }), ["SUSPENSA"]);
  assert.deepEqual(rotulos({ situacaoCompraNome: "Revogada" }, null), ["REVOGADA"]);
  assert.equal(S.selosDoEdital({ situacaoCompraNome: "Suspensa" }, null)[0].tipo, "parada");
});

test("REABERTA: saiu de suspensa e voltou a correr", () => {
  const m = [mud("situacao", { de: "Suspensa", para: "Divulgada no PNCP" })];
  assert.deepEqual(rotulos({}, { situacao: "Divulgada no PNCP", mudancas: m }), ["REABERTA", "ATUALIZADA EM 20/12"]);
  // Suspensa de novo depois: vale a situação atual.
  assert.deepEqual(rotulos({}, { situacao: "Suspensa", mudancas: m }), ["SUSPENSA", "ATUALIZADA EM 20/12"]);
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
    ? consulta(t, [{ processo_id: "p1", numero_controle_pncp: "A", situacao: "Suspensa" }])
    : consulta(t, [{ processo_id: "p1", tipo: "retificacao", detalhe: {}, ocorrido_em: null, detectado_em: "2026-12-20T15:00:00Z" }]) };
  const mapa = await S.lerMonitor(sb, ["A", "B", "A", null]);
  assert.deepEqual(chamadas, [["operacao_monitor_processos", "numero_controle_pncp", 2], ["operacao_monitor_mudancas", "processo_id", 1]]);
  assert.equal(mapa.get("A").situacao, "Suspensa");
  assert.equal(mapa.get("A").mudancas.length, 1);
  assert.equal(mapa.has("B"), false);
  assert.equal((await S.lerMonitor(sb, [])).size, 0);
});
