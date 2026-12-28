// Testes do alarme do vigia do chat (scripts/vigia_chat_alarme.js). Sem rede: banco, GitHub e aviso falsos.
const test = require("node:test");
const assert = require("node:assert/strict");
const { decidir, rodar } = require("./vigia_chat_alarme");

const LINK = "https://www.portaldecompraspublicas.com.br/processos/RN/Prefeitura-Municipal-de-Fernando-Pedroza-1357/RPE-12-2026-2026-524092";
const AGORA = Date.parse("2026-12-07T12:00:00-03:00"); // segunda-feira, meio-dia de Brasília
const ha = (min) => new Date(AGORA - min * 60000).toISOString();
const json = (corpo) => ({ ok: true, status: 200, json: async () => corpo });
const ENV = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "99" };

// Banco falso: 1 processo do PCP (p1) e, com as chaves do Serpro, 1 compra do Compras.gov (p2).
const fazRest = ({ pcp = true, lidoEm = ha(60), presos = 0 } = {}) => async (caminho) => json(
  caminho.startsWith("operacao_monitor_mudancas?") ? Array.from({ length: presos }, (_, i) => ({ id: i }))
  : caminho.includes("data_sessao=lte.") ? []
    : caminho.startsWith("operacao_monitor_processos?processo_id=in.") ? [{ chat_lido_em: lidoEm, criado_em: ha(9000) }]
      : caminho.includes("id_compra=not.is.null") ? [{ processo_id: "p2", id_compra: "92500105900012026", encerramento_propostas: ha(120), situacao: null }]
        : caminho.startsWith("operacao_monitor_processos?select") ? (pcp ? [{ processo_id: "p1", link_portal: LINK, encerramento_propostas: ha(120) }] : [])
          : caminho.startsWith("operacao_processos?id=in.") ? [{ id: "p1", url_origem: null, data_sessao: null }, { id: "p2", data_sessao: null }]
            : assert.fail(`consulta inesperada: ${caminho.slice(0, 60)}`));

// GitHub falso: lista de disparos do chat-portais e o POST de religar. Guarda o que foi chamado.
function cenario({ rest = fazRest(), runs = [], statusReligar = 200, avisadoEm = null, estado = null, agora = AGORA, env = ENV } = {}) {
  const feito = { avisos: [], posts: [], salvo: null };
  const buscar = async (url, op = {}) => {
    if (op.method === "POST") { feito.posts.push({ url, corpo: JSON.parse(op.body) }); return { ok: statusReligar < 300, status: statusReligar }; }
    return json({ workflow_runs: runs });
  };
  const opcoes = { rest, agora, env, buscar, limiteMin: 20, avisar: async (motivo, usuarios, o) => feito.avisos.push({ motivo, usuarios, runId: o.env.GITHUB_RUN_ID }),
    lerEstado: async () => estado || (avisadoEm ? { avisado_em: avisadoEm } : null), salvarEstado: async (e) => { feito.salvo = e; },
    lerEstadoSerpro: async () => ({ compras: { "92500105900012026": ha(500) }, cursores: {} }) };
  return { feito, opcoes };
}

test("fora do horário de pregão não alarma e nem consulta o banco", async () => {
  for (const agora of [Date.parse("2026-12-07T21:00:00-03:00"), Date.parse("2026-12-06T12:00:00-03:00"), Date.parse("2026-12-07T07:10:00-03:00")]) {
    const { feito, opcoes } = cenario({ agora, rest: async () => assert.fail("fora do horário não consulta") });
    const c = await rodar(opcoes);
    assert.equal(c.alarma, false);
    assert.deepEqual([feito.avisos.length, feito.posts.length], [0, 0]);
  }
  assert.equal(decidir({ agora: Date.parse("2026-12-07T07:10:00-03:00"), sinais: [0], limiteMin: 20 }).alarma, false, "7h10: o vigia ainda não teve 20 min");
  assert.equal(decidir({ agora: Date.parse("2026-12-07T07:20:00-03:00"), sinais: [0], limiteMin: 20 }).alarma, true);
});

test("sem processo na janela não alarma", async () => {
  const { feito, opcoes } = cenario({ rest: fazRest({ pcp: false }) });
  const c = await rodar(opcoes);
  assert.deepEqual([c.processos, c.alarma, feito.avisos.length, feito.posts.length], [0, false, 0, 0]);
});

test("leitura recente não alarma (20 min exatos ainda é recente)", async () => {
  for (const min of [2, 20]) {
    const { feito, opcoes } = cenario({ rest: fazRest({ lidoEm: ha(min) }) });
    const c = await rodar(opcoes);
    assert.deepEqual([c.processos, c.alarma, feito.avisos.length, feito.posts.length], [1, false, 0, 0]);
  }
});

test("leitura velha alarma, religa o chat-portais.yml e avisa a equipe com o motivo", async () => {
  const { feito, opcoes } = cenario();
  const c = await rodar(opcoes);
  assert.deepEqual([c.alarma, c.avisou, c.minutos, c.religar], [true, true, 60, "HTTP 200"]);
  assert.match(feito.posts[0].url, /\/repos\/o\/r\/actions\/workflows\/chat-portais\.yml\/dispatches$/);
  assert.deepEqual(feito.posts[0].corpo, { ref: "main", inputs: { minutos: "350" } });
  assert.equal(feito.avisos.length, 1);
  assert.match(feito.avisos[0].motivo, /o vigia do chat não lê há 60 min \(1 pregão.*Religuei/);
  assert.deepEqual(feito.avisos[0].usuarios, [], "só a equipe");
  assert.equal(feito.avisos[0].runId, "", "o aviso não pode ser calado por um vigia na fila");
  assert.equal(feito.salvo.avisado_em, new Date(AGORA).toISOString());
});

test("nunca lido: vale a data em que o processo entrou no monitor", async () => {
  const { opcoes } = cenario({ rest: fazRest({ lidoEm: null }) });
  assert.deepEqual([(await rodar(opcoes)).alarma], [true]);
});

test("falha ao religar entra no texto do aviso", async () => {
  const { feito, opcoes } = cenario({ statusReligar: 422 });
  const c = await rodar(opcoes);
  assert.equal(c.religar, "HTTP 422");
  assert.match(feito.avisos[0].motivo, /o GitHub recusou \(HTTP 422\)/);
});

test("já avisou há menos de 1 h não repete o aviso (mas tenta religar); depois de 1 h avisa de novo", async () => {
  const a = cenario({ avisadoEm: ha(30) });
  const c = await rodar(a.opcoes);
  assert.deepEqual([c.alarma, c.avisou, a.feito.avisos.length, a.feito.posts.length, a.feito.salvo], [true, false, 0, 1, null]);
  const b = cenario({ avisadoEm: ha(61) });
  assert.equal((await rodar(b.opcoes)).avisou, true);
});

test("outro run do chat-portais ainda não terminado: não religa, mas avisa", async () => {
  const { feito, opcoes } = cenario({ runs: [{ id: 5, status: "queued" }, { id: 4, status: "completed" }] });
  const c = await rodar(opcoes);
  assert.deepEqual([c.religar, feito.posts.length, feito.avisos.length], ["outro ativo", 0, 1]);
  assert.match(feito.avisos[0].motivo, /não disparei outro/);
});

test("Compras.gov só entra na conta com as chaves do Serpro e compra já liberada no mês", async () => {
  const sem = cenario({ rest: fazRest({ pcp: false }) });
  assert.equal((await rodar(sem.opcoes)).processos, 0);
  const com = cenario({ rest: fazRest({ pcp: false }), env: { ...ENV, SERPRO_INTEGRA_COMPRAS_KEY: "k", SERPRO_INTEGRA_COMPRAS_SECRET: "s" } });
  assert.deepEqual([(await rodar(com.opcoes)).processos, com.feito.avisos.length], [1, 1]);
  const barrada = cenario({ rest: fazRest({ pcp: false }), env: com.opcoes.env });
  barrada.opcoes.lerEstadoSerpro = async () => ({ compras: {}, cursores: {} });
  assert.equal((await rodar(barrada.opcoes)).processos, 0);
});

test("log só com contagens e status: nunca link, token ou repositório", async () => {
  const linhas = [], original = console.log;
  console.log = (t) => linhas.push(String(t));
  try { await rodar(cenario().opcoes); } finally { console.log = original; }
  const log = linhas.join("\n");
  assert.match(log, /"processos":1/);
  assert.ok(!/https?:|portaldecompras|o\/r|"t"/.test(log));
});

test("aviso do chat preso sem e-mail há mais de 15 min avisa a equipe (1 vez por hora), mesmo com o vigia lendo", async () => {
  const { feito, opcoes } = cenario({ rest: fazRest({ lidoEm: ha(2), presos: 3 }) });
  const c = await rodar(opcoes);
  assert.equal(c.alarma, false);
  assert.equal(c.sem_email, 3);
  assert.equal(feito.avisos.length, 1);
  assert.match(feito.avisos[0].motivo, /3 aviso\(s\) do chat do pregoeiro esperam e-mail/);
  assert.ok(feito.salvo?.sem_email_em);
  // O aviso de vigia parado (avisado_em) não silencia o de e-mail preso, e o estado do outro é preservado.
  const outroTipo = cenario({ rest: fazRest({ lidoEm: ha(2), presos: 3 }), avisadoEm: ha(30) });
  assert.equal((await rodar(outroTipo.opcoes)).avisou, true);
  assert.equal(outroTipo.feito.salvo.avisado_em, ha(30));
  const repetido = cenario({ rest: fazRest({ lidoEm: ha(2), presos: 3 }), estado: { sem_email_em: ha(30) } });
  assert.equal((await rodar(repetido.opcoes)).avisou, false);
  assert.equal(repetido.feito.avisos.length, 0);
  const limpo = cenario({ rest: fazRest({ lidoEm: ha(2) }) });
  assert.equal((await rodar(limpo.opcoes)).sem_email, 0);
  assert.equal(limpo.feito.avisos.length, 0);
});

test("aviso preso só conta processo com quem cadastrou; aviso de e-mail preso não silencia o de vigia parado", async () => {
  const consultas = [];
  const base = fazRest({ lidoEm: ha(60), presos: 1 });
  const { feito, opcoes } = cenario({ rest: async (c) => { consultas.push(c); return base(c); }, estado: { sem_email_em: ha(10) } });
  const c = await rodar(opcoes);
  assert.ok(consultas.some((q) => q.startsWith("operacao_monitor_mudancas?") && q.includes("operacao_processos.criado_por=not.is.null") && q.includes("!inner")));
  assert.equal(c.alarma, true);
  assert.equal(feito.avisos.length, 1, "vigia parado avisa mesmo com aviso de e-mail preso recente");
  assert.match(feito.avisos[0].motivo, /não lê há/);
  assert.equal(feito.salvo.sem_email_em, ha(10));
});
