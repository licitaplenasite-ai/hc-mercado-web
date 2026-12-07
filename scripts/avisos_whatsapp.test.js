const test = require("node:test");
const assert = require("node:assert/strict");
const wa = require("./avisos_whatsapp");
const { validarWhatsapp } = require("../netlify/functions/avisos-celular");

const ENV = { WHATSAPP_TOKEN: "tok", WHATSAPP_PHONE_ID: "123", WHATSAPP_TEMPLATE: "aviso_pregoeiro" };
const NUM_A = "5592999990001", NUM_B = "5592999990002";

// Supabase e Meta falsos: responde pelo caminho e guarda o que foi pedido.
function cenario({ prefs, mudancas, jaHoje = [], meta = () => ({ status: 200, body: { messages: [{ id: "wamid" }] } }) }) {
  const reservadas = new Set(jaHoje.map((r) => `${r.usuario_id}|${r.chave}`));
  const log = { meta: [], apagadas: [] };
  const fetchFalso = async (url, op = {}) => {
    const u = String(url);
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.startsWith("https://graph.facebook.com/")) { log.meta.push({ url: u, op, corpo: JSON.parse(op.body) }); const r = meta(log.meta.length); return json(r.status, r.body); }
    if (u.includes("/avisos_celular_preferencias?")) return json(200, prefs);
    if (u.includes("/operacao_monitor_mudancas?")) return json(200, mudancas);
    // Quem cadastrou segue com acesso à organização inteira (a perda de acesso é testada em avisos_celular.test.js).
    if (u.includes("/operacao_membros?")) return json(200, mudancas.map((m) => ({ usuario_id: m.operacao_processos.criado_por, organizacao_id: "o1", empresa_id: null })));
    if (u.includes("/avisos_celular_enviados?") && op.method === "POST") {
      const novas = JSON.parse(op.body).filter((x) => !reservadas.has(`${x.usuario_id}|${x.chave}`));
      novas.forEach((x) => reservadas.add(`${x.usuario_id}|${x.chave}`));
      return json(201, novas);
    }
    if (u.includes("/avisos_celular_enviados?") && op.method === "DELETE") { log.apagadas.push(u); return json(204, null); }
    if (u.includes("/avisos_celular_enviados?")) return json(200, jaHoje);
    throw new Error(`fetch inesperado: ${u}`);
  };
  return { log, fetchFalso };
}

const mud = (id, usuario, resumo = "Pregoeiro: enviar proposta ajustada") =>
  ({ id, processo_id: `p${id}`, empresa_id: "e1", tipo: "chat", resumo, operacao_processos: { objeto: "Café", orgao: "Prefeitura de Manaus", numero: "PE 12/2026", criado_por: usuario, organizacao_id: "o1", empresa_id: "e1" } });
const pref = (usuario, numero, extra = {}) => ({ usuario_id: usuario, pregoeiro: true, whatsapp_numero: numero, whatsapp_consentido_em: "2026-12-01T00:00:00Z", ...extra });

async function rodar(c, env = ENV) {
  const antes = globalThis.fetch;
  globalThis.fetch = c.fetchFalso;
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= "teste";
  const logs = [];
  const orig = [console.log, console.warn];
  console.log = console.warn = (m) => logs.push(String(m));
  try { return { r: await wa.executar({ env, fetchFn: c.fetchFalso, agora: Date.parse("2026-12-03T15:00:00Z") }), logs }; }
  finally { globalThis.fetch = antes; [console.log, console.warn] = orig; }
}

test("sem as variáveis do WhatsApp: avisa e sai sem erro, sem chamar nada", async () => {
  const c = cenario({ prefs: [], mudancas: [] });
  const { r, logs } = await rodar(c, { WHATSAPP_TOKEN: "x" });
  assert.deepEqual(r, { enviados: 0, pulado: true });
  assert.match(logs.join(" "), /WhatsApp desligado/);
  assert.equal(wa.configuracao({}), null);
});

test("payload do template aviso_pregoeiro: órgão/processo, trecho e link, sem quebra de linha", () => {
  const cfg = wa.configuracao(ENV);
  const corpo = wa.corpoTemplate(cfg, NUM_A, { processo: "Prefeitura - PE 1/2026", trecho: "linha 1\n\tlinha     2", url: "https://licitaplena.com.br/sistema?processo=p1" });
  assert.equal(corpo.messaging_product, "whatsapp");
  assert.equal(corpo.type, "template");
  assert.deepEqual(corpo.template.language, { code: "pt_BR" });
  assert.equal(corpo.template.name, "aviso_pregoeiro");
  assert.deepEqual(corpo.template.components[0].parameters.map((p) => p.text), ["Prefeitura - PE 1/2026", "linha 1 linha 2", "https://licitaplena.com.br/sistema?processo=p1"]);
});

test("envia só para quem consentiu e não desligou o pregoeiro; nunca loga o número", async () => {
  const c = cenario({
    prefs: [pref("u1", NUM_A), pref("u2", NUM_B, { pregoeiro: false }), pref("u3", null), pref("u4", "5592999990004", { whatsapp_consentido_em: null })],
    mudancas: [mud(1, "u1"), mud(2, "u2"), mud(3, "u3"), mud(4, "u4")],
  });
  const { r, logs } = await rodar(c);
  assert.equal(r.enviados, 1);
  assert.equal(c.log.meta.length, 1);
  assert.equal(c.log.meta[0].corpo.to, NUM_A);
  assert.equal(c.log.meta[0].url, "https://graph.facebook.com/v24.0/123/messages");
  assert.equal(c.log.meta[0].op.headers.Authorization, "Bearer tok");
  assert.deepEqual(c.log.meta[0].corpo.template.components[0].parameters.map((p) => p.text).slice(0, 2), ["Prefeitura de Manaus - PE 12/2026", "Pregoeiro: enviar proposta ajustada"]);
  assert.ok(!logs.join(" ").includes("99999"), "número apareceu no log");
});

test("dedup: a mesma mensagem não sai duas vezes (nem na mesma rodada, nem na seguinte)", async () => {
  const c = cenario({ prefs: [pref("u1", NUM_A)], mudancas: [mud(1, "u1"), mud(1, "u1")], jaHoje: [] });
  assert.equal((await rodar(c)).r.enviados, 1);
  const c2 = cenario({ prefs: [pref("u1", NUM_A)], mudancas: [mud(1, "u1")], jaHoje: [{ usuario_id: "u1", chave: "wa:mud:1" }] });
  assert.equal((await rodar(c2)).r.enviados, 0);
  assert.equal(c2.log.meta.length, 0);
});

test("teto por usuário e dia conta o que já saiu hoje", async () => {
  assert.equal(wa.aplicarTeto([{ usuario: "u1" }, { usuario: "u1" }, { usuario: "u2" }], [{ usuario_id: "u1" }], 2).length, 2);
  const jaHoje = Array.from({ length: 9 }, (_, i) => ({ usuario_id: "u1", chave: `wa:mud:x${i}` }));
  const c = cenario({ prefs: [pref("u1", NUM_A)], mudancas: [mud(1, "u1"), mud(2, "u1"), mud(3, "u1")], jaHoje });
  assert.equal((await rodar(c)).r.enviados, 1, "padrão 10 por dia: só cabe mais 1");
});

test("falha na Meta devolve a reserva (tenta de novo depois) e 429 para a rodada", async () => {
  const c = cenario({ prefs: [pref("u1", NUM_A)], mudancas: [mud(1, "u1"), mud(2, "u1")],
    meta: () => ({ status: 429, body: { error: { code: 130429, message: `limite para ${NUM_A}` } } }) });
  const { r, logs } = await rodar(c);
  assert.equal(r.enviados, 0);
  assert.equal(c.log.meta.length, 1, "parou no 429");
  assert.equal(c.log.apagadas.length, 1);
  assert.match(c.log.apagadas[0], /chave=eq\.wa%3Amud%3A1/);
  assert.ok(!logs.join(" ").includes("99999"));
});

test("rota: número do WhatsApp do Brasil com DDD", () => {
  assert.equal(validarWhatsapp("(92) 99999-0001"), NUM_A);
  assert.equal(validarWhatsapp("+55 92 99999-0001"), NUM_A);
  assert.equal(validarWhatsapp("92 3333-0001"), "559233330001");
  assert.equal(validarWhatsapp("99999-0001"), null);
  assert.equal(validarWhatsapp("(02) 99999-0001"), null);
  assert.equal(validarWhatsapp(5592999990001), null);
  assert.equal(validarWhatsapp("1".repeat(40)), null);
});
