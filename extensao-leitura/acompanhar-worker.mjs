// Service worker do modo "Acompanhar chat". Só reage a mensagens do script injetado na aba (chrome.runtime.onMessage):
// mostra a notificação, põe o badge e, se o usuário ligou "gravar", envia a mensagem pela aba do LicitaPlena.
// Não faz requisição: o único envio é o enviarNaPagina, executado NA aba do LicitaPlena (mesma regra do modo "Gravar
// pregão"). Reconexão: se a aba acompanhada recarregar (o portal pede isso no dia da sessão), espera a página terminar
// de carregar e injeta o vigia de novo, sem navegar nem recarregar nada. Precisa da permissão opcional do portal (pedida
// no clique "Acompanhar"); sem ela, avisa "parei" como antes. Estado por aba em chrome.storage.session (o service worker
// do MV3 dorme depois de 30 s sem evento; storage.session some quando o navegador fecha). Ver README.
// Aviso na hora (0.6.0): cada mensagem nova do pregoeiro entra numa fila guardada na sessão e vai na mesma hora para
// /api/chat-extensao (que dispara push e e-mail). Falhou (sem aba do LicitaPlena, sem rede, sessão vencida): fica na
// fila e é reenviada a cada sinal de vida do vigia (3 s) e a cada ronda do alarme (30 s). O servidor ignora repetida.
// Quem acorda o worker: as mensagens do vigia (cada evento renova os 30 s) e o chrome.alarms de 30 s (mínimo desde o
// Chrome 120), que também percebe aba que parou de dar sinal de vida. Não há "keepalive" artificial.
import { vigiarChat } from './acompanhar-chat.mjs';
import { PREFIXO_ABA, SEM_PULSO_MS } from './acompanhar-estado.mjs';
import { origensPlataforma, vigiarChatPlataforma } from './chat-plataformas.mjs';
import { PORTAL, origensLicitaPlena } from './diagnostico.mjs';
import { enviarNaPagina, lerPaginaPregao } from './pregao-leitor.mjs';

const PREFIXO = 'lp-chat';
const ALARME = 'lp-vigia';
const ENTRE_GRAVACOES_MS = 30e3;
const ENTRE_ENVIOS_MS = 5e3; // reenvio da fila: no máximo 1 tentativa a cada 5 s por aba
// Servidor recusou sem ser pelo formato (403 sem acesso, 429 limite, 502 fora do ar): insistir a cada 5 s só piora.
// Espera cresce a cada recusa seguida e volta ao normal no primeiro envio aceito. Sem login (401), sem rede ou sem
// aba do LicitaPlena não recua: é o usuário entrando ou a rede voltando, e a mensagem tem de sair logo.
export const RECUO_MS = [5e3, 15e3, 60e3, 300e3];
const MAX_FILA = 100; // mesmo teto de mensagens por chamada do servidor
const REINJETAR_MAX_MS = 10e3; // aba congelada não responde ao executeScript: desiste e avisa
const VOLTA = ' Quando a sala do pregão abrir de novo nesta aba, volto a vigiar sozinho.';
const PAROU = {
  saiu: 'A aba saiu da página do pregão (ou foi recarregada/fechada).',
  sessao: 'A sessão do portal caiu: entre de novo no portal.',
  recarregou: 'A aba recarregou ou saiu da página do pregão e não consegui voltar a acompanhar. Abra o pregão e clique "Acompanhar" de novo.',
  sem_resposta: 'A aba do pregão parou de responder (o navegador pode ter suspendido a aba). Clique na aba do pregão para acordar.',
  fechou: 'A aba do pregão foi fechada.',
  extensao: 'A extensão foi recarregada.',
};

export function textoAlerta(itens) {
  const imp = itens.filter(i => i.importante);
  const foco = imp[0] || itens[0];
  const motivos = [...new Set(imp.flatMap(i => [...(i.citaEmpresa ? ['cita sua empresa'] : []), ...i.motivos]))];
  return {
    title: imp.length ? `IMPORTANTE — pregoeiro: ${motivos.join(', ')}` : 'Pregoeiro escreveu no chat',
    message: `${foco.hora ? `${foco.hora} — ` : ''}${foco.trecho}`.slice(0, 300),
    contextMessage: itens.length > 1 ? `${itens.length} mensagens novas` : undefined,
    importante: imp.length > 0,
  };
}

const RECONECTAR_MAX = 5; // recargas em 10 min; depois disso, para e avisa (portal em loop)
const JANELA_RECARGAS_MS = 10 * 60e3;
const chaveMsg = x => `${x.data_hora}|${x.texto}`;
const juntar = (fila, novas) => [...new Map([...(fila || []), ...novas].map(x => [chaveMsg(x), x])).values()].slice(-MAX_FILA);

export function criarWorkerAcompanhar(chrome) {
  const falhouGravar = new Set();
  const sessao = chrome.storage?.session;
  const chaveAba = tabId => `${PREFIXO_ABA}${tabId}`;
  const lerAba = async tabId => (sessao ? (await sessao.get(chaveAba(tabId)))[chaveAba(tabId)] : null) || null;
  const guardarAba = (tabId, v) => sessao?.set({ [chaveAba(tabId)]: v });
  const esquecerAba = tabId => sessao?.remove(chaveAba(tabId));
  // Ler-mudar-gravar em série: sinal de vida, mensagens e recarga chegam juntos e um não pode apagar o que o outro
  // gravou. f recebe o registro atual e devolve o novo (ou null para não mexer).
  let serie = Promise.resolve();
  const mudarAba = (tabId, f) => {
    const p = serie.then(async () => { const novo = f(await lerAba(tabId)); if (novo) await guardarAba(tabId, novo); return novo || null; });
    serie = p.catch(() => {});
    return p;
  };
  const ultimaGravacao = new Map();
  // Em memória: se o worker dormir, o recuo recomeça do zero (a ronda de 30 s é o piso nesse caso).
  const ultimoEnvio = new Map();
  const recuoAte = new Map();
  const recusas = new Map();
  const podeReenviar = tabId => Date.now() >= (recuoAte.get(tabId) || 0);
  const enviando = new Set();
  // Contador no ícone: o da aba (só aparece com ela à frente) e o geral (aparece em qualquer aba).
  const badge = (tabId, text, color, geral) => {
    if (geral !== undefined) chrome.action.setBadgeText({ text: geral });
    chrome.action.setBadgeText({ tabId, text });
    if (color) chrome.action.setBadgeBackgroundColor({ tabId, color });
  };
  const avisar = (tabId, opts) => chrome.notifications.create(`${PREFIXO}:${tabId}:${Date.now()}`, {
    type: 'basic', iconUrl: 'icone.png', priority: 2, ...opts,
  });
  const falha = (tabId, motivo) => {
    if (falhouGravar.has(tabId)) return;
    falhouGravar.add(tabId);
    avisar(tabId, { title: 'Não gravei no LicitaPlena', message: motivo, silent: true });
  };
  const temPermissao = async a => Boolean(await chrome.permissions?.contains?.({ origins: a.plataforma ? origensPlataforma(a.plataforma) : [PORTAL] }));
  // Aba vigiada e aba do LicitaPlena não podem ser descartadas pelo "economia de memória" do navegador.
  const manterViva = tabId => { try { chrome.tabs.update?.(tabId, { autoDiscardable: false })?.catch?.(() => {}); } catch { /* aba fechada */ } };

  // Base compartilhada do Compras.gov (/api/pregao-gravado). quieto: o chat já vai por gravarChat; falha aqui não avisa.
  async function gravar(tabId, quieto = false) {
    const agora = Date.now();
    if (agora - (ultimaGravacao.get(tabId) || 0) < ENTRE_GRAVACOES_MS) return;
    ultimaGravacao.set(tabId, agora);
    const falhar = motivo => { if (!quieto) falha(tabId, motivo); };
    try {
      const exec = async (alvo, func, args = []) => (await chrome.scripting.executeScript({ target: { tabId: alvo, frameIds: [0] }, func, args }))?.[0]?.result;
      const leitura = await exec(tabId, lerPaginaPregao);
      if (leitura?.status !== 'ok') return falhar('Só a página pública "Acompanhar contratação" pode ser gravada; a sala de disputa não.');
      const [lp] = await chrome.tabs.query({ url: origensLicitaPlena(chrome.runtime.getManifest()) });
      if (!lp) return falhar('Abra o LicitaPlena (logado) em outra aba.');
      const pregao = { ...leitura }; delete pregao.status; delete pregao.pendentes;
      const r = await exec(lp.id, enviarNaPagina, [pregao]);
      if (!r?.ok) falhar(r?.erro || 'O LicitaPlena não aceitou a gravação.');
    } catch { falhar('Falha ao ler ou enviar. O alerta continua funcionando.'); }
  }

  // Manda as mensagens novas do órgão (já lidas pelo vigia) para /api/chat-extensao, pela aba do LicitaPlena. O servidor
  // liga ao processo do CRM e dali sai, na hora, o aviso no celular e no e-mail. Guarda na fila ANTES de enviar: se o
  // worker dormir ou a rede cair, o próximo sinal de vida reenvia. Chamada sem itens = só reenviar a fila.
  async function gravarChat(tabId, m) {
    const novas = (m?.itens || []).map(i => i.mensagem).filter(Boolean);
    const a = (novas.length && await mudarAba(tabId, x => x && { ...x, fila: juntar(x.fila, novas) })) || await lerAba(tabId);
    const corpo = { plataforma: m?.plataforma || a?.plataforma || 'comprasgov', link: m?.link || a?.link, mensagens: a?.fila?.length ? a.fila : novas };
    if (!corpo.link || !corpo.mensagens.length || enviando.has(tabId)) return;
    enviando.add(tabId);
    ultimoEnvio.set(tabId, Date.now());
    let r = null;
    try {
      const [lp] = await chrome.tabs.query({ url: origensLicitaPlena(chrome.runtime.getManifest()) });
      if (!lp) falha(tabId, 'Abra o LicitaPlena (logado) em outra aba. A mensagem fica guardada e vai assim que ele abrir.');
      else {
        manterViva(lp.id);
        r = (await chrome.scripting.executeScript({ target: { tabId: lp.id, frameIds: [0] }, func: enviarNaPagina, args: [corpo, '/api/chat-extensao'] }))?.[0]?.result || { ok: false };
      }
    } catch { falha(tabId, 'Falha ao enviar. O alerta no computador continua funcionando e tento de novo em instantes.'); }
    enviando.delete(tabId);
    if (!r) return;
    if (r.ok || r.status === 400 || r.status === 413) { recusas.delete(tabId); recuoAte.delete(tabId); }
    else if (r.status >= 402) {
      const n = (recusas.get(tabId) || 0) + 1;
      recusas.set(tabId, n);
      recuoAte.set(tabId, Date.now() + RECUO_MS[Math.min(n, RECUO_MS.length) - 1]);
    }
    // Aceita, ou recusada pelo formato (repetir não muda): sai da fila. Sem login, sem rede ou limite: fica e repete.
    if (r.ok || r.status === 400 || r.status === 413) {
      const idas = new Set(corpo.mensagens.map(chaveMsg));
      await mudarAba(tabId, x => (x?.fila?.length ? { ...x, fila: x.fila.filter(y => !idas.has(chaveMsg(y))) } : null));
    }
    if (!r.ok) falha(tabId, r.erro || 'O LicitaPlena não aceitou a gravação.');
    else if (r.processos) falhouGravar.delete(tabId);
    else falha(tabId, corpo.plataforma === 'comprasgov'
      ? 'Não achei este pregão nos seus processos do LicitaPlena. Cadastre o processo com o link do Compras.gov para o aviso chegar no celular e no e-mail.'
      : 'Cole o link desta página no processo do CRM para o aviso chegar no celular e no e-mail.');
  }

  chrome.runtime.onMessage.addListener((m, remetente) => {
    const tabId = remetente?.tab?.id;
    if (remetente?.id !== chrome.runtime.id || tabId === undefined || !m || typeof m !== 'object') return;
    if (m.tipo === 'iniciou') {
      falhouGravar.delete(tabId); badge(tabId, 'ON', '#188038');
      manterViva(tabId);
      chrome.alarms?.create(ALARME, { periodInMinutes: 0.5 });
      let reconexao = false;
      void mudarAba(tabId, a => {
        reconexao = Boolean(a?.recarregando);
        return { compra: m.compra, plataforma: m.plataforma || null, link: m.link || null, titulo: String(m.titulo || '').slice(0, 80), som: !!m.som, gravar: !!m.gravar,
          empresaCnpj: m.empresaCnpj || '', empresaNome: m.empresaNome || '', recargas: a?.recargas || 0, ultimaRecarga: a?.ultimaRecarga || 0,
          fila: a?.compra === m.compra ? a.fila || [] : [], ultimaLeitura: Date.now() };
      }).then(() => {
        if (reconexao && !m.jaNaTela) avisar(tabId, { title: 'Voltei a acompanhar, mas não vejo o chat', message: 'A página recarregou e o chat fechou. Abra de novo o chat do fornecedor/item na página.', requireInteraction: true, silent: !m.som });
      });
    }
    else if (m.tipo === 'pulso') {
      void mudarAba(tabId, a => a && { ...a, ultimaLeitura: Date.now() }).then(a => {
        if (a?.fila?.length && podeReenviar(tabId) && Date.now() - (ultimoEnvio.get(tabId) || 0) >= ENTRE_ENVIOS_MS) void gravarChat(tabId, null);
      });
    }
    else if (m.tipo === 'visto') badge(tabId, 'ON', '#188038', '');
    else if (m.tipo === 'mensagens' && Array.isArray(m.itens) && m.itens.length) {
      const { importante, ...texto } = textoAlerta(m.itens);
      const n = String(Math.min(m.naoLidas || m.itens.length, 99));
      badge(tabId, n, importante ? '#d93025' : '#2255e0', n);
      avisar(tabId, { ...texto, silent: !m.som, requireInteraction: importante });
      if (m.gravar) {
        if (m.link) void gravarChat(tabId, m);
        if (!m.plataforma) void gravar(tabId, Boolean(m.link));
      }
    } else if (m.tipo === 'parou') {
      if (m.motivo === 'voce') { badge(tabId, '', undefined, ''); void esquecerAba(tabId); return; }
      if (m.motivo === 'recarregou') { void marcarRecarga(tabId, m); return; }
      void esperarVolta(tabId, m.motivo, m.som);
    }
  });
  const parou = (tabId, motivo, som) => {
    void esquecerAba(tabId);
    badge(tabId, 'OFF', '#5f6368');
    avisar(tabId, { title: 'Parei de acompanhar este pregão', message: PAROU[motivo] || 'O acompanhamento terminou.', requireInteraction: true, silent: !som });
  };
  // Sessão caiu, a aba saiu da sala ou parou de responder: com a permissão do portal, guarda a aba "esperando" e volta
  // sozinho quando a sala abrir de novo nela (reconectar). Avisa uma vez só. Sem a permissão, encerra como antes.
  async function esperarVolta(tabId, motivo, som) {
    const a = await lerAba(tabId);
    if (!a || !await temPermissao(a)) return parou(tabId, motivo, som);
    if (a.esperando) return;
    await mudarAba(tabId, x => x && { ...x, esperando: motivo, recarregando: x.recarregando || Date.now() });
    badge(tabId, 'OFF', '#5f6368');
    avisar(tabId, { title: motivo === 'sessao' ? 'Sessão do portal caiu, entre de novo' : 'Parei de acompanhar este pregão',
      message: `${motivo === 'recarregou' ? PAROU.saiu : PAROU[motivo] || 'O acompanhamento terminou.'}${VOLTA}`, requireInteraction: true, silent: !som });
  }
  async function marcarRecarga(tabId, m) {
    const a = await lerAba(tabId);
    const agora = Date.now();
    const recargas = a && agora - a.ultimaRecarga < JANELA_RECARGAS_MS ? a.recargas : 0;
    const pode = a && recargas < RECONECTAR_MAX && await temPermissao(a);
    if (!pode) return parou(tabId, 'recarregou', m.som);
    badge(tabId, '…', '#f29900');
    await mudarAba(tabId, x => x && { ...x, recarregando: agora, ultimaRecarga: agora, recargas: recargas + 1 });
  }
  // Página de login no lugar da sala = a sessão do portal caiu (tabs.get só mostra a URL com a permissão do portal).
  const pareceLogin = async tabId => { try { return /login|logout|acesso\.gov|sso\.|autentic/i.test((await chrome.tabs.get(tabId)).url || ''); } catch { return false; } };
  // Fim do carregamento (ou troca de rota) da aba que estava sendo acompanhada: injeta o vigia de novo (o usuário já
  // autorizou). soEsperando: troca de rota sem recarregar só interessa a quem está esperando a sala voltar.
  async function reconectar(tabId, { soEsperando = false, motivoFalha = null } = {}) {
    const a = await lerAba(tabId);
    if (!a?.recarregando || (soEsperando && !a.esperando)) return;
    let r = null;
    try {
      const limite = new Promise(res => { setTimeout(res, REINJETAR_MAX_MS)?.unref?.(); });
      r = (await Promise.race([chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: a.plataforma ? vigiarChatPlataforma : vigiarChat,
        args: [{ chave: a.compra, empresaCnpj: a.empresaCnpj, empresaNome: a.empresaNome, som: a.som, gravar: a.gravar, desde: a.recarregando }] }), limite]))?.[0]?.result;
    } catch { /* página de erro do navegador, sem permissão ou aba fechada */ }
    if (r?.status === 'iniciado' || a.esperando) return; // voltou (o "iniciou" refaz o registro) ou segue esperando calado
    await esperarVolta(tabId, motivoFalha || (await pareceLogin(tabId) ? 'sessao' : 'recarregou'), a.som);
  }
  // Ronda do alarme (30 s): reenvia fila parada e tenta acordar aba que ficou sem sinal de vida.
  async function ronda() {
    const abas = Object.entries(sessao ? await sessao.get(null) : {}).filter(([k]) => k.startsWith(PREFIXO_ABA));
    if (!abas.length) return void chrome.alarms?.clear(ALARME);
    for (const [k, a] of abas) {
      const tabId = Number(k.slice(PREFIXO_ABA.length));
      if (a.fila?.length && podeReenviar(tabId)) void gravarChat(tabId, null);
      if (a.esperando || a.recarregando || Date.now() - (a.ultimaLeitura || 0) < SEM_PULSO_MS) continue;
      void mudarAba(tabId, x => x && { ...x, recarregando: x.ultimaLeitura || Date.now() }).then(() => reconectar(tabId, { motivoFalha: 'sem_resposta' }));
    }
  }
  chrome.alarms?.onAlarm.addListener(al => { if (al.name === ALARME) void ronda(); });
  chrome.tabs.onUpdated?.addListener((tabId, info) => {
    if (info.status === 'complete') void reconectar(tabId);
    else if (info.url) void reconectar(tabId, { soEsperando: true });
  });
  chrome.tabs.onRemoved?.addListener(tabId => { void lerAba(tabId).then(a => { if (a) { void esquecerAba(tabId); if (a.recarregando) avisar(tabId, { title: 'Parei de acompanhar este pregão', message: PAROU.fechou, silent: !a.som }); } }); });
  chrome.notifications.onClicked.addListener(async id => {
    const tabId = Number(id.split(':')[1]);
    if (!id.startsWith(`${PREFIXO}:`) || !Number.isInteger(tabId)) return;
    try {
      const aba = await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(aba.windowId, { focused: true });
    } catch { /* aba já fechada */ }
    chrome.notifications.clear(id);
  });
  return { gravar, gravarChat, reconectar, ronda };
}

if (globalThis.chrome?.runtime?.onMessage && globalThis.chrome.notifications) criarWorkerAcompanhar(globalThis.chrome);
