/* global module */
// Selos de mudança no cartão do Boletim e do Encontrar (item B2, 23/12/2026): PRORROGADA, SUSPENSA, REABERTA,
// ATUALIZADA EM dd/mm. Fontes que já existem: a situação e a data de atualização que o robô do PNCP grava no edital
// (oportunidades_abertas.dado) e, para editais que viraram processo, o monitor (operacao_monitor_processos/_mudancas).
// Uma leitura em lote por lista de cartões, sob a RLS do cliente. Aguarda aprovação.
(function (global) {
  'use strict';
  const SITUACAO_PARADA = /suspens|revog|anulad/i;
  // Mudanças que contam como "o órgão mexeu no edital" (chat e resultado não são alteração do edital).
  const TIPOS_ATUALIZACAO = new Set(['situacao', 'data', 'arquivo_novo', 'arquivo_retificado', 'arquivo_removido',
    'aviso', 'esclarecimento', 'impugnacao', 'retificacao', 'item_alterado', 'item_cancelado']);
  // Só os tipos lidos do banco: item_alterado fica de fora para o limit(2000) não cortar a mudança de data.
  const TIPOS_LIDOS = [...TIPOS_ATUALIZACAO].filter((t) => t !== 'item_alterado');
  const LIMITE_LOTE = 150;
  const DIAS_REABERTA = 15;

  // "dd/mm" no horário de Brasília. Data do PNCP sem fuso já está em Brasília: usa o texto como veio.
  function diaBr(valor) {
    if (typeof valor !== 'string' || !valor) return '';
    const semFuso = /^(\d{4})-(\d{2})-(\d{2})(T[\d:.]+)?$/.exec(valor);
    if (semFuso) return `${semFuso[3]}/${semFuso[2]}`;
    const d = new Date(valor);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
  }
  // Chave comparável "aaaa-mm-dd" do mesmo dia de diaBr.
  function diaIso(valor) {
    if (typeof valor !== 'string' || !valor) return '';
    if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+)?$/.test(valor)) return valor.slice(0, 10);
    const d = new Date(valor);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  }
  // Data do PNCP sem fuso é horário de Brasília.
  const instante = (v) => {
    if (typeof v !== 'string' || !v) return null;
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(v) ? `${v}-03:00` : v);
    return Number.isNaN(t) ? null : t;
  };
  const quandoMudou = (m) => instante(m.ocorrido_em || m.detectado_em) || 0;

  // edital: dado do PNCP no cartão; monitor: { situacao, verificado_em, mudancas: [{ tipo, detalhe, ocorrido_em, detectado_em }] }
  // ou null. Retorna [{ rotulo, tipo, titulo }] na ordem de importância.
  function selosDoEdital(edital, monitor, agora = Date.now()) {
    const selos = [];
    const mudancas = Array.isArray(monitor?.mudancas) ? monitor.mudancas : [];
    // O monitor para de verificar processo perdido/arquivado: a situação dele só vale se não for mais velha que a do robô.
    const verificado = instante(monitor?.verificado_em), doRobo = instante(edital?.dataAtualizacao);
    const monitorEmDia = Boolean(monitor?.situacao) && verificado !== null && (doRobo === null || verificado >= doRobo);
    const situacao = String((monitorEmDia ? monitor.situacao : edital?.situacaoCompraNome) || '');
    const parada = SITUACAO_PARADA.test(situacao);
    if (parada) {
      const rotulo = /suspens/i.test(situacao) ? 'SUSPENSA' : /revog/i.test(situacao) ? 'REVOGADA' : 'ANULADA';
      selos.push({ rotulo, tipo: 'parada', titulo: `Situação no PNCP: ${situacao}` });
    } else {
      // REABERTA: só se a última mudança de situação foi suspensa -> normal, nos últimos 15 dias.
      const ultimaSit = mudancas.filter((m) => m.tipo === 'situacao').sort((a, b) => quandoMudou(b) - quandoMudou(a))[0];
      if (ultimaSit && /suspens/i.test(ultimaSit.detalhe?.de || '') && !SITUACAO_PARADA.test(ultimaSit.detalhe?.para || '')
        && agora - quandoMudou(ultimaSit) <= DIAS_REABERTA * 86400000) {
        selos.push({ rotulo: 'REABERTA', tipo: 'reaberta', titulo: 'O edital estava suspenso e voltou a correr' });
      }
    }
    // A mudança mais recente de data decide (pode ter sido prorrogada e depois antecipada).
    const ultimaData = mudancas.filter((m) => m.tipo === 'data' && m.detalhe?.de && m.detalhe?.para)
      .sort((a, b) => quandoMudou(b) - quandoMudou(a))[0];
    if (ultimaData) {
      const de = instante(ultimaData.detalhe.de), para = instante(ultimaData.detalhe.para);
      if (de !== null && para !== null && para !== de) {
        const prorrogou = para > de;
        selos.push({ rotulo: prorrogou ? 'PRORROGADA' : 'DATA ANTECIPADA', tipo: prorrogou ? 'prorrogada' : 'antecipada',
          titulo: `${ultimaData.detalhe.campo === 'abertura' ? 'Abertura das propostas' : 'Prazo final das propostas'}: de ${diaBr(ultimaData.detalhe.de)} para ${diaBr(ultimaData.detalhe.para)}` });
      }
    }
    // "Atualizada em": última alteração do edital vista pelo monitor ou pelo PNCP (só se for depois do dia da publicação).
    let ultima = '';
    for (const m of mudancas) {
      if (!TIPOS_ATUALIZACAO.has(m.tipo)) continue;
      const quando = m.ocorrido_em || m.detectado_em;
      if (diaIso(quando) > diaIso(ultima)) ultima = quando;
    }
    const doPncp = edital?.dataAtualizacao;
    if (doPncp && diaIso(doPncp) > diaIso(edital?.publicacao || '') && diaIso(doPncp) > diaIso(ultima)) ultima = doPncp;
    if (ultima && diaBr(ultima)) selos.push({ rotulo: `ATUALIZADA EM ${diaBr(ultima)}`, tipo: 'atualizada', titulo: 'Última alteração do edital no PNCP' });
    return selos;
  }

  // Leitura em lote: controle PNCP -> { situacao, mudancas }. Só traz editais que viraram processo monitorado.
  async function lerMonitor(sb, controles) {
    const mapa = new Map();
    const lista = [...new Set(controles.filter((c) => typeof c === 'string' && c))].slice(0, LIMITE_LOTE);
    if (!sb || !lista.length) return mapa;
    const { data: processos, error } = await sb.from('operacao_monitor_processos')
      .select('processo_id,numero_controle_pncp,situacao,verificado_em').in('numero_controle_pncp', lista);
    if (error) throw error;
    if (!processos?.length) return mapa;
    const porProcesso = new Map(processos.map((p) => [p.processo_id, p.numero_controle_pncp]));
    const { data: mudancas, error: erro2 } = await sb.from('operacao_monitor_mudancas')
      .select('processo_id,tipo,detalhe,ocorrido_em,detectado_em').in('processo_id', [...porProcesso.keys()])
      .in('tipo', TIPOS_LIDOS).order('detectado_em', { ascending: false }).limit(2000);
    if (erro2) throw erro2;
    for (const p of processos) {
      // Mesmo edital em duas empresas da organização: junta as mudanças; a situação é a do processo verificado por último.
      const atual = mapa.get(p.numero_controle_pncp) || { situacao: '', verificado_em: null, mudancas: [] };
      if (p.verificado_em && (!atual.verificado_em || instante(p.verificado_em) > instante(atual.verificado_em))) {
        atual.situacao = p.situacao || '';
        atual.verificado_em = p.verificado_em;
      }
      mapa.set(p.numero_controle_pncp, atual);
    }
    for (const m of mudancas || []) mapa.get(porProcesso.get(m.processo_id))?.mudancas.push(m);
    return mapa;
  }

  const escapar = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const htmlSelos = (selos) => selos.map((s) => `<span class="selo-mudanca selo-${s.tipo}" title="${escapar(s.titulo)}">${escapar(s.rotulo)}</span>`).join('');

  // Desenha os selos do próprio edital na hora e, quando o monitor responder, redesenha com o histórico.
  const cache = new Map();
  function aplicarNaLista(listaEl, resultados, sb) {
    if (!listaEl || !Array.isArray(resultados)) return Promise.resolve();
    const desenhar = (mapa) => listaEl.querySelectorAll('.boletim-card').forEach((card) => {
      // Um cartão com dado estranho fica sem selo; a lista continua.
      try {
        const alvo = card.querySelector('[data-selos-mudanca]');
        const r = resultados[Number(card.dataset.idx)];
        if (!alvo || !r) return;
        const html = htmlSelos(selosDoEdital(r, mapa.get(r.numeroControlePNCP) || null));
        alvo.innerHTML = html;
        alvo.hidden = !html;
      } catch { /* sem selo neste cartão */ }
    });
    desenhar(new Map());
    const controles = resultados.map((r) => r?.numeroControlePNCP).filter(Boolean);
    const chave = [...new Set(controles)].sort().join(',');
    if (!chave || !sb) return Promise.resolve();
    // Mesma lista redesenhada (filtro, favorito) não lê o banco de novo por 5 min.
    const guardado = cache.get(chave);
    if (!guardado || Date.now() - guardado.em > 300000) {
      if (cache.size > 20) cache.clear();
      cache.set(chave, { em: Date.now(), promessa: lerMonitor(sb, controles).catch(() => { cache.delete(chave); return new Map(); }) });
    }
    return cache.get(chave).promessa.then(desenhar);
  }

  const api = { selosDoEdital, lerMonitor, aplicarNaLista, diaBr, htmlSelos };
  global.LicitaSelosMudanca = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
