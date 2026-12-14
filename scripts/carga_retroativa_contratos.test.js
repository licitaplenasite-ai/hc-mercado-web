const assert = require("node:assert/strict");
const test = require("node:test");
const { executarCarga, janelaAnterior, estadoInicial } = require("./carga_retroativa_contratos");

const OPCOES = { limiteMinutos: 40, tetoGb: 14, bytesPorLinha: 1510, diasCarga: 365, intervaloMs: 1000 };
const AGORA = Date.UTC(2026, 11, 2, 12);

function resposta(status, corpo, retryAfter = null) {
  return { status, ok: status >= 200 && status < 300, headers: { get: (h) => (h === "retry-after" ? retryAfter : null) }, text: async () => JSON.stringify(corpo) };
}

function pagina(ids, totalPaginas, totalRegistros = 1200) {
  return { data: ids.map((id) => ({ numeroControlePNCP: id, objetoContrato: `obj ${id}`, unidadeOrgao: { ufSigla: "AM" } })), totalPaginas, totalRegistros };
}

// Fake do ambiente: relógio que só anda pelas esperas, fetch roteirizado e banco em memória.
function montar({ respostas, checkpoint = null, linhas = 0, noBanco = [], passoMs = 0 }) {
  let t = AGORA;
  const urls = [];
  const salvos = [];
  const enviadas = [];
  const esperas = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    t += passoMs;
    const r = respostas.shift();
    if (!r) throw new Error(`fetch inesperado: ${url}`);
    return r;
  };
  const deps = {
    agora: () => t,
    esperar: async (ms) => { esperas.push(ms); t += ms; },
    log: () => {},
    lerCheckpoint: async () => (checkpoint ? JSON.parse(JSON.stringify(checkpoint)) : null),
    salvarCheckpoint: async (e) => { salvos.push(JSON.parse(JSON.stringify(e))); },
    contarLinhas: async () => linhas,
    idsExistentes: async (ids) => new Set(ids.filter((id) => noBanco.includes(id))),
    upsert: async (l) => { enviadas.push(...l); },
  };
  return { deps, urls, salvos, enviadas, esperas };
}

test("janelas semanais andam para trás sem passar do alvo", () => {
  const e = estadoInicial(AGORA, OPCOES);
  assert.equal(e.alvo, "20251202");
  assert.deepEqual([e.janela.inicio, e.janela.fim], ["20261126", "20261202"]);
  const j2 = janelaAnterior(e.janela, e.alvo);
  assert.deepEqual([j2.inicio, j2.fim, j2.proximaPagina], ["20261119", "20261125", 1]);
  const ultima = janelaAnterior({ inicio: "20251206" }, "20251202");
  assert.deepEqual([ultima.inicio, ultima.fim], ["20251202", "20251205"]);
  assert.equal(janelaAnterior({ inicio: "20251202" }, "20251202"), null);
});

test("retoma da janela e página do checkpoint, grava linhas no formato do robô diário e conta só as novas", async () => {
  const checkpoint = { alvo: "20251202", concluida: false, historico: [],
    janela: { inicio: "20261119", fim: "20261125", proximaPagina: 3, paginas: 2, lidos: 1000, novos: 10, totalRegistros: 1200, totalPaginas: 3 } };
  const f = montar({ checkpoint, noBanco: ["a"], respostas: [resposta(200, pagina(["a", "b"], 3)), resposta(200, pagina([], 0, 0))] });
  await executarCarga(f.deps, { ...OPCOES, limiteMinutos: 1.01 });
  assert.match(f.urls[0], /dataInicial=20261119&dataFinal=20261125&pagina=3&tamanhoPagina=500/);
  assert.deepEqual(f.enviadas.map((l) => l.numero_controle_pncp), ["a", "b"]);
  assert.equal(f.enviadas[0].uf, "AM");
  assert.equal(f.enviadas[0].dado.numeroControlePNCP, "a");
  const fechada = f.salvos.at(-1).historico[0];
  assert.deepEqual([fechada.inicio, fechada.paginas, fechada.lidos, fechada.novos, fechada.totalRegistros], ["20261119", 3, 1002, 11, 1200]);
  assert.match(f.urls[1], /dataInicial=20261112&dataFinal=20261118&pagina=1/);
});

test("para limpo ao esgotar o orçamento de tempo e salva a página seguinte", async () => {
  const f = montar({ passoMs: 31000, respostas: [resposta(200, pagina(["x"], 5)), resposta(200, pagina(["y"], 5))] });
  const r = await executarCarga(f.deps, { ...OPCOES, limiteMinutos: 2 });
  assert.equal(r.motivo, "tempo");
  assert.equal(f.urls.length, 2);
  assert.equal(f.salvos.at(-1).janela.proximaPagina, 3);
  assert.equal(f.salvos.at(-1).concluida, false);
});

test("teto do banco: não busca nada quando a tabela estimada passa de TETO_DB_GB", async () => {
  const f = montar({ linhas: 10_000_000, respostas: [] });
  const r = await executarCarga(f.deps, OPCOES);
  assert.equal(r.motivo, "teto");
  assert.equal(f.urls.length, 0);
  assert.equal(f.salvos.length, 1);
});

test("429 com Retry-After pausa a cadência antes de repetir a página", async () => {
  const f = montar({ respostas: [resposta(429, {}, "7"), resposta(200, pagina(["z"], 2)), resposta(503, {}), resposta(200, pagina(["w"], 2))] });
  const r = await executarCarga(f.deps, { ...OPCOES, limiteMinutos: 1.15 });
  assert.equal(f.urls[0], f.urls[1]);
  assert.ok(f.esperas.some((ms) => ms >= 7000 && ms <= 7300), `esperas: ${f.esperas}`);
  assert.ok(f.esperas.includes(5000), "5xx ganha backoff próprio");
  assert.deepEqual(f.enviadas.map((l) => l.numero_controle_pncp), ["z", "w"]);
  assert.equal(r.motivo, "tempo");
});

test("checkpoint concluída sai sem buscar nada; última janela marca concluída", async () => {
  const pronto = montar({ checkpoint: { concluida: true }, respostas: [] });
  assert.equal((await executarCarga(pronto.deps, OPCOES)).motivo, "concluida");
  assert.equal(pronto.urls.length + pronto.salvos.length, 0);

  const checkpoint = { alvo: "20251202", concluida: false, historico: [],
    janela: { inicio: "20251202", fim: "20251205", proximaPagina: 1, paginas: 0, lidos: 0, novos: 0, totalRegistros: null, totalPaginas: null } };
  const f = montar({ checkpoint, respostas: [resposta(200, pagina(["k"], 1))] });
  assert.equal((await executarCarga(f.deps, OPCOES)).motivo, "concluida");
  assert.equal(f.salvos.at(-1).concluida, true);
});

test("página que falha em todas as retentativas para com motivo falha e mantém o checkpoint na mesma página", async () => {
  const f = montar({ respostas: Array.from({ length: 5 }, () => resposta(503, {})) });
  const r = await executarCarga(f.deps, OPCOES);
  assert.equal(r.motivo, "falha");
  assert.equal(f.urls.length, 5);
  assert.deepEqual(f.esperas.filter((ms) => ms >= 5000), [5000, 10000, 20000, 40000]);
  assert.equal(f.salvos.at(-1).janela.proximaPagina, 1);
});

test("statement timeout no upsert cede o banco: para com banco_ocupado sem avançar a página; outro erro sobe", async () => {
  const f = montar({ respostas: [resposta(200, pagina(["a", "b"], 3))] });
  f.deps.upsert = async () => { throw new Error('Supabase REST contratos -> HTTP 500: {"code":"57014"}'); };
  const r = await executarCarga(f.deps, OPCOES);
  assert.equal(r.motivo, "banco_ocupado");
  assert.equal(f.salvos.at(-1).janela.proximaPagina, 1);
  const g = montar({ respostas: [resposta(200, pagina(["a"], 3))] });
  g.deps.upsert = async () => { throw new Error("HTTP 401: JWT expired"); };
  await assert.rejects(executarCarga(g.deps, OPCOES), /401/);
});
