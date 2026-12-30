/* global module, document, MutationObserver, URL, setTimeout, clearTimeout, setInterval, clearInterval, SUPABASE_URL, SUPABASE_ANON_KEY */
// "Mudou algo no edital?": mostra o que o robô scripts/monitor_processos.js gravou (supabase/operacao_monitor_edital.sql).
// Lê com o cliente supabase do usuário (RLS: só processos das empresas que ele acessa). Tudo por textContent.
// Três usos, um módulo:
//   montar       cartão "Últimas atividades" dentro do processo (sistema.html): situação, "Atualizado em…", contadores,
//                aviso de que a resposta a esclarecimento vira regra do edital e a lista do que mudou.
//   montarHoje   bloco no "Hoje" (sistema.html) com as mudanças dos últimos 7 dias, botão "Abrir processo".
//   montarChat   "Chat do pregão" ao vivo (sistema.html, dentro do montar, e dossiê de processos.html): junta as mensagens de
//                todas as fontes (robôs Compras.gov/Serpro, PCP, Compras RJ e extensão em operacao_monitor_mudancas, e o que a
//                extensão gravou em pregoes_gravados_mensagens), sem repetir, da mais nova para a mais velha.
//   marcarFunil  selo no cartão do Funil (painel.html): "Mudou o edital (N)" ou "Monitorado". Liga sozinho na página que
//                tem #kanban-quadro; só acrescenta um <span> com as classes de selo que o painel já tem.
// Banco sem as tabelas (SQL ainda não aplicado): nada aparece.
(function (global) {
  'use strict';
  const DIAS_ALERTA = 7;
  const ROTULOS = { situacao: 'Situação', data: 'Mudança de data', arquivo_novo: 'Arquivo novo', arquivo_retificado: 'Arquivo trocado',
    arquivo_removido: 'Arquivo retirado', aviso: 'Aviso', esclarecimento: 'Esclarecimento', impugnacao: 'Impugnação', retificacao: 'Retificação',
    item_alterado: 'Item alterado', item_cancelado: 'Item cancelado', resultado: 'Resultado', chat: 'Chat do pregão', outro: 'Registro' };
  const CONTADORES = [['aviso', 'Avisos', ['aviso']], ['esclarecimento', 'Esclarecimentos', ['esclarecimento']], ['impugnacao', 'Impugnações', ['impugnacao']],
    ['arquivo', 'Arquivos novos', ['arquivo_novo', 'arquivo_retificado']], ['data', 'Mudanças de data', ['data']], ['chat', 'Mensagens no chat', ['chat']]];
  const REGRA = 'Resposta a esclarecimento vira regra do edital: leia antes de montar a proposta e os documentos.';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------- regras (puras, testadas em monitor-processo-ui.test.js) ----------
  function contar(mudancas) {
    const porTipo = {};
    for (const m of mudancas || []) porTipo[m.tipo] = (porTipo[m.tipo] || 0) + 1;
    return CONTADORES.map(([chave, rotulo, tipos]) => ({ chave, rotulo, total: tipos.reduce((s, t) => s + (porTipo[t] || 0), 0) }));
  }
  const recente = (m, agora) => Boolean(m?.alerta) && agora - Date.parse(m.detectado_em) <= DIAS_ALERTA * 86400000;
  function dataHora(v) {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }) : '';
  }
  function linkPncp(numero) {
    const m = /^(\d{14})-\d-(\d{6})\/(\d{4})$/.exec(numero || '');
    return m ? `https://pncp.gov.br/app/editais/${m[1]}/${m[3]}/${Number(m[2])}` : null;
  }
  // Página oficial do Compras.gov: a pessoa abre (o portal pode pedir verificação); o robô nunca abre.
  const linkQuadro = (id) => (/^\d{17}$/.test(id || '') ? `https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/landing?destino=quadro-informativo&compra=${id}` : null);
  // Saiu resultado, mensagem no chat ou recurso: oferece o modelo do Jurídico já com os dados do processo (juridico-ui.js).
  function linkRecurso(processoId, mudancas) {
    if (!UUID.test(processoId || '')) return null;
    const pede = (mudancas || []).some((m) => m.tipo === 'resultado' || m.tipo === 'chat' || /recurs|contrarraz|inabilit|desclassific/i.test(m.resumo || ''));
    if (!pede) return null;
    // &empresa= (a da mudança): o painel troca para a empresa do processo antes de abrir o modelo (painel.html, link do Funil).
    const empresaId = mudancas.map((m) => m.empresa_id).find((id) => UUID.test(id || ''));
    return `painel.html?juridico=recurso${empresaId ? `&empresa=${empresaId}` : ''}&processo=${processoId}#juridico`;
  }
  // Selo do Funil: N mudanças recentes > monitorado > nada.
  function seloFunil(monitorado, recentes) {
    if (recentes > 0) return { classe: 'perto', texto: `Mudou o edital (${recentes})` };
    return monitorado ? { classe: 'ok', texto: 'Monitorado' } : null;
  }
  // ---------- chat do pregão (regras puras) ----------
  const FONTES = { comprasgov: 'Compras.gov', portal: 'Portal', extensao: 'Extensão' };
  const BRASILIA = (dh) => (dh ? new Date(`${String(dh).slice(0, 19)}-03:00`).toISOString() : null); // data_hora da extensão: hora do portal
  const textoDoResumo = (r) => { const m = /:\s"([\s\S]*)"$/.exec(r || ''); return m ? m[1] : String(r || ''); };
  const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
  function quemEscreveu(autor) {
    if (/^(pregoeir|agente de contrata|comiss|leiloeir)/i.test(autor || '')) return 'Pregoeiro';
    if (/^sistema$/i.test(autor || '')) return 'Sistema';
    return autor ? String(autor).slice(0, 40) : 'Chat';
  }
  // Mudanças tipo chat + mensagens gravadas pela extensão -> uma lista só. Repetida = mesma chave (a extensão grava a
  // mesma md5 nos dois lugares) ou mesmo texto no mesmo minuto (robô e extensão leram a mesma mensagem).
  function juntarChat(mudancas, gravadas) {
    const out = [], vistos = new Set();
    const somar = (x) => {
      const t = Date.parse(x.quando || '');
      const chaves = [x.chave, `${Number.isFinite(t) ? Math.floor(t / 60000) : 'sem'}|${normal(x.texto)}`];
      if (chaves.some((k) => vistos.has(k))) return;
      chaves.forEach((k) => vistos.add(k));
      out.push(x);
    };
    for (const m of mudancas || []) {
      if (m.tipo !== 'chat') continue;
      somar({ chave: String(m.chave || '').replace(/^chat\|/, ''), quando: m.ocorrido_em || m.detectado_em, autor: quemEscreveu(m.detalhe?.autor),
        item: m.detalhe?.item || null, texto: textoDoResumo(m.resumo), fonte: m.fonte, paraOutro: /\(para outro licitante\)/.test(m.resumo || '') });
    }
    for (const g of gravadas || []) {
      somar({ chave: g.chave, quando: BRASILIA(g.data_hora) || g.gravado_em, autor: quemEscreveu(g.autor), item: g.numero_item || null,
        texto: g.texto, fonte: 'extensao', paraOutro: false });
    }
    return out.sort((a, b) => (Date.parse(b.quando || '') || 0) - (Date.parse(a.quando || '') || 0));
  }
  // Mensagem nova do pregoeiro desde a última leitura (destaque e som): só depois da 1ª carga.
  const novasDoPregoeiro = (lista, vistas) => (vistas ? lista.filter((x) => x.autor === 'Pregoeiro' && !vistas.has(x.chave)) : []);

  const semTabela = (erro) => Boolean(erro) && (erro.code === '42P01' || erro.code === 'PGRST205' || erro.status === 404);

  // ---------- desenho ----------
  function el(doc, tag, classe, texto) {
    const e = doc.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }
  function link(doc, href, texto) {
    const a = el(doc, 'a', 'mp-link', texto);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }

  function desenhar(alvo, { monitor, mudancas, processoId, agora = Date.now() }) {
    const doc = alvo.ownerDocument;
    const raiz = el(doc, 'div', 'mp');
    raiz.append(el(doc, 'h2', 'app-subtitulo', 'Mudou algo no edital?'));
    if (!monitor) {
      raiz.append(el(doc, 'p', 'mp-apoio', 'Este processo ainda não está no monitor. O LicitaPlena acompanha processos com número de controle do PNCP '
        + '(ou compra do Compras.gov) e confere de hora em hora; a primeira conferência sai em até 1 hora depois de salvar o processo.'));
      alvo.replaceChildren(raiz);
      return;
    }
    const status = el(doc, 'p', 'mp-status');
    status.append('Situação atual: ', el(doc, 'strong', '', monitor.situacao || 'ainda não conferida'));
    raiz.append(status, el(doc, 'p', 'mp-apoio', monitor.verificado_em ? `Atualizado em ${dataHora(monitor.verificado_em)} · confere a cada hora no PNCP` : 'Primeira conferência em até 1 hora.'));
    if (monitor.encerramento_propostas) raiz.append(el(doc, 'p', 'mp-apoio', `Propostas até ${dataHora(monitor.encerramento_propostas)}`));
    if (monitor.erro) raiz.append(el(doc, 'p', 'mp-erro', `Última conferência com problema: ${monitor.erro}`));

    const lista = el(doc, 'ul', 'mp-contadores');
    lista.setAttribute('aria-label', 'Contadores do que mudou');
    for (const c of contar(mudancas)) {
      const li = el(doc, 'li', c.total ? 'mp-contador mp-tem' : 'mp-contador');
      li.append(el(doc, 'span', 'mp-numero', String(c.total)), el(doc, 'span', 'mp-rotulo', c.rotulo));
      lista.append(li);
    }
    raiz.append(lista);
    const regra = el(doc, 'p', 'mp-regra', REGRA);
    regra.setAttribute('role', 'note');
    raiz.append(regra);

    raiz.append(el(doc, 'h3', 'mp-subtitulo', 'Últimas atividades'));
    const atividades = mudancas.filter((m) => m.tipo !== 'chat'); // o chat aparece no bloco "Chat do pregão", ao vivo
    if (!atividades.length) raiz.append(el(doc, 'p', 'mp-apoio', 'Nada registrado ainda.'));
    else {
      const ol = el(doc, 'ol', 'mp-lista');
      for (const m of atividades) {
        const li = el(doc, 'li', recente(m, agora) ? 'mp-item mp-novo' : 'mp-item');
        const topo = el(doc, 'p', 'mp-topo');
        topo.append(el(doc, 'span', 'mp-selo', ROTULOS[m.tipo] || 'Registro'));
        if (recente(m, agora)) topo.append(el(doc, 'span', 'mp-selo mp-selo-novo', 'Novo'));
        topo.append(el(doc, 'span', 'mp-quando', dataHora(m.ocorrido_em || m.detectado_em)));
        li.append(topo, el(doc, 'p', 'mp-resumo', m.resumo));
        ol.append(li);
      }
      raiz.append(ol);
    }
    const links = el(doc, 'p', 'mp-links');
    const pncp = linkPncp(monitor.numero_controle_pncp), quadro = linkQuadro(monitor.id_compra);
    if (pncp) links.append(link(doc, pncp, 'Ver no PNCP'));
    if (quadro) links.append(link(doc, quadro, 'Avisos e esclarecimentos no Compras.gov (abre no portal)'));
    const recurso = linkRecurso(processoId, mudancas);
    if (recurso) { const a = el(doc, 'a', 'mp-link', 'Preparar recurso ou contrarrazão'); a.href = recurso; links.append(a); }
    raiz.append(links, el(doc, 'p', 'mp-fonte', 'Fontes: PNCP (situação, datas, arquivos, itens e resultado) e, no dia da sessão, '
      + 'mensagens do chat gravadas pela extensão "Acompanhar chat" com "Gravar no LicitaPlena" ligado.'));
    alvo.replaceChildren(raiz);
  }

  // ---------- chat do pregão ao vivo ----------
  function desenharChat(alvo, lista, { novas = [], aoVivo = false } = {}) {
    const doc = alvo.ownerDocument;
    const raiz = el(doc, 'section', 'mp mp-chat');
    const topo = el(doc, 'h3', 'mp-subtitulo', 'Chat do pregão ');
    if (aoVivo) { const v = el(doc, 'span', 'mp-selo mp-ao-vivo', '● ao vivo'); v.title = 'Atualiza sozinho enquanto esta tela está aberta'; topo.append(v); }
    raiz.append(topo);
    if (!lista.length) raiz.append(el(doc, 'p', 'mp-apoio', 'Nenhuma mensagem do chat ainda. Com o vigia ligado, as mensagens do pregoeiro aparecem aqui.'));
    else {
      const novasChaves = new Set(novas.map((x) => x.chave));
      const ol = el(doc, 'ol', 'mp-lista');
      for (const x of lista.slice(0, 200)) {
        const li = el(doc, 'li', novasChaves.has(x.chave) ? 'mp-item mp-novo mp-chat-novo' : 'mp-item');
        const t = el(doc, 'p', 'mp-topo');
        t.append(el(doc, 'strong', '', x.autor));
        if (x.item) t.append(el(doc, 'span', 'mp-selo', `Item ${x.item}`));
        if (x.paraOutro) t.append(el(doc, 'span', 'mp-selo', 'para outro licitante'));
        t.append(el(doc, 'span', 'mp-quando', dataLocal(x.quando)), el(doc, 'span', 'mp-selo', FONTES[x.fonte] || 'Chat'));
        li.append(t, el(doc, 'p', 'mp-resumo', x.texto));
        ol.append(li);
      }
      raiz.append(ol);
    }
    alvo.replaceChildren(raiz);
  }
  // Data e hora no fuso de quem está vendo (o navegador), como pedido pelo dono.
  function dataLocal(v) {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
  }
  function bip(doc) {
    try {
      const Ctx = doc.defaultView?.AudioContext || doc.defaultView?.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx(), o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.25);
    } catch { /* navegador sem som liberado: fica só o destaque */ }
  }

  // Lê as duas fontes e redesenha. Ao vivo: Realtime (INSERT em operacao_monitor_mudancas do processo, se a tabela estiver
  // na publicação supabase_realtime; a RLS vale) e, sempre, uma releitura a cada 30 s com a aba visível (para quando o
  // Realtime não está ligado). Para sozinho quando o alvo sai da tela ou quando fechar() é chamado.
  async function montarChat({ alvo, cliente, processoId, intervaloMs = 30000 }) {
    if (!alvo || !cliente || !UUID.test(processoId || '')) return { fechar() {} };
    const doc = alvo.ownerDocument;
    let vistas = null, timer = null, canal = null, fechado = false, idCompra;
    const fechar = () => {
      fechado = true; if (timer) clearInterval(timer);
      try { if (canal) cliente.removeChannel(canal); } catch { /* já fechado */ }
    };
    const ler = async (primeira) => {
      if (fechado) return;
      if (!alvo.isConnected) { fechar(); return; }
      // Aba escondida ou janela do processo fechada: pula. A primeira leitura nunca pula (07/12: o dossiê aberto pelo
      // aviso do chat chamava antes de a janela aparecer e o cartão ficava vazio até a volta seguinte).
      if (primeira !== true && (doc.visibilityState === 'hidden' || alvo.offsetParent === null)) return;
      try {
        if (idCompra === undefined) {
          const m = await cliente.from('operacao_monitor_processos').select('id_compra').eq('processo_id', processoId).maybeSingle();
          idCompra = /^\d{17}$/.test(m.data?.id_compra || '') ? m.data.id_compra : null;
        }
        const [ms, gs] = await Promise.all([
          cliente.from('operacao_monitor_mudancas').select('chave,tipo,resumo,detalhe,fonte,ocorrido_em,detectado_em').eq('processo_id', processoId)
            .eq('tipo', 'chat').order('detectado_em', { ascending: false }).limit(300),
          idCompra ? cliente.from('pregoes_gravados_mensagens').select('chave,numero_item,data_hora,autor,texto,gravado_em').eq('id_compra', idCompra)
            .order('gravado_em', { ascending: false }).limit(300) : Promise.resolve({ data: [] }),
        ]);
        if (fechado) return;
        if (semTabela(ms.error)) { alvo.replaceChildren(); fechar(); return; }
        const lista = juntarChat(ms.data || [], gs.error ? [] : gs.data || []);
        const novas = novasDoPregoeiro(lista, vistas);
        vistas = new Set(lista.map((x) => x.chave));
        desenharChat(alvo, lista, { novas, aoVivo: true });
        if (novas.length) bip(doc);
      } catch { /* sem rede: tenta na próxima volta */ }
    };
    await ler(true);
    if (fechado) return { fechar };
    timer = setInterval(() => { void ler(); }, intervaloMs);
    try {
      canal = cliente.channel?.(`chat-${processoId}`)
        ?.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'operacao_monitor_mudancas', filter: `processo_id=eq.${processoId}` }, () => { void ler(); })
        ?.subscribe();
    } catch { canal = null; }
    return { fechar };
  }

  async function montar({ alvo, contexto, cliente }) {
    let vivo = true;
    const processoId = contexto?.processoId;
    if (!alvo || !cliente || !UUID.test(processoId || '')) return { fechar() {} };
    try {
      const [m, ms] = await Promise.all([
        cliente.from('operacao_monitor_processos').select('processo_id,numero_controle_pncp,id_compra,situacao,encerramento_propostas,verificado_em,erro').eq('processo_id', processoId).maybeSingle(),
        cliente.from('operacao_monitor_mudancas').select('empresa_id,tipo,resumo,ocorrido_em,detectado_em,alerta').eq('processo_id', processoId).order('detectado_em', { ascending: false }).limit(300), // dia de sessão: dezenas de mensagens do chat
      ]);
      if (!vivo) return { fechar() {} };
      if (semTabela(m.error) || semTabela(ms.error)) { alvo.replaceChildren(); return { fechar() {} }; }
      if (m.error || ms.error) { alvo.replaceChildren(el(alvo.ownerDocument, 'p', 'mp-erro', 'Não foi possível carregar o monitor agora. Tente de novo em instantes.')); }
      // Mais recente primeiro pela data do fato (o PNCP às vezes registra fora de ordem).
      else desenhar(alvo, { processoId, monitor: m.data, mudancas: (ms.data || []).sort((a, b) => String(b.ocorrido_em || b.detectado_em).localeCompare(String(a.ocorrido_em || a.detectado_em))) });
    } catch { if (vivo) alvo.replaceChildren(); }
    // Chat ao vivo logo abaixo, no mesmo cartão.
    let chat = { fechar() {} };
    if (vivo && alvo.firstChild) {
      const caixa = el(alvo.ownerDocument, 'div', 'mp-chat-caixa');
      alvo.append(caixa);
      chat = await montarChat({ alvo: caixa, cliente, processoId });
    }
    return { fechar() { vivo = false; chat.fechar(); alvo.replaceChildren(); } };
  }

  const vezesHoje = new WeakMap();
  // Bloco no "Hoje": mesmo desenho dos outros alertas (classes hoje-alerta/hoje-selo de app-comercial.css).
  async function montarHoje({ alvo, cliente, abrir, agora = Date.now(), empresaId = null }) {
    if (!alvo || !cliente) return;
    const desde = new Date(agora - DIAS_ALERTA * 86400000).toISOString();
    // Troca rápida de empresa: só a última consulta desenha (a anterior, de outra empresa, chegaria depois e misturaria).
    const vez = (vezesHoje.get(alvo) || 0) + 1;
    vezesHoje.set(alvo, vez);
    let r;
    try {
      let q = cliente.from('operacao_monitor_mudancas').select('processo_id,empresa_id,tipo,resumo,detectado_em,operacao_processos(objeto,numero)')
        .eq('alerta', true).gte('detectado_em', desde);
      if (UUID.test(empresaId || '')) q = q.eq('empresa_id', empresaId); // empresa da vista do Hoje; sem ela, todas
      r = await q.order('detectado_em', { ascending: false }).limit(20);
    } catch { r = { error: {} }; }
    if (vezesHoje.get(alvo) !== vez) return;
    if (r.error || !r.data?.length) { alvo.hidden = true; alvo.replaceChildren(); return; }
    const doc = alvo.ownerDocument;
    const sec = el(doc, 'section', 'app-cartao hoje-alerta');
    sec.setAttribute('aria-labelledby', 'hoje-monitor-titulo');
    const h = el(doc, 'h2', '', 'Mudou algo no edital?');
    h.id = 'hoje-monitor-titulo';
    const ul = el(doc, 'ul');
    for (const m of r.data) {
      const li = el(doc, 'li');
      li.dataset.situacao = m.tipo === 'esclarecimento' || m.tipo === 'impugnacao' || m.tipo === 'situacao' || m.tipo === 'data' ? 'atrasado' : 'atencao';
      const proc = m.operacao_processos || {};
      li.append(el(doc, 'span', 'hoje-selo', ROTULOS[m.tipo] || 'Mudou'), el(doc, 'p', '', m.resumo),
        el(doc, 'p', 'hoje-detalhe', [proc.numero, proc.objeto && String(proc.objeto).slice(0, 120), dataHora(m.detectado_em)].filter(Boolean).join(' · ')));
      if (typeof abrir === 'function' && UUID.test(m.empresa_id) && UUID.test(m.processo_id)) {
        const b = el(doc, 'button', '', 'Abrir processo');
        b.type = 'button';
        b.addEventListener('click', () => abrir(m.empresa_id, m.processo_id));
        li.append(b);
      }
      ul.append(li);
    }
    sec.append(h, el(doc, 'p', 'hoje-detalhe', REGRA), ul);
    alvo.replaceChildren(sec);
    alvo.hidden = false;
  }

  // Funil (painel.html): o cartão já traz "Abrir no sistema" com ?processo=<uuid>; o selo entra antes do "Mover para".
  function marcarFunil({ raiz, cliente, agora = Date.now }) {
    if (!raiz || !cliente) return { parar() {} };
    let ultimo = '', dados = { monitorados: new Set(), recentes: {} }, timer = null;
    const idDoCartao = (card) => {
      const a = card.querySelector('a.kanban-btn-sistema');
      try { const id = a ? new URL(a.href, 'https://x.invalid').searchParams.get('processo') : null; return UUID.test(id || '') ? id : null; } catch { return null; }
    };
    const aplicar = () => {
      for (const card of raiz.querySelectorAll('.kanban-card')) {
        const id = idDoCartao(card);
        const selo = id ? seloFunil(dados.monitorados.has(id), dados.recentes[id] || 0) : null;
        let span = card.querySelector('.kanban-card-monitor');
        if (!selo) { span?.remove(); continue; }
        if (!span) {
          span = card.ownerDocument.createElement('span');
          const mover = card.querySelector('.kanban-card-mover');
          if (mover) mover.before(span); else card.append(span);
        }
        span.className = `kanban-card-prazo kanban-card-monitor ${selo.classe}`;
        if (span.textContent !== selo.texto) span.textContent = selo.texto;
      }
    };
    const atualizar = async () => {
      const ids = [...new Set([...raiz.querySelectorAll('.kanban-card')].map(idDoCartao).filter(Boolean))].sort();
      const chave = ids.join(',');
      if (chave !== ultimo) {
        ultimo = chave;
        if (!ids.length) { dados = { monitorados: new Set(), recentes: {} }; aplicar(); return; }
        try {
          const desde = new Date(agora() - DIAS_ALERTA * 86400000).toISOString();
          const [m, ms] = await Promise.all([
            cliente.from('operacao_monitor_processos').select('processo_id').in('processo_id', ids),
            cliente.from('operacao_monitor_mudancas').select('processo_id').in('processo_id', ids).eq('alerta', true).gte('detectado_em', desde).limit(1000),
          ]);
          const recentes = {};
          for (const x of ms.data || []) recentes[x.processo_id] = (recentes[x.processo_id] || 0) + 1;
          dados = { monitorados: new Set((m.data || []).map((x) => x.processo_id)), recentes };
        } catch { /* selo é opcional */ }
      }
      aplicar();
    };
    // O painel redesenha o quadro inteiro (innerHTML): reaplica o selo depois de cada redesenho.
    const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(atualizar, 250); });
    obs.observe(raiz, { childList: true, subtree: true });
    void atualizar();
    return { parar() { obs.disconnect(); clearTimeout(timer); } };
  }

  const api = { contar, recente, seloFunil, linkRecurso, linkPncp, linkQuadro, desenhar, montar, montarHoje, marcarFunil, REGRA,
    juntarChat, novasDoPregoeiro, quemEscreveu, desenharChat, montarChat };
  if (typeof module === 'object' && module.exports) module.exports = api;
  global.LicitaMonitorProcesso = api;

  // painel.html: liga sozinho no Funil com o cliente da página (window.__lpSb, trava-sessao.js), mesma sessão.
  if (typeof document !== 'undefined' && global.supabase && typeof SUPABASE_URL === 'string') {
    const iniciar = () => {
      const raiz = document.getElementById('kanban-quadro');
      if (!raiz) return;
      try { marcarFunil({ raiz, cliente: global.__lpSb || (global.__lpSb = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)) }); } catch { /* selo é opcional */ }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
