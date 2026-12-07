// Mensagem do pregoeiro no WhatsApp (API oficial da Meta, WhatsApp Cloud API), ao lado do e-mail e do push.
//   node scripts/avisos_whatsapp.js   (também roda no fim de scripts/avisos_celular.js, que o vigia do chat já chama)
// Fonte: operacao_monitor_mudancas tipo "chat" das últimas AVISO_MUDANCA_MAX_HORAS -> quem cadastrou o processo.
// Só para quem deu consentimento na gaveta "LicitaPlena no celular" (avisos_celular_preferencias.whatsapp_numero +
// whatsapp_consentido_em, supabase/whatsapp_avisos_20261203.sql) e não desligou "Mensagem do pregoeiro".
// Cada mensagem é reservada em avisos_celular_enviados com chave "wa:mud:<id>" ANTES de enviar (não repete); envio
// falhou: a reserva volta e a próxima rodada tenta de novo. Teto por usuário e dia (Brasília): WHATSAPP_LIMITE_DIA.
// Nunca grava o número no log: o log cita só o id do usuário.
// Env: SUPABASE_SERVICE_ROLE_KEY; WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATE (sem as três sai sem erro).
//   WHATSAPP_IDIOMA (pt_BR), WHATSAPP_GRAPH_VERSAO (v24.0), WHATSAPP_LIMITE_DIA (10), AVISO_MUDANCA_MAX_HORAS (72).
const { restFetch } = require("./supabase_dados");
const { avisosDeMudancas, reservar } = require("./avisos_celular");

const MUDANCA_MAX_HORAS = Number(process.env.AVISO_MUDANCA_MAX_HORAS || 72);
const LIMITE_DIA = Number(process.env.WHATSAPP_LIMITE_DIA || 10);
const BRASILIA_MS = 3 * 3600 * 1000;
const HORA = 3600 * 1000;

const ler = async (caminho) => (await restFetch(caminho)).json();
const lista = (ids) => `(${[...ids].map(encodeURIComponent).join(",")})`;
// Parâmetro de template da Meta não aceita quebra de linha, tab nem 4+ espaços seguidos (erro 132018).
const param = (t, n) => {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s || "-";
};

function configuracao(env = process.env) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_ID || !env.WHATSAPP_TEMPLATE) return null;
  return { token: env.WHATSAPP_TOKEN, phoneId: env.WHATSAPP_PHONE_ID, template: env.WHATSAPP_TEMPLATE,
    idioma: env.WHATSAPP_IDIOMA || "pt_BR", versao: env.WHATSAPP_GRAPH_VERSAO || "v24.0" };
}

// Template "aviso_pregoeiro": {{1}} órgão/processo, {{2}} trecho da mensagem, {{3}} link do processo.
function corpoTemplate(cfg, numero, aviso) {
  return { messaging_product: "whatsapp", to: numero, type: "template",
    template: { name: cfg.template, language: { code: cfg.idioma },
      components: [{ type: "body", parameters: [aviso.processo, aviso.trecho, aviso.url].map((t, i) => ({ type: "text", text: param(t, i === 2 ? 500 : 200) })) }] } };
}

// Só quem consentiu, tem número e não desligou o tipo "pregoeiro".
function destinatarios(preferencias) {
  return new Map(preferencias.filter((p) => p.whatsapp_numero && p.whatsapp_consentido_em && p.pregoeiro !== false)
    .map((p) => [p.usuario_id, p.whatsapp_numero]));
}

// Teto por usuário e dia: o que já saiu hoje conta; o excedente fica de fora (não reserva, não envia).
function aplicarTeto(avisos, jaHoje, limite = LIMITE_DIA) {
  const usados = new Map();
  for (const r of jaHoje) usados.set(r.usuario_id, (usados.get(r.usuario_id) || 0) + 1);
  return avisos.filter((a) => {
    const n = usados.get(a.usuario) || 0;
    if (n >= limite) return false;
    usados.set(a.usuario, n + 1);
    return true;
  });
}

async function enviar(cfg, numero, aviso, fetchFn = fetch) {
  const r = await fetchFn(`https://graph.facebook.com/${cfg.versao}/${encodeURIComponent(cfg.phoneId)}/messages`, { method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" }, body: JSON.stringify(corpoTemplate(cfg, numero, aviso)),
    signal: globalThis.AbortSignal.timeout(15000) });
  if (r.ok) return { ok: true };
  const erro = (await r.json().catch(() => ({})))?.error || {};
  // Só código e tipo: a mensagem de erro da Meta pode repetir o número de destino.
  return { ok: false, status: r.status, codigo: erro.code };
}

async function executar({ env = process.env, fetchFn = fetch, agora = Date.now() } = {}) {
  const cfg = configuracao(env);
  if (!cfg) {
    console.warn("WhatsApp desligado: faltam WHATSAPP_TOKEN/WHATSAPP_PHONE_ID/WHATSAPP_TEMPLATE nos Secrets do GitHub.");
    return { enviados: 0, pulado: true };
  }
  const para = destinatarios(await ler("avisos_celular_preferencias?whatsapp_consentido_em=not.is.null&whatsapp_numero=not.is.null&select=usuario_id,pregoeiro,whatsapp_numero,whatsapp_consentido_em&limit=5000"));
  if (!para.size) { console.log("WhatsApp: ninguém com consentimento."); return { enviados: 0 }; }
  const u = lista(para.keys());
  const desde = new Date(agora - MUDANCA_MAX_HORAS * HORA).toISOString();
  const mudancas = await ler(`operacao_monitor_mudancas?tipo=eq.chat&alerta=eq.true&detectado_em=gte.${desde}&order=detectado_em.asc&limit=500&select=id,processo_id,empresa_id,tipo,resumo,operacao_processos!inner(objeto,orgao,numero,criado_por,organizacao_id,empresa_id)&operacao_processos.criado_por=in.${u}`);
  // Vínculos de quem consentiu: avisosDeMudancas só mantém quem ainda acessa a empresa do processo.
  const membros = await ler(`operacao_membros?usuario_id=in.${u}&select=organizacao_id,usuario_id,empresa_id`);
  const porId = new Map(mudancas.map((m) => [`mud:${m.id}`, m]));
  const unicos = new Map(avisosDeMudancas(mudancas, membros).filter((a) => para.has(a.usuario)).map((a) => {
    const p = porId.get(a.chave).operacao_processos;
    return [`${a.usuario}|wa:${a.chave}`, { ...a, chave: `wa:${a.chave}`, processo: [p.orgao, p.numero].filter(Boolean).join(" - ") || p.objeto, trecho: porId.get(a.chave).resumo }];
  }));
  const avisos = [...unicos.values()];
  const inicioDia = new Date(Date.parse(new Date(agora - BRASILIA_MS).toISOString().slice(0, 10)) + BRASILIA_MS).toISOString();
  const jaHoje = await ler(`avisos_celular_enviados?chave=like.wa:*&enviado_em=gte.${inicioDia}&usuario_id=in.${u}&select=usuario_id,chave`);
  const jaReservadas = new Set(jaHoje.map((r) => `${r.usuario_id}|${r.chave}`));
  const ganhos = await reservar(aplicarTeto(avisos.filter((a) => !jaReservadas.has(`${a.usuario}|${a.chave}`)), jaHoje));
  let enviados = 0;
  for (const a of avisos.filter((x) => ganhos.has(`${x.usuario}|${x.chave}`))) {
    let r;
    try { r = await enviar(cfg, para.get(a.usuario), a, fetchFn); } catch (e) { r = { ok: false, status: e.name }; }
    if (r.ok) { enviados++; continue; }
    console.log(`WhatsApp: falha para o usuário ${a.usuario} (HTTP ${r.status}, código ${r.codigo ?? "-"}).`);
    await restFetch(`avisos_celular_enviados?usuario_id=eq.${a.usuario}&chave=eq.${encodeURIComponent(a.chave)}`, { method: "DELETE" });
    if (r.status === 429 || r.status === 401) break; // limite da Meta ou token vencido: o resto espera a próxima rodada
  }
  console.log(`WhatsApp: ${avisos.length} candidato(s), ${ganhos.size} novo(s), ${enviados} enviado(s).`);
  return { enviados };
}

if (require.main === module) {
  executar().catch((e) => { console.error(`ERRO nos avisos por WhatsApp: ${e.message}`); process.exitCode = 1; });
}

module.exports = { configuracao, corpoTemplate, destinatarios, aplicarTeto, executar };
