/* global module, document, window, localStorage, setInterval, clearInterval */
// Tela central "Chat do pregoeiro" do painel (C1 e C2 do estudo de 21/12, _historico/estudo-concorrentes-lance-proposta-chat-20261221.md).
// No espírito do "Monitorar Chat" da ConLicitação e do chat da Effecti: à esquerda os pregões vigiados da empresa ativa
// (operacao_processos.chat_vigiar) com o contador de não lidas; à direita as mensagens do pregão escolhido, separadas por
// item ou lote quando o robô gravou o item, com destaque quando o pregoeiro cita a empresa ou o CNPJ.
// Só LÊ: nunca responde ao pregoeiro. As mensagens são as mesmas da faixa (aviso-chat.js): operacao_monitor_mudancas,
// tipo chat, com a RLS por empresa decidindo o que chega.
// "Lida" fica no navegador, nas mesmas chaves da faixa (lp-aviso-chat-lidas:<usuário>), para marcar aqui apagar a faixa
// também; e um corte por pregão (lp-chat-central-lido-ate:<usuário>), porque a lista da faixa guarda só as 400 últimas.
// shortcut: lida vale por aparelho, como a faixa; se o dono pedir "lida pela equipe", gravar no banco (tabela por empresa).
(function (raiz) {
  'use strict';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SEM_ITEM = 'Mensagens gerais';
  const JANELA_MS = 12 * 60 * 60 * 1000; // mesma janela da faixa do topo (aviso-chat.js JANELA_MS; teste confere)
  const normal = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const textoDoResumo = (r) => { const m = /:\s"([\s\S]*)"$/.exec(r || ''); return m ? m[1] : String(r || ''); };
  const ms = (v) => Date.parse(v || '') || 0;
  const semBanco = (e) => Boolean(e) && ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(e.code);

  // ---------- regras (puras, testadas em chat-central-ui.test.js) ----------

  // Item ou lote da mensagem: o número que o robô gravou em detalhe.item, ou o que ele escreveu no resumo
  // ("(item 3)", "(G1)", "(lote 2)", ver scripts/monitor_processos.js e chat_comprasgov_serpro.js).
  function grupoDe(m) {
    const n = Number(m?.detalhe?.item);
    if (Number.isInteger(n) && n > 0) return { chave: `item:${n}`, rotulo: `Item ${n}`, ordem: n };
    const antes = String(m?.resumo || '').split(': "')[0];
    const item = /\(item (\d+)\)/i.exec(antes);
    if (item) return { chave: `item:${Number(item[1])}`, rotulo: `Item ${Number(item[1])}`, ordem: Number(item[1]) };
    const lote = /\(((?:lote|grupo)\s*\d+|G\d+)\)/i.exec(antes);
    if (lote) { const r = lote[1].replace(/^G(\d+)$/i, 'Grupo $1'); return { chave: `lote:${normal(r)}`, rotulo: r[0].toUpperCase() + r.slice(1), ordem: 0 }; }
    return { chave: 'geral', rotulo: SEM_ITEM, ordem: -1 };
  }

  // Linha do banco -> mensagem da tela. Mesma chave da faixa (aviso-chat.js paraAviso): a mesma mensagem lida pelo robô e
  // pela extensão aparece uma vez só.
  function paraMensagem(m) {
    const quando = m.ocorrido_em || m.detectado_em || '';
    const texto = textoDoResumo(m.resumo);
    const t = Date.parse(quando);
    const autor = String(m.detalhe?.autor || '').slice(0, 40);
    return {
      id: String(m.id), processoId: m.processo_id, empresaId: m.empresa_id, texto, quando, detectado: m.detectado_em || quando,
      chave: `${m.processo_id}|${Number.isFinite(t) ? Math.floor(t / 60000) : 'sem'}|${normal(texto).slice(0, 120)}`,
      autor: autor || 'Pregoeiro', pregoeiro: !/^sistema$/i.test(autor),
      citaEmpresa: Boolean(m.detalhe?.cita_cnpj || m.detalhe?.cita_empresa),
      paraOutro: /\(para outro licitante\)/.test(String(m.resumo || '').split(': "')[0]),
      alerta: m.alerta !== false, link: typeof m.detalhe?.link === 'string' ? m.detalhe.link : '', grupo: grupoDe(m),
    };
  }

  // Linhas -> mensagens sem repetir, da mais velha para a mais nova (ordem de leitura de um chat).
  function mensagens(linhas) {
    const vistos = new Set(), lista = [];
    for (const l of linhas || []) {
      if (l?.tipo && l.tipo !== 'chat') continue;
      const m = paraMensagem(l);
      if (vistos.has(m.id) || vistos.has(m.chave)) continue;
      vistos.add(m.id); vistos.add(m.chave);
      lista.push(m);
    }
    return lista.sort((a, b) => ms(a.quando) - ms(b.quando));
  }

  // Grupos por item/lote: o que teve mensagem mais recente primeiro; dentro do grupo, ordem de chat.
  function agrupar(lista) {
    const grupos = new Map();
    for (const m of lista) {
      if (!grupos.has(m.grupo.chave)) grupos.set(m.grupo.chave, { ...m.grupo, mensagens: [] });
      grupos.get(m.grupo.chave).mensagens.push(m);
    }
    const ultima = (g) => ms(g.mensagens[g.mensagens.length - 1].quando);
    return [...grupos.values()].sort((a, b) => ultima(b) - ultima(a) || a.ordem - b.ordem);
  }

  // Não lida = mensagem que avisa (alerta), ainda não marcada pela faixa nem por aqui. lidas: Set de ids/chaves da faixa;
  // lidoAte: "Marcar todas como lidas" da faixa (ISO); cortes: { processoId: ISO } do "Marcar como lidas" desta tela.
  // Com agora (ms): só conta o que chegou na janela da faixa (12 h) ou depois de ligar o vigia (desde: { processoId: ISO
  // de chat_vigiar_desde }). Histórico antigo aparece na tela, mas não infla o contador.
  function naoLida(m, { lidas = new Set(), lidoAte = '', cortes = {}, agora = null, desde = {} } = {}) {
    if (!m.alerta || lidas.has(m.id) || lidas.has(m.chave)) return false;
    const det = ms(m.detectado);
    if (agora != null && det < agora - JANELA_MS && !(ms(desde[m.processoId]) && det >= ms(desde[m.processoId]))) return false;
    const corte = Math.max(ms(lidoAte), ms(cortes[m.processoId]));
    return !corte || det > corte;
  }
  function contarNaoLidas(lista, estado) {
    const porPregao = {};
    let total = 0;
    for (const m of lista) if (naoLida(m, estado)) { porPregao[m.processoId] = (porPregao[m.processoId] || 0) + 1; total++; }
    return { total, porPregao };
  }
  // Corte de "Marcar como lidas" do pregão: agora ou a mensagem mais nova dele (relógio do aparelho atrasado).
  function marcarPregao(cortes, processoId, lista, agoraMs) {
    const doPregao = lista.filter((m) => m.processoId === processoId).map((m) => ms(m.detectado));
    return { ...cortes, [processoId]: new Date(Math.max(agoraMs, ...doPregao)).toISOString() };
  }

  // Pedaços do texto para destacar o CNPJ da empresa ativa (com ou sem pontuação). [{ t, cnpj }]
  function pedacosComCnpj(texto, cnpj) {
    const d = String(cnpj || '').replace(/\D/g, '');
    const t = String(texto || '');
    if (d.length !== 14) return [{ t, cnpj: false }];
    const re = new RegExp(d.split('').join('[.\\/\\s-]*'), 'g');
    const saida = [];
    let i = 0;
    for (const achado of t.matchAll(re)) {
      if (achado.index > i) saida.push({ t: t.slice(i, achado.index), cnpj: false });
      saida.push({ t: achado[0], cnpj: true });
      i = achado.index + achado[0].length;
    }
    if (i < t.length || !saida.length) saida.push({ t: t.slice(i), cnpj: false });
    return saida;
  }

  // Só http(s): o link vem do banco (gravado pelo robô ou digitado no processo).
  function linkSeguro(v) {
    try { const u = new URL(String(v || '').trim()); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; }
  }
  // Sala no portal: o link da mensagem mais nova (o robô grava o endereço da sala), senão o do processo ou do monitor.
  function linkDaSala(processo, monitor, lista) {
    const daMensagem = [...(lista || [])].reverse().map((m) => linkSeguro(m.link)).find(Boolean);
    return daMensagem || linkSeguro(processo?.url_origem) || linkSeguro(monitor?.link_portal);
  }
  // Página do PNCP é o edital, não a sala da disputa (auditoria 27/12).
  const rotuloSala = (url) => (/^https?:\/\/([^/]+\.)?pncp\.gov\.br(\/|$)/i.test(url) ? 'Ver edital no PNCP' : 'Abrir sala no portal');
  // Selo de cobertura: mesma regra do dossiê (vigiar-chat-ui.js portalDe).
  function cobertura(processo, monitor, portalDe) {
    const p = portalDe ? portalDe(processo, monitor) : { nuvem: false, portal: null };
    return { nuvem: Boolean(p.nuvem), rotulo: p.nuvem ? 'Na nuvem' : 'Precisa da extensão',
      dica: p.nuvem ? `${p.portal}: o LicitaPlena lê o chat sem o seu computador ligado.`
        : `${p.portal ? `${p.portal}: ` : ''}o chat só é lido com o computador ligado e a extensão do LicitaPlena aberta no pregão.` };
  }

  const nomeDoPregao = (p) => [p.orgao, p.numero].filter(Boolean).join(' / ') || String(p.objeto || '').slice(0, 80) || 'Pregão acompanhado';

  // Tudo o que a tela e o cartão precisam. { erro } quando o banco ainda não tem o vigia (SQL de 03/12 não rodado).
  // Sem empresa ativa válida não lê nada: misturar pregões de CNPJs diferentes confunde quem responde por qual empresa.
  async function carregar(sb, ativa) {
    if (!UUID.test(ativa || '')) return { semEmpresa: true };
    const pr = await sb.from('operacao_processos').select('id,empresa_id,numero,orgao,objeto,sistema,url_origem,data_sessao,chat_vigiar,chat_vigiar_desde')
      .eq('chat_vigiar', true).eq('empresa_id', ativa).order('data_sessao', { ascending: false, nullsFirst: false }).limit(100);
    if (pr.error) return { erro: semBanco(pr.error) ? 'O vigia do chat ainda não está liberado nesta conta. Fale com o suporte.' : 'Não foi possível ler os pregões vigiados agora.' };
    const processos = pr.data || [];
    const ids = processos.map((p) => p.id);
    if (!ids.length) return { processos, monitores: {}, lista: [], empresa: null };
    const [mu, mo, em] = await Promise.all([
      sb.from('operacao_monitor_mudancas').select('id,processo_id,empresa_id,tipo,alerta,resumo,detalhe,ocorrido_em,detectado_em')
        .in('processo_id', ids).eq('tipo', 'chat').order('detectado_em', { ascending: false }).limit(1000),
      sb.from('operacao_monitor_processos').select('processo_id,id_compra,link_portal,encerramento_propostas').in('processo_id', ids),
      sb.from('operacao_empresas').select('cnpj,razao_social').eq('id', ativa).maybeSingle(),
    ]);
    if (mu.error) return { erro: semBanco(mu.error) ? 'O monitor do chat ainda não está liberado nesta conta.' : 'Não foi possível ler as mensagens agora.' };
    const monitores = {};
    for (const m of mo.error ? [] : mo.data || []) monitores[m.processo_id] = m;
    return { processos, monitores, lista: mensagens(mu.data), empresa: em.error ? null : em.data };
  }

  const api = { carregar, JANELA_MS, grupoDe, paraMensagem, mensagens, agrupar, naoLida, contarNaoLidas, marcarPregao, pedacosComCnpj, linkSeguro, linkDaSala, rotuloSala, cobertura, nomeDoPregao, SEM_ITEM };
  raiz.LicitaChatCentral = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof document === 'undefined' || !document.head) return;

  // ---------- leitura ----------
  const CHAVE_EMPRESA = 'licitaplena_empresa_operacional_id';
  const memoria = new Map();
  const guardado = (k) => { if (memoria.has(k)) return memoria.get(k); try { return localStorage.getItem(k); } catch { return null; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, v); memoria.delete(k); } catch { memoria.set(k, v); } };
  const json = (k, padrao) => { try { return JSON.parse(guardado(k) || 'null') ?? padrao; } catch { return padrao; } };

  async function usuarioId(sb) {
    try { return (await sb.auth.getSession())?.data?.session?.user?.id || ''; } catch { return ''; }
  }
  function estadoLeitura(uid, processos = []) {
    return { lidas: new Set(json(`lp-aviso-chat-lidas:${uid}`, [])), lidoAte: guardado(`lp-aviso-chat-lidas:${uid}:ate`) || '', cortes: json(`lp-chat-central-lido-ate:${uid}`, {}),
      agora: Date.now(), desde: Object.fromEntries(processos.map((p) => [p.id, p.chat_vigiar_desde])) };
  }
  const empresaAtiva = () => { try { return localStorage.getItem(CHAVE_EMPRESA) || ''; } catch { return ''; } };

  // C2: número do cartão "Novas mensagens do chat" do Dashboard. null = não deu para ler.
  async function contar(sb) {
    const uid = await usuarioId(sb);
    const d = await carregar(sb, empresaAtiva()).catch(() => ({ erro: true }));
    return d.erro || d.semEmpresa || !uid ? null : contarNaoLidas(d.lista, estadoLeitura(uid, d.processos)).total;
  }

  // ---------- tela ----------
  const criar = (tag, props = {}, filhos = []) => { const no = Object.assign(document.createElement(tag), props); no.append(...[].concat(filhos).filter((f) => f != null)); return no; };
  const dataHora = (v) => { const t = ms(v); return t ? new Date(t).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }) : ''; };

  function estilo() {
    if (document.getElementById('lp-chat-central-css')) return;
    document.head.append(criar('style', { id: 'lp-chat-central-css', textContent: `
.lpcc{display:grid;grid-template-columns:minmax(240px,320px) 1fr;gap:16px;align-items:start}
.lpcc-lista,.lpcc-conversa{background:var(--cartao);border:1px solid var(--borda);border-radius:var(--raio);box-shadow:var(--sombra)}
.lpcc-lista{padding:8px;display:flex;flex-direction:column;gap:6px;max-height:70vh;overflow:auto}
.lpcc-pregao{all:unset;box-sizing:border-box;display:grid;grid-template-columns:1fr auto;gap:4px 8px;padding:10px 12px;border-radius:var(--raio-pq);cursor:pointer;border:1px solid transparent}
.lpcc-pregao:hover{background:var(--fundo-hover)}
.lpcc-pregao[aria-current="true"]{border-color:#22D3EE;background:var(--fundo-elevado)}
.lpcc-pregao:focus-visible{outline:2px solid #22D3EE;outline-offset:1px}
.lpcc-nome{font-weight:600;font-size:14px;color:var(--texto);overflow-wrap:anywhere}
.lpcc-sub{grid-column:1/-1;font-size:12px;color:var(--texto-fraco)}
.lpcc-cont{align-self:start;min-width:24px;height:24px;padding:0 8px;border-radius:999px;background:#22D3EE;color:#0A1B4F;font-weight:700;font-size:12px;line-height:24px;text-align:center}
.lpcc-selo{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid}
.lpcc-selo.nuvem{color:var(--texto);border-color:rgba(34,211,238,.55);background:rgba(34,211,238,.1)}
.lpcc-selo.extensao{color:var(--texto);border-color:#22D3EE;background:transparent}
.lpcc-conversa{padding:16px;min-height:240px}
.lpcc-topo{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-bottom:12px}
.lpcc-topo h3{margin:0;font-size:16px;flex:1 1 220px;overflow-wrap:anywhere}
.lpcc-acoes{display:flex;flex-wrap:wrap;gap:8px}
.lpcc-btn{display:inline-flex;align-items:center;justify-content:center;min-height:38px;padding:8px 14px;border-radius:999px;border:1px solid var(--borda);background:transparent;color:var(--texto);font-weight:600;font-size:13px;line-height:1;font-family:inherit;text-decoration:none;cursor:pointer;white-space:nowrap}
.lpcc-btn:hover{border-color:#22D3EE;color:var(--action-text,#1f4fd8)}
.lpcc-btn:focus-visible{outline:2px solid #22D3EE;outline-offset:2px}
button.lpcc-btn:not(:disabled){background:#22D3EE;border-color:#22D3EE;color:#0A1B4F}
button.lpcc-btn:not(:disabled):hover{background:#67E8F9;color:#0A1B4F}
.lpcc-btn:disabled{opacity:.55;cursor:default}
.lpcc-grupo{margin-top:14px}
.lpcc-grupo h4{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--texto-fraco)}
.lpcc-msg{padding:10px 12px;border-radius:var(--raio-pq);background:var(--fundo-fraco);border-left:3px solid var(--borda);margin-bottom:8px}
.lpcc-msg.nova{border-left-color:#22D3EE}
.lpcc-msg.cita{border-left-color:#22D3EE;background:rgba(34,211,238,.08)}
.lpcc-meta{display:flex;flex-wrap:wrap;gap:6px 10px;font-size:12px;color:var(--texto-fraco);margin-bottom:4px}
.lpcc-meta strong{color:var(--texto)}
.lpcc-tag{padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#22D3EE;color:#0A1B4F}
.lpcc-tag.fraca{background:transparent;color:var(--texto-fraco);border:1px solid var(--borda);font-weight:600}
.lpcc-texto{margin:0;font-size:14px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--texto)}
.lpcc-texto mark{background:rgba(34,211,238,.25);color:inherit;border-radius:3px;padding:0 2px}
.lpcc-vazio{color:var(--texto-fraco);font-size:14px;margin:0}
.lpcc-dica{font-size:12px;color:var(--texto-fraco);margin:6px 0 0}
.lpcc-dica a{color:var(--action-text,#1f4fd8)}
@media (max-width:768px){.lpcc{grid-template-columns:1fr}.lpcc-lista{max-height:none}.lpcc-acoes{width:100%}.lpcc-acoes>*{flex:1 1 auto;text-align:center}}` }));
  }

  // Monta a tela em alvo. sb = cliente supabase do painel. Devolve { recarregar }.
  function montar({ sb, alvo, portalDe = raiz.LicitaVigiarChat?.portalDe, linkProcesso }) {
    estilo();
    let dados = null, uid = '', escolhido = '', relogio = null;

    function textoComDestaque(texto) {
      const p = criar('p', { className: 'lpcc-texto' });
      for (const pedaco of pedacosComCnpj(texto, dados.empresa?.cnpj)) p.append(pedaco.cnpj ? criar('mark', { textContent: pedaco.t }) : pedaco.t);
      return p;
    }

    function marcarLidas() {
      const lista = dados.lista.filter((m) => m.processoId === escolhido);
      guardar(`lp-chat-central-lido-ate:${uid}`, JSON.stringify(marcarPregao(json(`lp-chat-central-lido-ate:${uid}`, {}), escolhido, lista, Date.now())));
      // As mesmas mensagens saem da faixa do topo (aviso-chat.js), nesta aba e nas outras.
      const A = raiz.LicitaAvisoChat;
      // Na lista da faixa (máx. 400) só o que ela ainda mostra (janela de 12 h); o resto fica no corte por pregão acima.
      const naJanela = lista.filter((m) => m.alerta && ms(m.detectado) >= Date.now() - JANELA_MS);
      if (A?.marcarLidas && naJanela.length) guardar(`lp-aviso-chat-lidas:${uid}`, JSON.stringify(A.marcarLidas([...estadoLeitura(uid).lidas], naJanela)));
      A?.relerLidas?.();
      desenhar();
      raiz.dispatchEvent?.(new raiz.CustomEvent('lp-chat-central-lidas'));
    }

    function conversa(processo, estado) {
      const caixa = criar('div', { className: 'lpcc-conversa' });
      if (!processo) { caixa.append(criar('p', { className: 'lpcc-vazio', textContent: 'Escolha um pregão na lista para ver as mensagens.' })); return caixa; }
      const lista = dados.lista.filter((m) => m.processoId === processo.id);
      const monitor = dados.monitores[processo.id];
      const cob = cobertura(processo, monitor, portalDe);
      const acoes = criar('div', { className: 'lpcc-acoes' });
      const n = contarNaoLidas(lista, estado).total;
      const lida = criar('button', { type: 'button', className: 'lpcc-btn', textContent: n ? `Marcar como lidas (${n})` : 'Marcar como lidas', disabled: !n });
      lida.addEventListener('click', marcarLidas);
      acoes.append(lida);
      const sala = linkDaSala(processo, monitor, lista);
      if (sala) acoes.append(criar('a', { className: 'lpcc-btn', href: sala, target: '_blank', rel: 'noopener noreferrer', textContent: rotuloSala(sala) }));
      const ligar = linkProcesso || raiz.LicitaAvisoChat?.linkChat;
      const ver = ligar ? ligar({ processoId: processo.id, empresaId: processo.empresa_id }) : null;
      if (ver) acoes.append(criar('a', { className: 'lpcc-btn', href: ver, textContent: 'Ver processo' }));
      caixa.append(criar('div', { className: 'lpcc-topo' }, [criar('h3', { textContent: nomeDoPregao(processo) }),
        criar('span', { className: `lpcc-selo ${cob.nuvem ? 'nuvem' : 'extensao'}`, textContent: cob.rotulo, title: cob.dica }), acoes]));
      caixa.append(criar('p', { className: 'lpcc-dica', textContent: cob.dica }, cob.nuvem ? [] : [' ', criar('a', { href: 'extensao.html', target: '_blank', rel: 'noopener', textContent: 'Instalar a extensão' })]));
      if (!lista.length) {
        caixa.append(criar('p', { className: 'lpcc-vazio', textContent: 'Nenhuma mensagem ainda. O vigia liga sozinho uns 10 minutos antes da sessão; as mensagens aparecem aqui.' }));
        return caixa;
      }
      for (const g of agrupar(lista)) {
        const grupo = criar('div', { className: 'lpcc-grupo' }, [criar('h4', { textContent: `${g.rotulo} · ${g.mensagens.length} ${g.mensagens.length === 1 ? 'mensagem' : 'mensagens'}` })]);
        for (const m of g.mensagens) {
          const nova = naoLida(m, estado);
          const meta = criar('div', { className: 'lpcc-meta' }, [criar('strong', { textContent: m.pregoeiro ? m.autor : 'Sistema' }), dataHora(m.quando)]);
          if (m.citaEmpresa) meta.append(criar('span', { className: 'lpcc-tag', textContent: 'Cita sua empresa' }));
          if (m.paraOutro) meta.append(criar('span', { className: 'lpcc-tag fraca', textContent: 'Para outro licitante' }));
          if (nova) meta.append(criar('span', { className: 'lpcc-tag fraca', textContent: 'Nova' }));
          grupo.append(criar('div', { className: `lpcc-msg${m.citaEmpresa ? ' cita' : ''}${nova ? ' nova' : ''}` }, [meta, textoComDestaque(m.texto)]));
        }
        caixa.append(grupo);
      }
      return caixa;
    }

    // Tudo por textContent: o texto vem do portal do órgão.
    function desenhar() {
      if (!dados) { alvo.replaceChildren(criar('p', { className: 'lpcc-vazio', textContent: 'Carregando os pregões vigiados…' })); return; }
      if (dados.semEmpresa) { alvo.replaceChildren(criar('div', { className: 'lpcc-conversa lpcc-vazio', role: 'status', textContent: 'Escolha a empresa no topo do painel para ver o chat dos pregões dela.' })); return; }
      if (dados.erro) { alvo.replaceChildren(criar('div', { className: 'lpcc-conversa lpcc-vazio', role: 'status', textContent: dados.erro })); return; }
      if (!dados.processos.length) {
        alvo.replaceChildren(criar('div', { className: 'lpcc-conversa' }, [criar('p', { className: 'lpcc-vazio', textContent: 'Nenhum pregão vigiado nesta empresa. No Boletim, no Encontrar Licitações ou no processo, clique em "🔔 Vigiar chat" e as mensagens do pregoeiro passam a aparecer aqui.' })]));
        return;
      }
      const estado = estadoLeitura(uid, dados.processos);
      const { porPregao } = contarNaoLidas(dados.lista, estado);
      // Abre no pregão com mais não lidas (ou o primeiro) e mantém a escolha nas releituras.
      if (!dados.processos.some((p) => p.id === escolhido)) {
        escolhido = [...dados.processos].sort((a, b) => (porPregao[b.id] || 0) - (porPregao[a.id] || 0))[0].id;
      }
      const lista = criar('div', { className: 'lpcc-lista', role: 'list', ariaLabel: 'Pregões vigiados' });
      for (const p of dados.processos) {
        const cob = cobertura(p, dados.monitores[p.id], portalDe);
        const n = porPregao[p.id] || 0;
        const b = criar('button', { type: 'button', className: 'lpcc-pregao' }, [
          criar('span', { className: 'lpcc-nome', textContent: nomeDoPregao(p) }),
          n ? criar('span', { className: 'lpcc-cont', textContent: String(n), title: `${n} não ${n === 1 ? 'lida' : 'lidas'}`, ariaLabel: `${n} não ${n === 1 ? 'lida' : 'lidas'}` }) : criar('span'),
          criar('span', { className: 'lpcc-sub' }, [criar('span', { className: `lpcc-selo ${cob.nuvem ? 'nuvem' : 'extensao'}`, textContent: cob.rotulo }), p.data_sessao ? ` Sessão ${dataHora(p.data_sessao)}` : ''])]);
        b.setAttribute('role', 'listitem');
        b.setAttribute('aria-current', String(p.id === escolhido));
        b.addEventListener('click', () => { escolhido = p.id; desenhar(); });
        lista.append(b);
      }
      alvo.replaceChildren(criar('div', { className: 'lpcc' }, [lista, conversa(dados.processos.find((p) => p.id === escolhido), estado)]));
    }

    async function recarregar() {
      uid = uid || await usuarioId(sb);
      try { dados = await carregar(sb, empresaAtiva()); } catch { dados = { erro: 'Sem conexão agora. Tente de novo em instantes.' }; } // nunca sobra a lista de outra empresa
      desenhar();
    }
    // Releitura a cada 60 s só com a seção aberta e a aba visível (a faixa do topo já avisa na hora pelo Realtime).
    // Ao voltar para a tela relê na hora; chamado de novo com a tela já aberta, não repete a leitura.
    function vigiar(ativa) {
      if (ativa && relogio) return;
      clearInterval(relogio); relogio = null;
      if (!ativa) return;
      void recarregar();
      relogio = setInterval(() => { if (document.visibilityState !== 'hidden') void recarregar(); }, 60000);
    }
    desenhar();
    return { recarregar, vigiar };
  }

  api.contar = contar;
  api.montar = montar;
})(typeof window !== 'undefined' ? window : globalThis);
