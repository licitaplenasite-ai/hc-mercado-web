/* global module, localStorage, Notification, fetch */
// "🔔 Vigiar chat do pregoeiro" no dossiê de processos.html (plano: _historico/plano-ativar-chat-simples-20261203.md).
// Um clique grava operacao_processos.chat_vigiar (supabase/chat_vigia_auto_20261203.sql). Daí o banco liga o vigia sozinho
// uns 10 min antes da sessão (pg_cron), sem ninguém abrir o GitHub. A janela pede sempre o e-mail do aviso (já preenchido,
// com "Enviar e-mail de teste") e, só quando faltam, a data
// da sessão (sem ela o banco não sabe quando ligar) e o link do portal (sem ele o robô não sabe onde ler).
// Selo: "nuvem" (Compras.gov pelo Serpro, Portal de Compras Públicas, Compras RJ) ou "precisa da extensão" (demais
// portais, que exigem captcha: só o computador ligado com a extensão lê). Convite ao aviso no celular: 1 vez por aparelho,
// pela gaveta que já existe (avisos-celular.js). Texto do banco entra por textContent.
(function (raiz) {
  'use strict';
  // Regra nossa (P0001), permissão e sessão em português; o resto do banco vira o texto padrão (detalhe só no console).
  const amigavel = (e, padrao) => (e?.code === 'P0001' && e.message ? e.message : e?.code === '42501' ? 'Sem permissão para isso. Peça acesso ao responsável da conta.' : e?.code === 'PGRST301' || /JWT/i.test(e?.message || '') ? 'Sua sessão expirou. Entre de novo.' : padrao);
  const CONVITE = 'lp-vigia-convite-celular';

  // Mesma regra dos robôs (scripts/chat_portais.js inicioDaSessao): a mais tarde entre o PNCP e a data do CRM.
  function sessaoDe(processo, monitor) {
    const t = [processo?.data_sessao, monitor?.encerramento_propostas].map((d) => Date.parse(d || '')).filter(Number.isFinite);
    return t.length ? new Date(Math.max(...t)).toISOString() : null;
  }

  // Onde o chat deste processo é lido. Espelha fonteDoLink (chat_portais.js), linkRj (chat_portais_rj.js) e o id_compra
  // do monitor (chat_comprasgov_serpro.js).
  function portalDe(processo, monitor) {
    let u = null;
    try { u = new URL(String(processo?.url_origem || monitor?.link_portal || '').trim()); } catch { /* sem link */ }
    const h = u && /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : '';
    if (/^\d{17}$/.test(monitor?.id_compra || '') || /(^|\.)(compras\.gov\.br|comprasnet\.gov\.br|cnetmobile\.estaleiro\.serpro\.gov\.br)$/.test(h)
      || (!h && /compras\.?gov|comprasnet/i.test(processo?.sistema || ''))) return { portal: 'Compras.gov', nuvem: true, link: true };
    if (h === 'www.portaldecompraspublicas.com.br' && /^\/processos\//.test(u.pathname)) return { portal: 'Portal de Compras Públicas', nuvem: true, link: true };
    if (/^(www\.)?compras\.rj\.gov\.br$/.test(h)) return { portal: 'Compras RJ', nuvem: true, link: true };
    if (h) return { portal: h.replace(/^www\./, ''), nuvem: false, link: true };
    return { portal: processo?.sistema || null, nuvem: false, link: false };
  }

  // O que a janela precisa perguntar (no máximo 2 campos).
  const faltando = (processo, monitor) => ({ data: !sessaoDe(processo, monitor), link: !portalDe(processo, monitor).link });

  function dataHora(v) {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }) : '';
  }

  // Textos do selo (puros: testados em vigiar-chat-ui.test.js).
  function selo(processo, monitor) {
    if (!processo?.chat_vigiar) return null;
    const sessao = sessaoDe(processo, monitor), p = portalDe(processo, monitor);
    return {
      titulo: sessao ? `🔔 Vigia marcado: liga sozinho uns 10 min antes da sessão (${dataHora(sessao)}, horário de Brasília)` : '🔔 Vigia marcado: falta a data da sessão',
      nuvem: p.nuvem,
      fonte: p.nuvem ? `Nuvem: ${p.portal} é lido pelo LicitaPlena, sem precisar do seu computador ligado.`
        : `Precisa da extensão: ${p.portal ? `neste portal (${p.portal})` : 'neste portal'} o chat só é lido com o computador ligado e a extensão do LicitaPlena aberta no pregão.`,
    };
  }

  function el(doc, tag, classe, texto) {
    const e = doc.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  // Campo "Quando é a sessão? (horário de Brasília)" -> ISO. O rótulo diz Brasília, então lê como -03:00 (sem horário de
  // verão) e não pelo relógio do aparelho: em Manaus (-04:00) a sessão das 9h ficava às 10h e o vigia começava 1 h atrasado,
  // com as mensagens da 1ª hora entrando como histórico, sem aviso.
  const brasiliaParaIso = (v) => {
    // datetime-local pode trazer segundos e milissegundos ("2026-12-29T09:00:30.5").
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(v || '') ? `${v.length === 16 ? `${v}:00` : v}-03:00` : '');
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  };

  // Mesmo formato aceito pelo banco (definir_email_aviso_chat) e pela rota do e-mail de teste.
  const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim()) && String(e).trim().length <= 254;

  // Janela: e-mail do aviso SEMPRE (decisão do dono, 03/12: e-mail é o canal principal), mais a data e o link só quando
  // faltam. enviarTeste(email) manda o e-mail de teste na hora. Devolve { email, data_sessao?, url_origem? } ou null.
  function perguntar(doc, falta, { email = '', enviarTeste } = {}) {
    return new Promise((resolver) => {
      const d = el(doc, 'dialog', 'lp-vigia-janela');
      const f = el(doc, 'form');
      f.method = 'dialog';
      f.append(el(doc, 'h2', '', 'Vigiar chat do pregoeiro'));
      const campo = (rotulo, attrs) => { const l = el(doc, 'label', '', rotulo); const i = Object.assign(doc.createElement('input'), attrs); i.required = true; l.append(i); f.append(l); return i; };
      const mail = campo('E-mail do aviso', { type: 'email', name: 'email_aviso_chat', value: email, autocomplete: 'email', maxLength: 254 });
      f.append(el(doc, 'p', 'nota', 'Você vai receber aqui cada mensagem do pregoeiro.'));
      const teste = el(doc, 'button', 'btn', 'Enviar e-mail de teste');
      teste.type = 'button';
      const retorno = el(doc, 'p', 'nota');
      retorno.setAttribute('role', 'status');
      f.append(teste, retorno);
      teste.addEventListener('click', async () => {
        if (!emailValido(mail.value)) { retorno.textContent = 'Confira o e-mail: ele parece incompleto.'; return; }
        teste.disabled = true;
        retorno.textContent = 'Enviando…';
        try { retorno.textContent = await enviarTeste(mail.value.trim()); } catch (e) { retorno.textContent = e.message; }
        teste.disabled = false;
      });
      const data = falta.data ? campo('Quando é a sessão? (horário de Brasília)', { type: 'datetime-local', name: 'data_sessao' }) : null;
      const link = falta.link ? campo('Cole o link do pregão no portal', { type: 'url', name: 'url_origem', placeholder: 'https://…' }) : null;
      const acoes = el(doc, 'div', 'acoes-dossie');
      const cancelar = el(doc, 'button', 'btn', 'Cancelar'); cancelar.type = 'button';
      const salvar = el(doc, 'button', 'btn primario', 'Salvar'); salvar.type = 'submit';
      acoes.append(cancelar, salvar);
      f.append(acoes);
      d.append(f);
      let resposta = null;
      cancelar.addEventListener('click', () => d.close());
      f.addEventListener('submit', (ev) => {
        if (!emailValido(mail.value)) { ev.preventDefault(); retorno.textContent = 'Confira o e-mail: ele parece incompleto.'; return; }
        resposta = { email: mail.value.trim().toLowerCase() };
        if (data) resposta.data_sessao = brasiliaParaIso(data.value);
        if (link) resposta.url_origem = link.value.trim();
      });
      d.addEventListener('close', () => { d.remove(); resolver(resposta); });
      doc.body.append(d);
      d.showModal();
    });
  }

  // "Enviar e-mail de teste": rota que já manda e-mail do LicitaPlena, em modo próprio (texto fixo, 3 por dia).
  async function enviarTesteEmail(sb, email) {
    const t = (await sb.auth.getSession())?.data?.session?.access_token;
    if (!t) throw new Error('Entre na sua conta de novo para enviar o teste.');
    const r = await fetch('/api/enviar-resumo-edital', { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'teste_chat', destino: email }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'Não foi possível enviar o teste agora.');
    return j.mensagem || 'E-mail de teste enviado. Confira a caixa de entrada e o spam.';
  }

  // E-mail já escolhido (preferências do aviso) ou o da conta.
  async function emailAtual(sb) {
    try {
      const r = await sb.from('avisos_celular_preferencias').select('email_aviso_chat').maybeSingle();
      if (r.data?.email_aviso_chat) return r.data.email_aviso_chat;
    } catch { /* coluna ainda não criada: usa o da conta */ }
    try { return (await sb.auth.getUser())?.data?.user?.email || ''; } catch { return ''; }
  }

  // Convite ao aviso no celular: só 1 vez por aparelho e só se este aparelho ainda não deu permissão.
  function convidarCelular({ armazenamento = localStorage, permissao = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
    gaveta = raiz.LicitaPlenaCelular, confirmar = (t) => raiz.confirm(t) } = {}) {
    try {
      if (permissao === 'granted' || !gaveta || armazenamento.getItem(CONVITE)) return false;
      armazenamento.setItem(CONVITE, String(Date.now()));
    } catch { return false; }
    if (!confirmar('Quer o aviso no celular quando o pregoeiro escrever?')) return false;
    gaveta.abrir();
    return true;
  }

  async function carregarMonitor(sb, processoId) {
    try {
      const r = await sb.from('operacao_monitor_processos').select('id_compra,link_portal,encerramento_propostas').eq('processo_id', processoId).maybeSingle();
      return r.error ? null : r.data;
    } catch { return null; } // sem monitor: usa só o processo
  }

  // Liga ou desliga o vigia (dossiê e cartão do Boletim/Encontrar usam este mesmo caminho). true = gravou.
  async function alternarVigia({ sb, doc, processo, monitor, aviso, linkSeguro = (x) => x }) {
    const ligar = !processo.chat_vigiar;
    const patch = { chat_vigiar: ligar };
    if (ligar) {
      const r = await perguntar(doc, faltando(processo, monitor), { email: await emailAtual(sb), enviarTeste: (e) => enviarTesteEmail(sb, e) });
      if (!r) return false;
      if (r.url_origem) {
        const seguro = linkSeguro(r.url_origem);
        if (!seguro) { aviso('Esse link não parece o endereço do pregão no portal (cole o endereço completo, começando com https://).', 'erro'); return false; }
        patch.url_origem = seguro;
      }
      if (r.data_sessao) patch.data_sessao = r.data_sessao;
      const salvo = await sb.rpc('definir_email_aviso_chat', { p_email: r.email });
      if (salvo.error) { console.warn('Vigiar chat: e-mail', salvo.error); aviso(amigavel(salvo.error, 'Não foi possível guardar o e-mail do aviso. Tente de novo.'), 'erro'); return false; }
    }
    const { error } = await sb.from('operacao_processos').update({ ...patch, atualizado_em: new Date().toISOString() }).eq('id', processo.id);
    if (error) { console.warn('Vigiar chat', error); aviso(amigavel(error, `Não foi possível ${ligar ? 'marcar o vigia' : 'parar o vigia'}. Tente de novo.`), 'erro'); return false; }
    Object.assign(processo, patch);
    aviso(ligar ? 'Vigia marcado. Ele liga sozinho uns 10 minutos antes da sessão, e cada mensagem do pregoeiro chega no seu e-mail.' : 'Vigia desligado para este processo.', 'info');
    if (ligar) convidarCelular();
    return true;
  }

  // Cartão do Boletim/Encontrar: inexigibilidade e credenciamento não têm sessão com chat, e edital encerrado
  // há mais de 7 dias já passou da disputa (a sessão pode vir dias depois do fim das propostas).
  function vigiaFazSentido(r, agora = Date.now()) {
    if (!r || /inexigib|credenciamento/i.test(`${r.modalidadeNome || ''} ${r.modalidade || ''}`)) return false;
    const fim = Date.parse(r.encerramento || '');
    return !Number.isFinite(fim) || fim >= agora - 7 * 86400000;
  }

  // Liga o dossiê: botão + selo dentro de alvo. recarregar() relê os processos da página depois de gravar.
  async function montar({ sb, alvo, processo, aviso, recarregar, linkSeguro = (x) => x }) {
    const doc = alvo.ownerDocument;
    const monitor = await carregarMonitor(sb, processo.id);
    const desenhar = () => {
      const caixa = el(doc, 'div', 'card lp-vigia');
      const botao = el(doc, 'button', processo.chat_vigiar ? 'btn' : 'btn primario', processo.chat_vigiar ? 'Parar de vigiar' : '🔔 Vigiar chat do pregoeiro');
      botao.type = 'button';
      botao.dataset.vigiarChat = processo.id;
      caixa.append(botao);
      const s = selo(processo, monitor);
      if (s) {
        caixa.append(el(doc, 'p', '', s.titulo));
        const fonte = el(doc, 'p', s.nuvem ? 'nota lp-vigia-nuvem' : 'nota lp-vigia-extensao', s.fonte);
        if (!s.nuvem) { const a = el(doc, 'a', '', ' Instalar a extensão'); a.href = 'extensao.html'; fonte.append(a); }
        caixa.append(fonte);
      }
      botao.addEventListener('click', alternar);
      alvo.replaceChildren(caixa);
    };
    async function alternar() {
      if (!(await alternarVigia({ sb, doc, processo, monitor, aviso, linkSeguro }))) return;
      desenhar();
      if (typeof recarregar === 'function') void recarregar();
    }
    desenhar();
  }

  const api = { sessaoDe, portalDe, faltando, selo, emailValido, brasiliaParaIso, convidarCelular, montar, carregarMonitor, alternarVigia, vigiaFazSentido };
  raiz.LicitaVigiarChat = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
