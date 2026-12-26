const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const A = require("./aviso-chat");

const P = "11111111-1111-4111-8111-111111111111", E = "22222222-2222-4222-8222-222222222222";
const linha = (extra = {}) => ({ id: "m1", processo_id: P, empresa_id: E, tipo: "chat", alerta: true,
  resumo: 'Pregoeiro no chat: "Senhores, envie a proposta ajustada em 2 horas"', detalhe: { autor: "Pregoeiro" }, fonte: "extensao",
  ocorrido_em: "2026-12-07T14:00:10Z", detectado_em: "2026-12-07T14:00:30Z", operacao_processos: { orgao: "Prefeitura de Manaus", numero: "PE 12/2026", objeto: "Material de limpeza" }, ...extra });

test("paraAviso tira o trecho da mensagem, o órgão / nº do pregão e o link do chat", () => {
  const a = A.paraAviso(linha());
  assert.equal(a.onde, "Prefeitura de Manaus / PE 12/2026");
  assert.equal(a.texto, "Senhores, envie a proposta ajustada em 2 horas");
  assert.equal(a.pregoeiro, true);
  assert.equal(A.linkChat(a), `processos.html?empresa=${E}&processo=${P}&aba=chat`);
});

test("paraAviso sem órgão nem número usa o objeto; id que não é uuid não vira link", () => {
  const a = A.paraAviso(linha({ operacao_processos: { objeto: "Material de limpeza" } }));
  assert.equal(a.onde, "Material de limpeza");
  assert.equal(A.linkChat({ ...a, processoId: "x&y=1" }), null);
  assert.equal(A.paraAviso(linha({ operacao_processos: null })).onde, "Pregão acompanhado");
  assert.equal(A.paraAviso(linha({ detalhe: { autor: "Sistema" } })).pregoeiro, false);
});

test("somar não repete a mesma linha nem a mesma mensagem lida por robô e extensão", () => {
  const r1 = A.somar([], [linha()], new Set());
  assert.equal(r1.novas.length, 1);
  // releitura (polling) da mesma linha
  assert.equal(A.somar(r1.lista, [linha()], new Set()).novas.length, 0);
  // outra linha, mesma mensagem no mesmo minuto vinda de outra fonte
  const gemea = linha({ id: "m2", fonte: "comprasgov", resumo: 'Mensagem no chat do pregão: "Senhores,  envie a proposta ajustada em 2 horas"' });
  const r2 = A.somar(r1.lista, [gemea], new Set());
  assert.equal(r2.novas.length, 0);
  assert.equal(r2.lista.length, 1);
  // mensagem diferente entra, mais nova primeiro
  const r3 = A.somar(r1.lista, [linha({ id: "m3", resumo: 'Pregoeiro no chat: "Sessão suspensa"', ocorrido_em: "2026-12-07T15:00:00Z" })], new Set());
  assert.deepEqual(r3.lista.map((a) => a.id), ["m3", "m1"]);
});

test("somar ignora o que não é chat, o que não tem alerta e o que já foi lido", () => {
  assert.equal(A.somar([], [linha({ tipo: "aviso" }), linha({ id: "m4", alerta: false })], new Set()).lista.length, 0);
  const a = A.paraAviso(linha());
  assert.equal(A.somar([], [linha()], new Set([a.id])).lista.length, 0);
  assert.equal(A.somar([], [linha({ id: "outra" })], new Set([a.chave])).lista.length, 0); // gêmea de uma já lida
});

test("marcarLidas guarda id e chave, sem repetir, e corta as mais antigas", () => {
  const a = A.paraAviso(linha());
  const lidas = A.marcarLidas(["velha"], [a, a]);
  assert.deepEqual(lidas, ["velha", a.id, a.chave]);
  const cheia = A.marcarLidas(Array.from({ length: A.MAX_LIDAS }, (_, i) => `x${i}`), [a]);
  assert.equal(cheia.length, A.MAX_LIDAS);
  assert.equal(cheia.at(-1), a.chave);
  assert.equal(cheia.includes("x0"), false);
});

test("filtrarLidas tira da faixa o que outra aba marcou como lido", () => {
  const a = A.paraAviso(linha()), b = A.paraAviso(linha({ id: "m9", resumo: 'Pregoeiro no chat: "Outra"' }));
  assert.deepEqual(A.filtrarLidas([a, b], new Set([a.chave])).map((x) => x.id), ["m9"]);
});

test("deveSoar: padrão avisa tudo; som desligado nunca toca", () => {
  const a = A.paraAviso(linha());
  assert.equal(A.deveSoar([a], A.PREFS_PADRAO), true);
  assert.equal(A.deveSoar([], A.PREFS_PADRAO), false);
  assert.equal(A.deveSoar([a], { ...A.PREFS_PADRAO, som: false }), false);
});

test("deveSoar com filtro: só quando cita a empresa/CNPJ (marca do robô) ou uma palavra-chave", () => {
  const filtro = { som: true, soCitou: true, palavras: "proposta ajustada, diligência" };
  const comum = A.paraAviso(linha({ resumo: 'Pregoeiro no chat: "Boa tarde a todos"' }));
  assert.equal(A.deveSoar([comum], filtro), false);
  assert.equal(A.deveSoar([A.paraAviso(linha({ detalhe: { autor: "Pregoeiro", cita_cnpj: true }, resumo: 'Pregoeiro no chat: "Boa tarde"' }))], filtro), true);
  assert.equal(A.deveSoar([A.paraAviso(linha({ detalhe: { cita_empresa: true }, resumo: 'O pregoeiro citou a sua empresa (ACME) no chat: "oi"' }))], filtro), true);
  assert.equal(A.deveSoar([comum, A.paraAviso(linha({ id: "m2" }))], filtro), true); // "proposta ajustada"
  assert.equal(A.deveSoar([A.paraAviso(linha({ resumo: 'Pregoeiro no chat: "Abro DILIGENCIA para o item 3"' }))], filtro), true); // sem acento, sem caixa
  assert.equal(A.deveSoar([comum], { som: true, soCitou: true, palavras: " , " }), false); // palavra vazia não casa com tudo
});

test("lerPrefs devolve o padrão com dado ausente ou estragado e limita o texto", () => {
  assert.deepEqual(A.lerPrefs(null), A.PREFS_PADRAO);
  assert.deepEqual(A.lerPrefs("{nao é json"), A.PREFS_PADRAO);
  assert.deepEqual(A.lerPrefs('{"som":false,"soCitou":true,"palavras":"lote 2"}'), { som: false, soCitou: true, palavras: "lote 2" });
  assert.equal(A.lerPrefs(JSON.stringify({ palavras: "x".repeat(900) })).palavras.length, 300);
});

test("tituloAba pisca entre o aviso e o título da página, com o contador", () => {
  assert.equal(A.tituloAba("Painel — LicitaPlena", 2, true), "(2) Pregoeiro escreveu no chat");
  assert.equal(A.tituloAba("Painel — LicitaPlena", 2, false), "(2) Painel — LicitaPlena");
  assert.equal(A.tituloAba("Painel — LicitaPlena", 0, true), "Painel — LicitaPlena");
});

test("intervaloReserva: realtime ligado relê devagar; caiu, relê a cada 20 s com a aba visível", () => {
  assert.equal(A.intervaloReserva("SUBSCRIBED", true), 120000);
  for (const s of ["CHANNEL_ERROR", "TIMED_OUT", "CLOSED", null]) assert.equal(A.intervaloReserva(s, true), 20000);
  assert.equal(A.intervaloReserva("CLOSED", false), 60000);
});

test("marcar todas como lidas: nada detectado até o corte volta, nem o que não coube na faixa", () => {
  const linha = (id, detectado) => ({ id, tipo: "chat", alerta: true, processo_id: "p", empresa_id: "e", resumo: `Pregoeiro: "msg ${id}"`, ocorrido_em: detectado, detectado_em: detectado });
  const linhas = [linha(1, "2026-12-07T15:00:00Z"), linha(2, "2026-12-07T16:00:00Z"), linha(3, "2026-12-07T17:00:00Z")];
  const faixa = A.somar([], linhas.slice(0, 2), new Set()).lista;
  // Relógio do aparelho atrasado (14:00): o corte sobe até a mensagem mais nova da faixa.
  const corte = A.corteDeLeitura(faixa, Date.parse("2026-12-07T14:00:00Z"));
  assert.equal(corte, "2026-12-07T16:00:00.000Z");
  assert.deepEqual(A.somar([], linhas, new Set(), corte).lista.map((a) => a.id), ["3"]);
  assert.equal(A.corteDeLeitura(faixa, Date.parse("2026-12-07T18:00:00Z")), "2026-12-07T18:00:00.000Z");
});

test("som toca uma vez por chegada: o arquivo não tem mais repetição por relógio", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "aviso-chat.js"), "utf8");
  assert.doesNotMatch(fonte, /criarSirene|REPETE_SOM_MS/);
  assert.match(fonte, /desenhar\(primeiraLeitura \? \[\] : novas\)/);
});

// ---------- ligação com o resto do site ----------
const raiz = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("CSP libera o WebSocket do Realtime do Supabase onde libera o Supabase", () => {
  for (const f of ["netlify.toml", "_headers"]) {
    const linhas = raiz(f).split("\n").filter((l) => l.includes("https://lsqjamqvmrcyrvowndiu.supabase.co"));
    assert.ok(linhas.length > 0, f);
    for (const l of linhas) assert.ok(l.includes("wss://lsqjamqvmrcyrvowndiu.supabase.co"), `${f}: connect-src sem wss`);
  }
});

test("toda tela logada que tem os avisos carrega o aviso do chat", () => {
  const telas = fs.readdirSync(__dirname).filter((f) => f.endsWith(".html") && raiz(f).includes('src="avisos-celular.js"'));
  assert.ok(telas.includes("painel.html") && telas.includes("processos.html") && telas.includes("operacao.html"));
  for (const f of telas) assert.ok(raiz(f).includes('<script src="aviso-chat.js" defer></script>'), f);
});

test("a tabela do chat está na publicação do Realtime e tem índice para a releitura", () => {
  assert.match(raiz("supabase/chat_vigia_auto_20261203.sql"), /alter publication supabase_realtime add table public\.operacao_monitor_mudancas/);
  assert.match(raiz("supabase/operacao_monitor_edital.sql"), /create index if not exists operacao_monitor_mudancas_chat_idx/);
});

// 26/12 (QA da pré-carga): cada tela viva abria o próprio canal Realtime (~6 por pessoa com a pré-carga, perto do teto
// do Supabase). Na casca só a tela à vista abre canal e consulta; a escondida espera a casca mostrá-la.
test("telaVisivel: aba oculta nunca; fora da casca basta a aba; na casca só o iframe ativo", () => {
  assert.equal(A.telaVisivel({ abaOculta: true, naCasca: false, ativaNaCasca: false }), false);
  assert.equal(A.telaVisivel({ abaOculta: false, naCasca: false, ativaNaCasca: false }), true);
  assert.equal(A.telaVisivel({ abaOculta: false, naCasca: true, ativaNaCasca: false }), false);
  assert.equal(A.telaVisivel({ abaOculta: false, naCasca: true, ativaNaCasca: true }), true);
  assert.equal(A.telaVisivel({ abaOculta: true, naCasca: true, ativaNaCasca: true }), false);
});

/* global setImmediate -- global do Node */
test("na casca, tela escondida não abre canal nem consulta até a casca mostrá-la; escondida de novo fecha o canal", async () => {
  const vm = require("node:vm");
  const ouvintes = {}, canais = [], removidos = [];
  let consultas = 0, ativa = false;
  const cadeia = () => { const c = { select: () => c, eq: () => c, gte: () => c, order: () => c, limit: async () => { consultas++; return { data: [], error: null }; } }; return c; };
  const cliente = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1" } } } }) },
    from: () => cadeia(),
    channel: () => { const c = { on: () => c, subscribe: () => c }; canais.push(c); return c; },
    removeChannel: async (c) => { removidos.push(c); },
  };
  const janela = {
    __sbClient: cliente, frameElement: { classList: { contains: () => ativa } }, parent: { __casca: {} },
    addEventListener: (t, f) => { (ouvintes[t] = ouvintes[t] || []).push(f); },
    removeEventListener: (t, f) => { ouvintes[t] = (ouvintes[t] || []).filter((x) => x !== f); },
  };
  const doc = { head: {}, readyState: "complete", visibilityState: "visible", title: "", addEventListener: () => {}, createElement: () => ({ append() {}, setAttribute() {} }) };
  const ctx = { window: janela, document: doc, localStorage: { getItem: () => null, setItem() {} }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date, JSON, Set, Map, Promise, Object, Array, String, Number, Boolean, RegExp, Math };
  janela.supabase = {};
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "aviso-chat.js"), "utf8"), ctx);
  const esperar = () => new Promise((r) => setImmediate(r));
  await esperar();
  assert.equal(canais.length, 0, "escondida abriu canal");
  assert.equal(consultas, 0, "escondida consultou");
  ativa = true;
  (ouvintes["lp:casca-visivel"] || []).slice().forEach((f) => f({ detail: { visivel: true } }));
  await esperar(); await esperar();
  assert.equal(canais.length, 1, "à vista abre 1 canal");
  ativa = false;
  (ouvintes["lp:casca-visivel"] || []).slice().forEach((f) => f({ detail: { visivel: false } }));
  assert.deepEqual(removidos, canais, "escondida de novo fecha o canal");
});
