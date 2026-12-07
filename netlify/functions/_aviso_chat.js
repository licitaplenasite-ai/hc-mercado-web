// Aviso NA HORA da mensagem do pregoeiro lida pela extensão (chat-extensao.js): push no celular e e-mail saem na
// mesma requisição que grava a mensagem, sem esperar o vigia do GitHub (a cada 3 min).
// Sem aviso repetido com os robôs: usa as MESMAS reservas deles. Push: linha em avisos_celular_enviados com a chave
// "mud:<id>" (scripts/avisos_celular.js). E-mail: avisado_em da própria mudança (scripts/lembretes_licitacoes.py).
// Quem reserva primeiro envia; se o envio daqui falhar, a reserva volta e o robô manda na próxima volta.
// Destinatário: quem cadastrou o processo, enquanto tiver acesso à empresa (mesma regra de ainda_tem_acesso e de
// temAcesso dos robôs); push só com o tipo "pregoeiro" ligado; e-mail = o escolhido no "Vigiar chat" ou o da conta.
// WhatsApp não sai daqui (desligado por decisão do dono).
// Limite do Cloudflare Pages grátis (10 ms de CPU, 50 subrequisições): no máximo MAX_POR_CHAMADA mensagens e
// MAX_APARELHOS aparelhos por chamada; o que passar disso fica para o robô.
// Conta do pior caso (3 mensagens, 3 processos de 3 pessoas, tudo falhando):
//   chat-extensao.js antes do aviso: login/cadastro/plano 3 + ritmo 1 + cota 2 + membros 1 + monitor 1 + processos 1 +
//     repetidas 5 + gravação 1 = 15
//   aqui: processos 1 + membros 1 = 2
//   push: aparelhos 1 + preferências 1 + reserva 1 + 3 x (3 aparelhos + 1 devolução) = 15
//   e-mail: clientes 1 + preferências 1 + 3 x (teto 1 + reserva 1 + ZeptoMail 1 + devolução 1) = 14
//   total 46 (< 50).
// Teto de e-mails: MAX_EMAILS_DIA por destinatário/dia (o texto vem de quem está na sala, não do dono da caixa);
// acima disso não reserva e o robô segue avisando no ritmo dele.
// Env: VAPID_CHAVE_PUBLICA + VAPID_CHAVE_PRIVADA (sem a privada o push fica com o robô), VAPID_CONTATO, ZEPTOMAIL_TOKEN
// (sem ele o e-mail fica com o robô), SITE_URL.
const { enviarPush } = require("../../scripts/web_push");
const { ZEPTOMAIL_URL, RESPONDER_PARA, emailValido, normalizarTokenZepto } = require("./enviar-resumo-edital").compartilhado;
const { contarUso } = require("./_auth");

const MAX_POR_CHAMADA = 3;
const MAX_APARELHOS = 3;
const MAX_EMAILS_DIA = 60;
// Mesmo remetente dos avisos do robô (scripts/lembretes_licitacoes.py).
const REMETENTE = { address: "avisos@licitaplena.com.br", name: "LicitaPlena Avisos" };

const lista = (ids) => `(${[...new Set(ids)].map(encodeURIComponent).join(",")})`;
const curto = (t, n) => (String(t || "").length > n ? `${String(t).slice(0, n - 1)}…` : String(t || ""));
const esc = (t) => String(t || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Cópia de temAcesso (scripts/avisos_celular.js): vínculo na organização e (organização inteira ou a empresa do processo).
const temAcesso = (membros, p) => Boolean(p?.criado_por) && (membros || []).some((m) => m.usuario_id === p.criado_por
  && m.organizacao_id === p.organizacao_id && (!m.empresa_id || m.empresa_id === p.empresa_id));

// Mesmo título, corpo e link do aviso do robô (avisosDeMudancas em scripts/avisos_celular.js).
function dadosDoPush(m, p, site) {
  const onde = [curto(p.orgao, 40), p.numero && `nº ${curto(p.numero, 25)}`].filter(Boolean).join(" · ");
  return { titulo: `Mensagem do pregoeiro${onde ? ` — ${onde}` : ""}`, corpo: `${curto(p.objeto, 70)}: ${curto(m.resumo, 160)}`,
    url: `${site}/processos.html?processo=${encodeURIComponent(m.processo_id)}&aba=chat`, tag: `proc:${m.processo_id}`, processo_id: m.processo_id };
}

async function avisarPush(avisos, { rest, env, push, site }) {
  const vapid = { publica: env.VAPID_CHAVE_PUBLICA, privada: env.VAPID_CHAVE_PRIVADA, contato: env.VAPID_CONTATO || "mailto:licitaplena@licitaplena.com.br" };
  if (!vapid.publica || !vapid.privada) return 0;
  const u = lista(avisos.map((a) => a.p.criado_por));
  const [aparelhos, prefs] = await Promise.all([
    rest(`avisos_celular_inscricoes?usuario_id=in.${u}&select=id,usuario_id,endpoint,p256dh,auth&limit=50`),
    rest(`avisos_celular_preferencias?usuario_id=in.${u}&select=usuario_id,pregoeiro`),
  ]);
  const desligou = new Set((prefs || []).filter((x) => x.pregoeiro === false).map((x) => x.usuario_id));
  const dele = (a) => (aparelhos || []).filter((x) => x.usuario_id === a.p.criado_por).slice(0, MAX_APARELHOS);
  const alvo = avisos.filter((a) => !desligou.has(a.p.criado_por) && dele(a).length);
  if (!alvo.length) return 0;
  const ganhos = new Set(((await rest("avisos_celular_enviados?on_conflict=usuario_id,chave&select=usuario_id,chave", { method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(alvo.map((a) => ({ usuario_id: a.p.criado_por, chave: `mud:${a.m.id}` }))) })) || []).map((x) => x.chave));
  let entregues = 0;
  for (const a of alvo.filter((x) => ganhos.has(`mud:${x.m.id}`))) {
    // Só o nome do erro (nunca endpoint nem texto): o push no Workers depende de node:crypto e não pode falhar calado.
    const status = await Promise.all(dele(a).map((ap) => push(ap, dadosDoPush(a.m, a.p, site), vapid, { urgencia: "high" })
      .catch((e) => { console.error("aviso-chat: push falhou:", e?.name || "erro"); return 0; })));
    if (status.some((s) => s >= 200 && s < 300)) entregues++;
    else await rest(`avisos_celular_enviados?usuario_id=eq.${encodeURIComponent(a.p.criado_por)}&chave=eq.${encodeURIComponent(`mud:${a.m.id}`)}`, { method: "DELETE" }).catch(() => {});
  }
  return entregues;
}

// Mesmo assunto e mesmas frases do e-mail do robô (assunto_das_mudancas / montar_corpo_mudancas), em moldura simples.
function montarEmail(nome, p, mudancas, site) {
  const quem = [p.orgao, p.numero].filter(Boolean).join(" / ") || p.objeto || "licitação";
  const link = `${site}/sistema?empresa=${encodeURIComponent(p.empresa_id || "")}&processo=${encodeURIComponent(p.id)}`;
  const portal = mudancas.map((m) => String(m.detalhe?.link || "")).find((l) => l.startsWith("https://")) || "";
  const linhas = mudancas.map((m) => String(m.resumo || "").trim());
  const intro = "O pregoeiro escreveu no chat de um pregão que você acompanha:";
  const objeto = `${p.objeto || "Licitação"}${p.numero ? ` (${p.numero})` : ""}`;
  const botao = (href, texto) => `<p style="margin:16px 0 0 0;"><a href="${esc(href)}" style="display:inline-block;background:#0B1F4B;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:999px;">${esc(texto)}</a></p>`;
  return {
    subject: `💬 Pregoeiro escreveu no chat — ${quem.slice(0, 90)}`,
    textbody: `Olá, ${nome}!\n\n${intro}\n- ${objeto}\n\n${linhas.map((l) => `  - ${l}\n`).join("")}${portal ? `\nAbrir o chat no portal: ${portal}\n` : ""}\nAbrir o processo: ${link}\n`,
    htmlbody: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:22px;color:#0B1F4B;max-width:600px;margin:0 auto;padding:24px 20px;">`
      + `<div style="font-size:19px;font-weight:bold;padding:0 0 10px 0;border-bottom:3px solid #22D3EE;">LicitaPlena</div>`
      + `<p style="font-size:22px;font-weight:bold;margin:18px 0 10px 0;">Pregoeiro escreveu no chat</p><p>Olá, ${esc(nome)}!</p><p>${intro}</p>`
      + `<div style="background:#F1F5FB;border-radius:10px;padding:14px 16px;"><strong>${esc(objeto)}</strong><ul style="margin:10px 0 0 0;padding:0 0 0 18px;">${linhas.map((l) => `<li style="margin:0 0 6px 0;">${esc(l)}</li>`).join("")}</ul></div>`
      + `${portal ? botao(portal, "Abrir o chat no portal") : ""}${botao(link, "Abrir o processo no LicitaPlena")}`
      + `<p style="font-size:12px;color:#5B6B8C;margin:22px 0 0 0;">Você recebe este aviso porque cadastrou este processo no LicitaPlena.</p></div>`,
  };
}

async function avisarEmail(avisos, { rest, env, fetchFn, site, contar }) {
  const token = normalizarTokenZepto(env.ZEPTOMAIL_TOKEN);
  if (!token) return 0;
  // Uma leitura por chamada para todos os destinatários (não por processo): cabe no teto de subrequisições.
  const u = lista(avisos.map((a) => a.p.criado_por));
  const [clientes, prefs] = await Promise.all([
    rest(`clientes?id=in.${u}&select=id,nome,empresa,email`),
    // Coluna email_aviso_chat ainda não criada ou falha na leitura: segue com o e-mail da conta (como o robô).
    rest(`avisos_celular_preferencias?usuario_id=in.${u}&select=usuario_id,email_aviso_chat`).catch(() => []),
  ]);
  const porProcesso = new Map();
  for (const a of avisos) porProcesso.set(a.p.id, [...(porProcesso.get(a.p.id) || []), a.m]);
  let enviados = 0;
  for (const [processoId, todas] of porProcesso) {
    const p = avisos.find((a) => a.p.id === processoId).p;
    // null = contador fora do ar: libera, como os outros tetos do projeto (_auth.js).
    if ((await contar(`email-chat:${p.criado_por}`, "aviso-chat-email")) > MAX_EMAILS_DIA) continue;
    const ids = `operacao_monitor_mudancas?id=in.${lista(todas.map((m) => m.id))}`;
    // PATCH condicional: só as linhas que esta chamada ganhou; as outras o robô já avisou.
    const ganhas = new Set(((await rest(`${ids}&avisado_em=is.null&select=id`, { method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ avisado_em: new Date().toISOString() }) })) || []).map((x) => x.id));
    const mudancas = todas.filter((m) => ganhas.has(m.id));
    if (!mudancas.length) continue;
    let ok = false;
    try {
      const cliente = (clientes || []).find((c) => c.id === p.criado_por);
      const pref = (prefs || []).find((x) => x.usuario_id === p.criado_por);
      const email = String(pref?.email_aviso_chat || "").trim() || cliente?.email;
      const nome = cliente?.empresa || cliente?.nome || "Cliente";
      if (emailValido(email)) {
        const r = await fetchFn(ZEPTOMAIL_URL, { method: "POST", signal: globalThis.AbortSignal.timeout(10000),
          headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Zoho-enczapikey ${token}` },
          body: JSON.stringify({ from: REMETENTE, reply_to: [{ address: RESPONDER_PARA, name: "LicitaPlena" }],
            to: [{ email_address: { address: email, name: nome } }], ...montarEmail(nome, p, mudancas, site) }) });
        ok = r.ok;
        if (!ok) console.error("aviso-chat: ZeptoMail HTTP", r.status); // nunca o e-mail nem o texto
      }
    } catch (e) {
      console.error("aviso-chat: e-mail falhou:", e.message);
    }
    if (ok) enviados++;
    else await rest(`operacao_monitor_mudancas?id=in.${lista(mudancas.map((m) => m.id))}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ avisado_em: null }) }).catch(() => {});
  }
  return enviados;
}

// mudancas: linhas recém-gravadas de operacao_monitor_mudancas ({id, processo_id, resumo, detalhe, alerta}).
// rest(caminho, opcoes) -> JSON (ou null). Devolve quantos avisos saíram por canal; falha de um canal não derruba o outro.
async function avisarNaHora(mudancas, { rest, env = process.env, fetchFn = (...a) => fetch(...a), push = enviarPush, contar = contarUso } = {}) {
  const saida = { push: 0, email: 0 };
  const novas = (mudancas || []).filter((m) => m?.alerta && m.id && m.processo_id).slice(0, MAX_POR_CHAMADA);
  if (!novas.length) return saida;
  const procs = (await rest(`operacao_processos?id=in.${lista(novas.map((m) => m.processo_id))}&select=id,objeto,orgao,numero,criado_por,organizacao_id,empresa_id`)) || [];
  const criadores = procs.map((p) => p.criado_por).filter(Boolean);
  if (!criadores.length) return saida;
  const membros = await rest(`operacao_membros?usuario_id=in.${lista(criadores)}&select=organizacao_id,usuario_id,empresa_id`);
  const avisos = novas.map((m) => ({ m, p: procs.find((p) => p.id === m.processo_id) })).filter((a) => temAcesso(membros, a.p));
  if (!avisos.length) return saida;
  const contexto = { rest, env, fetchFn, push, contar, site: env.SITE_URL || "https://licitaplena.com.br" };
  const [p, e] = await Promise.allSettled([avisarPush(avisos, contexto), avisarEmail(avisos, contexto)]);
  for (const r of [p, e]) if (r.status === "rejected") console.error("aviso-chat:", r.reason?.message);
  return { push: p.status === "fulfilled" ? p.value : 0, email: e.status === "fulfilled" ? e.value : 0 };
}

module.exports = { avisarNaHora, montarEmail, dadosDoPush };
