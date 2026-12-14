/* global module */
// Tela "Robô de lances" do processo (casca comercial, sistema.html). Modo ASSISTIDO: só sugere; quem envia o
// lance é a pessoa, no portal (ou a extensão, só depois do clique "Sim, dar lance"). No dia do pregão a leitura
// ao vivo da sala é da extensão (extensao-leitura/sala-disputa.mjs); aqui a pessoa pode digitar os valores.
// Estrutura inspirada no "Disputar" da Effecti: configuração geral da disputa + ajuste por item (selo
// "Personalizado"), estado do item com cor fixa, prévia dos próximos lances e simulador (robo-lances.js + motor-lances.js).
// Fora de propósito: "cobrir o próprio lance nos segundos finais" (baixar o preço liderando só para esticar a disputa).
// Não copiamos do Siga Pregão: "manter item aberto" (lance só para esticar a disputa) nem guardar senha gov.br.
// Piso = preço-limite calculado em Itens do processo (custo + margem mínima); nunca vem de IA.
// shortcut: configuração e registro ficam no localStorage deste navegador (como Kanban/filtros do painel);
// se o registro precisar valer como prova entre computadores, mover para tabela com RLS no Supabase.
(function (global) {
  'use strict';
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const LIMITE_REGISTRO = 300;
  const R = () => global.LicitaRoboLances;
  const I = () => global.LicitaItensProcesso;

  // Configuração de um item → parâmetros do simulador, ou erro que diz o que fazer.
  // piso/inicial chegam em centavos (Itens do processo); com "4 casas" viram décimo de milésimo. diferencaMinima já vem na unidade do item.
  // Valor de cada redução vazio = diferença mínima do edital (o portal não aceita menos).
  // Variação máxima (opcional): se maior que a mínima, cada lance sorteia a redução dentro do intervalo.
  function parametrosItem({ piso, inicial, cfg, diferencaMinima }) {
    if (piso === null || piso === undefined) return { ok: false, erro: 'Sem preço-limite: informe custo e margem mínima em Itens do processo.' };
    if (inicial === null || inicial === undefined) return { ok: false, erro: 'Sem proposta: informe o valor unitário do item.' };
    if (piso > inicial) return { ok: false, erro: 'O preço-limite passa da sua proposta: revise o valor unitário ou as margens.' };
    const { casas, arredondar } = R().casasDe(cfg), k = casas === 4 ? 100n : 1n;
    const base = { ok: true, casas, arredondar, piso: piso * k, inicial: inicial * k, intervalo: R().intervaloMs(cfg.intervalo), quandoNaoDa1: R().QUANDO_NAO_DA_1[cfg.quandoNaoDa1] ? cfg.quandoNaoDa1 : 'parar' };
    let d;
    if (!String(cfg.valor ?? '').trim() && typeof diferencaMinima === 'bigint') d = { ok: true, centavos: diferencaMinima, aviso: '', doEdital: true };
    else d = R().decremento({ tipo: cfg.tipo, valor: cfg.valor, referencia: inicial * k, diferencaMinima, casas });
    if (!d.ok) return d;
    let variacaoMax = null;
    if (String(cfg.valorMax ?? '').trim()) {
      const m = R().decremento({ tipo: cfg.tipo, valor: cfg.valorMax, referencia: inicial * k, diferencaMinima, casas });
      if (!m.ok) return { ok: false, erro: m.erro.replace('Valor de cada redução', 'Variação máxima') };
      if (m.centavos < d.centavos) return { ok: false, erro: 'A variação máxima precisa ser igual ou maior que a mínima.' };
      if (m.centavos > d.centavos) variacaoMax = m.centavos;
    }
    return { ...base, decremento: d.centavos, variacaoMax, aviso: d.aviso, doEdital: Boolean(d.doEdital) };
  }
  // Estado do item com cor fixa na tela (legenda no topo). Só usa o que a pessoa marcou ou digitou.
  const ESTADOS = Object.freeze({ aguardando: 'Aguardando', primeiro: 'Disputando em 1º', superado: 'Superado', piso: 'No piso', encerrado: 'Encerrado/Desclassificado' });
  function estadoItem({ situacao, selo = null, meu = null, piso = null, motivo = null }) {
    if (situacao === 'encerrado') return 'encerrado';
    if (situacao !== 'disputa' || !selo) return 'aguardando';
    if (selo === 'ganhando') return 'primeiro';
    if (motivo === 'piso' || (typeof meu === 'bigint' && typeof piso === 'bigint' && meu <= piso)) return 'piso';
    return 'superado';
  }
  // Campos que a configuração geral define e cada item pode sobrescrever.
  const PADRAO = Object.freeze({ tipo: 'reais', valor: '', valorMax: '', intervalo: '20', arredondar: '2', naoAguardar: false, quandoNaoDa1: 'parar' });
  // Item personalizado = algum campo salvo nele diferente do padrão atual. Lê a caixa antiga "4 casas" (casas4).
  function personalizados(salvo = {}, padrao = PADRAO) {
    const s = 'casas4' in salvo && !('arredondar' in salvo) ? { ...salvo, arredondar: salvo.casas4 ? '4' : '2' } : salvo;
    return Object.keys(PADRAO).filter((k) => k in s && String(s[k]) !== String(padrao[k] ?? PADRAO[k]));
  }
  const ABAS = Object.freeze({ disputa: 'Em disputa', aguardando: 'Aguardando disputa', encerrado: 'Encerrados' });
  // Entradas do registro que valem guardar: o que o robô sugeriu, bloqueou e o resultado.
  function entradasRegistro(log, { itemId, rotulo, modo, rodada, em }) {
    return log.filter((e) => ['sugestao', 'bloqueado', 'fim'].includes(e.tipo))
      .map((e) => ({ em, rodada, modo, itemId, rotulo, t: e.t, tipo: e.tipo, texto: e.texto }));
  }

  function montar({ alvo, contexto, requisitar = global.fetch.bind(global), storage = null }) {
    if (!alvo || !contexto || !UUID.test(contexto.empresaId || '') || !UUID.test(contexto.processoId || '')) throw new Error('Contexto do robô inválido');
    const doc = alvo.ownerDocument || global.document;
    const chave = `licitaplena_robo_${contexto.empresaId}_${contexto.processoId}`;
    const chaveRegistro = `licitaplena_robo_registro_${contexto.empresaId}_${contexto.processoId}`;
    const ler = (k, padrao) => { try { const v = JSON.parse(storage?.getItem(k) || 'null'); return v && typeof v === 'object' ? v : padrao; } catch { return padrao; } };
    const gravar = (k, v) => { try { storage?.setItem(k, JSON.stringify(v)); } catch { /* armazenamento opcional (aba privada) */ } };
    let vivo = true, itens = [], precos = new Map();
    const config = ler(chave, {});
    config.modo = R().MODOS[config.modo] ? config.modo : 'aberto';
    config.itens = config.itens && typeof config.itens === 'object' ? config.itens : {};
    config.rodada = Number.isInteger(config.rodada) ? config.rodada : 0;
    config.estrategia = R().ESTRATEGIAS[config.estrategia] ? config.estrategia : 'dentro10';
    if (!config.padrao || typeof config.padrao !== 'object') {
      // Versão anterior gravava todos os campos em cada item: tira o que era só o valor de fábrica (senão tudo vira "Personalizado").
      for (const salvo of Object.values(config.itens)) {
        if (!salvo || typeof salvo !== 'object') continue;
        if ('casas4' in salvo) { if (salvo.casas4 && !('arredondar' in salvo)) salvo.arredondar = '4'; delete salvo.casas4; }
        for (const k of Object.keys(PADRAO)) if (k in salvo && String(salvo[k]) === String(PADRAO[k])) delete salvo[k];
      }
    }
    config.padrao = { ...PADRAO, ...(config.padrao && typeof config.padrao === 'object' ? config.padrao : {}) };
    const abertos = new Set(); // cartões com "Configuração deste item" aberta (sobrevive ao redesenho)
    let aba = null; // aba escolhida; sem escolha, a primeira com itens
    let pagina = 1, tamanho = 10; // edital de 200 itens: 10 cartões por vez (paginacao-ui.js)
    let registro = Array.isArray(ler(chaveRegistro, null)) ? ler(chaveRegistro, null) : [];
    const salvarConfig = () => gravar(chave, config);

    function h(tag, attrs = {}, ...filhos) {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'texto') n.textContent = v; else if (k === 'classe') n.className = v; else n.setAttribute(k, v === true ? '' : v);
      }
      n.append(...filhos.filter(Boolean));
      return n;
    }
    const el = (s) => alvo.querySelector(s);
    const reais = (c, casas = 2) => (typeof c === 'bigint' ? R().reais(c, casas) : '—');
    const opcoesModo = Object.entries(R().MODOS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    const opcoesEstrategia = Object.entries(R().ESTRATEGIAS).map(([v, t]) => `<option value="${v}">${t}${v === 'dentro10' ? ' (recomendado)' : ''}</option>`).join('');
    alvo.innerHTML = `<h2 id="robo-titulo" tabindex="-1">Robô de lances</h2>
      <p class="robo-faixa" data-situacao="atencao"><strong>Modo assistido.</strong> O robô só sugere o próximo lance; quem envia é você, no portal (ou a extensão, depois do seu clique em "Sim, dar lance"). O site nunca dá lance sozinho.</p>
      <p class="itens-apoio">No dia do pregão, a leitura ao vivo da sala é feita pela <a href="extensao.html" target="_blank" rel="noopener">extensão do LicitaPlena</a>. Aqui no site você pode digitar o melhor lance e o seu nos itens <strong>Em disputa</strong> para ver o estado e a sugestão. Nunca pedimos nem guardamos a senha gov.br.</p>
      <details class="robo-geral" open>
      <summary>Configuração geral da disputa <span class="itens-apoio">vale para todos os itens; cada item pode ter a sua</span></summary>
      <fieldset class="robo-processo"><legend>Regras da disputa (do edital)</legend>
        <div class="robo-grade">
          <div class="itens-campo"><label for="robo-modo">Modo de disputa</label><select id="robo-modo" data-robo-modo>${opcoesModo}</select></div>
          <div class="itens-campo"><label for="robo-diferenca">Diferença mínima entre lances (R$)</label><input id="robo-diferenca" data-robo-diferenca inputmode="decimal" autocomplete="off" placeholder="Ex.: 0,10"></div>
          <div class="itens-campo"><label for="robo-concorrentes">Concorrentes no simulador</label><select id="robo-concorrentes" data-robo-concorrentes>${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></div>
          <div class="itens-campo robo-estrategia"><label for="robo-estrategia">Estratégia no aberto e fechado</label><select id="robo-estrategia" data-robo-estrategia>${opcoesEstrategia}</select></div>
        </div>
        <p class="itens-apoio" data-robo-dica-estrategia></p>
        <p class="itens-apoio">Intervalo mínimo usado: 20 s entre os seus lances e 3 s depois do melhor lance de outro fornecedor. O portal pode exigir mais; nunca menos.</p>
      </fieldset>
      <fieldset class="robo-processo"><legend>Padrão dos lances</legend>
        <div data-robo-padrao class="robo-config"></div>
        <p class="itens-apoio">Itens com o selo <strong>Personalizado</strong> mantêm a configuração própria até você usar Voltar ao padrão no cartão ou aplicar a todos.</p>
        <div class="itens-acoes"><button type="button" data-robo-aplicar-todos>Aplicar a todos os itens</button></div>
      </fieldset>
      </details>
      <p data-robo-estado role="status" aria-live="polite"></p>
      <ul class="robo-estados" data-robo-estados aria-label="Quantos itens em cada estado (legenda das cores)"></ul>
      <div class="robo-abas" role="tablist" aria-label="Itens por situação no portal" data-robo-abas></div>
      <div data-robo-itens class="robo-itens" role="tabpanel"></div>
      <div data-robo-paginas></div>
      <div class="itens-acoes"><button type="button" class="app-primario" data-robo-simular>Simular disputa</button><button type="button" data-robo-atualizar>Atualizar itens</button></div>
      <section data-robo-resultado class="robo-resultado" aria-labelledby="robo-resultado-titulo" hidden>
        <h3 id="robo-resultado-titulo" tabindex="-1">Resultado da simulação</h3>
        <p class="itens-apoio">Disputa fictícia em tempo acelerado, com concorrentes inventados. Não prevê o resultado real.</p>
        <ul data-robo-resumo class="robo-resumo"></ul>
        <details class="robo-tempo"><summary>Ver linha do tempo da disputa (inclui lances dos concorrentes)</summary><div class="tabela-rolagem" tabindex="0" role="region" aria-label="Linha do tempo da simulação"><table><thead><tr><th scope="col">Tempo</th><th scope="col">Item</th><th scope="col">Evento</th><th scope="col">Valor</th></tr></thead><tbody data-robo-linhas></tbody></table></div></details>
      </section>
      <section class="robo-registro" aria-labelledby="robo-registro-titulo">
        <h3 id="robo-registro-titulo">Registro do robô</h3>
        <p class="itens-apoio">O que o robô sugeriu ou bloqueou em cada rodada (guardado neste navegador, últimas ${LIMITE_REGISTRO} linhas).</p>
        <ul data-robo-registro class="robo-registro-lista"></ul>
        <div class="itens-acoes"><button type="button" data-robo-limpar>Limpar registro</button></div>
      </section>`;
    el('[data-robo-modo]').value = config.modo;
    el('[data-robo-diferenca]').value = config.diferenca || '';
    el('[data-robo-concorrentes]').value = String(config.concorrentes || 3);
    el('[data-robo-estrategia]').value = config.estrategia;
    const dicaEstrategia = () => {
      const p = el('[data-robo-dica-estrategia]');
      p.textContent = config.modo !== 'aberto_fechado' ? 'A estratégia só vale no modo Aberto e fechado. Nos outros modos o robô cobre o melhor lance até o seu piso.'
        : config.estrategia === 'dentro10' ? 'Na fase aberta inicial o robô não faz nada. Na fase aleatória (até 10 min) ele só tenta ficar até 10% do 1º colocado, sem buscar o 1º lugar, para ser chamado ao lance fechado. No fim, sugere o lance fechado no seu piso.'
          : 'O robô cobre o melhor lance a cada rodada até o seu piso, também na fase aleatória.';
    };
    dicaEstrategia();
    const estado = (t, tipo = '') => { const p = el('[data-robo-estado]'); p.textContent = t; p.dataset.situacao = tipo; };
    const diferencaMinima = (casas = 2) => R().valorDe(config.diferenca, casas);
    const personalizadosDe = (id) => personalizados(config.itens[id] || {}, config.padrao);
    // Item = padrão geral + só os campos personalizados dele + os dados próprios (situação, lances lidos, ligado).
    const cfgItem = (id) => {
      const salvo = config.itens[id] || {}, proprio = {};
      for (const k of personalizadosDe(id)) proprio[k] = k === 'arredondar' && !('arredondar' in salvo) ? (salvo.casas4 ? '4' : '2') : salvo[k];
      return { ligado: Boolean(salvo.ligado), situacao: salvo.situacao || 'aguardando', melhorOutro: salvo.melhorOutro || '', meu: salvo.meu || '', ...config.padrao, ...proprio };
    };
    const voltarPadrao = (id) => { const salvo = config.itens[id]; if (salvo) for (const k of [...Object.keys(PADRAO), 'casas4']) delete salvo[k]; };
    const situacaoDe = (id) => (ABAS[cfgItem(id).situacao] ? cfgItem(id).situacao : 'aguardando');
    const caixa = (attr, campo, rotulo, marcado, extra = {}) => { const c = h('input', { type: 'checkbox', [attr]: campo, ...extra }); c.checked = Boolean(marcado); return h('label', { classe: 'robo-opcao' }, c, ` ${rotulo}`); };
    // Campos da configuração (iguais no padrão geral e no item). attr = data-padrao (geral) ou data-campo (item).
    function camposConfig(p, v, attr, dif) {
      const { casas } = R().casasDe(v);
      const sel = (campo, rotulo, opcoes, extra = {}) => { const s = h('select', { [attr]: campo, 'aria-label': rotulo, ...extra }, ...opcoes.map(([o, t]) => h('option', { value: o, texto: t }))); s.value = String(v[campo]); return s; };
      const textoDif = typeof dif === 'bigint' ? `mín. do edital: ${reais(dif, casas)}` : (v.tipo === 'percentual' ? 'Ex.: 0,5' : 'Ex.: 0,50');
      const marcada = R().QUANDO_NAO_DA_1[v.quandoNaoDa1] ? v.quandoNaoDa1 : 'parar';
      const estrategia = (valor, rotulo) => caixa(attr, 'quandoNaoDa1', rotulo, marcada === valor, { id: `${p}-q-${valor}`, value: valor, disabled: marcada !== 'parar' && marcada !== valor });
      return [
        h('div', { classe: 'robo-grade' },
          h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-dec`, texto: 'Variação mínima por lance' }),
            h('div', { classe: 'robo-junto' }, h('input', { id: `${p}-dec`, [attr]: 'valor', inputmode: 'decimal', autocomplete: 'off', placeholder: textoDif, value: v.valor }),
              sel('tipo', 'Unidade da variação', [['reais', 'R$'], ['percentual', '%']]))),
          h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-max`, texto: 'Variação máxima (opcional)' }),
            h('input', { id: `${p}-max`, [attr]: 'valorMax', inputmode: 'decimal', autocomplete: 'off', placeholder: 'igual à mínima', value: v.valorMax })),
          h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-int`, texto: 'Intervalo entre seus lances (s)' }),
            h('input', { id: `${p}-int`, [attr]: 'intervalo', inputmode: 'numeric', autocomplete: 'off', placeholder: 'mín. 20', value: v.intervalo })),
          h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-arr`, texto: 'Arredondar o lance' }),
            sel('arredondar', 'Arredondar o lance', [['0', 'Sem centavos'], ['1', '1 casa decimal'], ['2', '2 casas (centavos)'], ['3', '3 casas'], ['4', '4 casas']], { id: `${p}-arr` }))),
        h('p', { classe: 'itens-apoio', texto: 'Com variação máxima maior que a mínima, cada lance sorteia a redução nesse intervalo (nunca menos que a diferença mínima do edital). O arredondamento é sempre para baixo e nunca passa do piso.' }),
        h('div', { classe: 'robo-opcoes' }, caixa(attr, 'naoAguardar', 'Não aguardar os segundos finais para enviar lances', v.naoAguardar, { id: `${p}-na` })),
        h('fieldset', { classe: 'robo-estrategias' }, h('legend', { texto: 'Quando o 1º lugar não der mais (cobrir passaria do piso)' }),
          estrategia('posicao', 'Disputar a melhor posição possível: baixa aos poucos, pela variação, até o piso'),
          estrategia('limite', 'Dar lance no valor limite: vai direto ao piso'),
          h('p', { classe: 'itens-apoio', texto: marcada === 'parar' ? 'Sem marcar, o robô para de sugerir. Escolha só uma: as duas não combinam.' : 'Para trocar, desmarque a opção marcada (as duas não combinam).' })),
      ];
    }
    const renderPadrao = () => el('[data-robo-padrao]').replaceChildren(...camposConfig('robo-padrao', config.padrao, 'data-padrao', diferencaMinima(R().casasDe(config.padrao).casas)));
    // Sorteio fixo por leitura (item + valores digitados): a sugestão não muda a cada redesenho.
    const sorteioDe = (n, meu, melhorOutro) => R().aleatorio(n * 7919 + Number(((meu ?? 0n) * 31n + (melhorOutro ?? 0n)) % 2147483647n))();
    function analisar(i) {
      const cfg = cfgItem(i.id), d = dadosItem(i), situacao = situacaoDe(i.id);
      const { casas } = R().casasDe(cfg), dif = diferencaMinima(casas), chec = parametrosItem({ ...d, cfg, diferencaMinima: dif });
      const meu = R().valorDe(cfg.meu, casas), melhorOutro = R().valorDe(cfg.melhorOutro, casas);
      const opcoes = chec.ok ? { piso: chec.piso, decremento: chec.decremento, variacaoMax: chec.variacaoMax, arredondar: chec.arredondar, casas, diferencaMinima: dif, quandoNaoDa1: chec.quandoNaoDa1 } : null;
      const aoVivo = situacao === 'disputa' && opcoes
        ? R().sugestaoAoVivo({ modo: config.modo, estrategia: config.estrategia, meu, melhorOutro, sorteio: sorteioDe(itens.indexOf(i) + 1, meu, melhorOutro), ...opcoes })
        : null;
      const estadoI = estadoItem({ situacao, selo: aoVivo?.selo, meu, piso: chec.ok ? chec.piso : null, motivo: aoVivo?.motivo });
      return { cfg, d, situacao, casas, dif, chec, opcoes, aoVivo, meu, estado: estadoI };
    }
    const rotuloItem = (i) => `Item ${i.identificador || '—'}${i.descricao ? ` · ${String(i.descricao).slice(0, 80)}` : ''}`;
    const dadosItem = (i) => {
      const c = precos.get(i.id);
      return { piso: c?.limite ?? R().centavosDe(i.valorUnitarioMinimo), inicial: R().centavosDe(i.valorUnitario) ?? c?.alvo ?? null };
    };

    function renderAbas() {
      const contagem = Object.fromEntries(Object.keys(ABAS).map((k) => [k, itens.filter((i) => situacaoDe(i.id) === k).length]));
      if (!ABAS[aba]) aba = ['disputa', 'aguardando', 'encerrado'].find((k) => contagem[k]) || 'aguardando';
      el('[data-robo-abas]').replaceChildren(...Object.entries(ABAS).map(([k, t]) => h('button', { type: 'button', role: 'tab', id: `robo-aba-${k}`,
        'aria-selected': k === aba ? 'true' : 'false', 'data-robo-aba': k, texto: `${t} (${contagem[k]})` })));
      el('[data-robo-itens]').setAttribute('aria-labelledby', `robo-aba-${aba}`);
    }
    function renderItens() {
      const caixaItens = el('[data-robo-itens]');
      if (!itens.length) { el('[data-robo-abas]').replaceChildren(); el('[data-robo-estados]').replaceChildren(); caixaItens.replaceChildren(h('p', { classe: 'itens-apoio', texto: 'Nenhum item no processo. Cadastre os itens em Itens do processo.' })); return; }
      renderAbas();
      const analises = new Map(itens.map((i) => [i.id, analisar(i)]));
      const porEstado = Object.fromEntries(Object.keys(ESTADOS).map((k) => [k, 0]));
      for (const a of analises.values()) porEstado[a.estado]++;
      el('[data-robo-estados]').replaceChildren(...Object.entries(ESTADOS).map(([k, t]) => h('li', { 'data-estado': k }, h('strong', { texto: String(porEstado[k]) }), ` ${t}`)));
      const todosDaAba = itens.filter((i) => situacaoDe(i.id) === aba), PG = global.LicitaPaginacao, f = PG ? PG.fatiar(todosDaAba, pagina, tamanho) : null;
      const daAba = f ? f.itens : todosDaAba;
      if (f) pagina = f.pagina;
      el('[data-robo-paginas]').replaceChildren(...(f && f.total > PG.TAMANHOS[0] ? [PG.barra(alvo.ownerDocument || global.document, { fatia: f, rotulo: 'itens', id: 'robo-paginas',
        mudar: (n) => { pagina = n.pagina; tamanho = n.tamanho; renderItens(); caixaItens.scrollIntoView?.({ block: 'start' }); } })] : []));
      if (!daAba.length) { caixaItens.replaceChildren(h('p', { classe: 'itens-apoio', texto: `Nenhum item em "${ABAS[aba]}". Mude a situação do item no próprio cartão.` })); return; }
      caixaItens.replaceChildren(...daAba.map((i) => {
        const { cfg, d, situacao, casas, dif, chec, opcoes, aoVivo, meu, estado: est } = analises.get(i.id), p = `robo-${i.id}`, pers = personalizadosDe(i.id).length > 0;
        const esperar = aoVivo?.valor && !cfg.naoAguardar && config.modo !== 'aberto_fechado' ? ' Aguarde os segundos finais do relógio para enviar.' : '';
        const campoValor = (campo, rotulo, ajuda) => h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-${campo}`, texto: rotulo }),
          h('input', { id: `${p}-${campo}`, 'data-campo': campo, inputmode: 'decimal', autocomplete: 'off', placeholder: ajuda, value: cfg[campo] }));
        const selSituacao = h('select', { id: `${p}-sit`, 'data-campo': 'situacao' }, ...Object.entries(ABAS).map(([v, t]) => h('option', { value: v, texto: t })));
        selSituacao.value = situacao;
        // Prévia "simular antes": a partir do seu lance digitado (ou da proposta), até o piso.
        const previa = opcoes && situacao !== 'encerrado' ? R().previaLances({ inicial: meu && situacao === 'disputa' ? meu : chec.inicial, semente: itens.indexOf(i) + 1, ...opcoes }) : null;
        const fimPrevia = { piso: `depois disso, chega ao piso (${reais(chec.piso, casas)}).`, quantidade: 'e segue até o piso.', diferenca_minima: 'depois disso, a diferença mínima do edital não deixa baixar.', sem_melhoria: 'depois disso, não há lance possível.' };
        const textoVariacao = chec.ok ? (chec.variacaoMax ? `entre ${reais(chec.decremento, casas)} e ${reais(chec.variacaoMax, casas)} (sorteado)` : reais(chec.decremento, casas)) : '';
        const config_ = h('details', { classe: 'robo-item-config', 'data-robo-config': i.id, open: abertos.has(i.id) },
          h('summary', {}, 'Configuração deste item', pers ? h('span', { classe: 'robo-personalizado', texto: 'Personalizado' }) : h('span', { classe: 'itens-apoio', texto: ' · segue o padrão geral' })),
          ...camposConfig(p, cfg, 'data-campo', dif),
          pers ? h('div', { classe: 'itens-acoes' }, h('button', { type: 'button', 'data-robo-voltar': i.id, texto: 'Voltar ao padrão' })) : null);
        return h('article', { classe: 'robo-item', 'data-robo-item': i.id, 'data-ligado': cfg.ligado ? 'sim' : 'nao', 'data-situacao-item': situacao, 'data-estado': est },
          h('div', { classe: 'robo-item-topo' }, h('h4', { texto: rotuloItem(i) }),
            h('span', { classe: 'robo-estado', 'data-estado': est, texto: ESTADOS[est] + (aoVivo?.selo === 'empate' ? ' (empate)' : '') }),
            pers ? h('span', { classe: 'robo-personalizado', texto: 'Personalizado' }) : null),
          h('dl', { classe: 'robo-valores' },
            h('div', {}, h('dt', { texto: 'Sua proposta' }), h('dd', { texto: reais(chec.ok ? chec.inicial : d.inicial, chec.ok ? casas : 2) })),
            h('div', {}, h('dt', { texto: 'Lance mínimo (seu piso)' }), h('dd', { texto: reais(chec.ok ? chec.piso : d.piso, chec.ok ? casas : 2) }))),
          h('div', { classe: 'robo-grade' },
            h('div', { classe: 'itens-campo' }, h('label', { for: `${p}-sit`, texto: 'Situação no portal' }), selSituacao)),
          situacao === 'disputa' ? h('div', { classe: 'robo-ao-vivo' },
            h('div', { classe: 'robo-grade' }, campoValor('melhorOutro', 'Melhor lance de outro fornecedor (R$)', 'como aparece no portal'), campoValor('meu', 'Meu lance (R$)', 'como aparece no portal')),
            h('p', { classe: 'robo-sugestao', 'data-robo-sugestao': '', role: 'status', 'aria-live': 'polite', 'data-tem-valor': aoVivo?.valor ? 'sim' : 'nao',
              texto: aoVivo ? aoVivo.texto + esperar : (chec.ok ? '' : 'Complete a configuração do item para ver a sugestão.') })) : null,
          previa && previa.lances.length ? h('div', { classe: 'robo-previa' },
            h('p', { classe: 'itens-apoio', texto: 'Prévia: se um concorrente cobrir o seu lance pela diferença mínima a cada rodada, seus próximos lances seriam' }),
            h('ol', { 'aria-label': 'Próximos lances previstos' }, ...previa.lances.map((l) => h('li', { 'data-tipo': l.tipo, texto: reais(l.valor, casas) }))),
            h('p', { classe: 'itens-apoio', texto: fimPrevia[previa.fim] || '' })) : null,
          config_,
          h('label', { classe: 'robo-ligar' }, (() => { const c = h('input', { type: 'checkbox', 'data-campo': 'ligado' }); c.checked = cfg.ligado; return c; })(), ' Robô ligado neste item'),
          h('p', { classe: 'itens-campo-estado', 'data-situacao': chec.ok ? (chec.aviso ? 'erro' : 'ok') : (cfg.valor || cfg.ligado ? 'erro' : ''), 'aria-live': 'polite',
            texto: chec.ok ? (chec.aviso || `Pronto: baixa ${textoVariacao} por lance${chec.doEdital ? ' (diferença mínima do edital)' : ''}, até ${reais(chec.piso, casas)}.`) : (cfg.valor || cfg.ligado || d.piso === null ? chec.erro : 'Informe a variação mínima ou a diferença mínima do edital.') }));
      }));
    }
    function renderRegistro() {
      const ul = el('[data-robo-registro]');
      if (!registro.length) { ul.replaceChildren(h('li', { classe: 'itens-apoio', texto: 'Nada registrado ainda.' })); return; }
      ul.replaceChildren(...registro.slice(-40).reverse().map((e) => h('li', { 'data-tipo': e.tipo },
        h('span', { classe: 'robo-quando', texto: `Rodada ${e.rodada} · ${R().MODOS[e.modo] || e.modo} · ${R().relogio(e.t)}` }),
        h('span', { texto: ` ${e.rotulo}: ${e.texto}` }))));
    }

    async function chamar(corpo) {
      try {
        const r = await requisitar('/api/kit-documentos', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ empresaId: contexto.empresaId, processoId: contexto.processoId, ...corpo }) });
        return { r, j: await r.json().catch(() => null) };
      } catch { return { r: null, j: null }; }
    }
    async function carregar() {
      estado('Carregando itens…', 'carregando');
      const todos = []; let depois = null;
      for (let n = 0; n < 11; n++) {
        const { r, j } = await chamar({ acao: 'listarItens', ...(depois ? { afterId: depois } : {}) });
        if (!vivo) return;
        // Resposta de outro processo é descartada (mesma regra de Itens do processo).
        if (!r || !r.ok || !j || j.empresa?.id !== contexto.empresaId || j.processo?.id !== contexto.processoId) { estado(j?.erro || 'Não foi possível carregar os itens. Use Atualizar itens.', 'erro'); return; }
        todos.push(...(j.itens || []));
        if (j.paginacaoItens?.hasMore !== true) break;
        depois = j.paginacaoItens.nextCursor;
      }
      const { r, j } = await chamar({ acao: 'lerPremissas' });
      if (!vivo) return;
      itens = todos;
      precos = I()?.calcularPrecos ? I().calcularPrecos(itens, r && r.ok ? j?.premissas : {}) : new Map();
      renderItens(); estado(itens.length ? '' : 'Sem itens neste processo.');
    }

    function simular() {
      const modo = config.modo, qtd = Number(config.concorrentes || 3);
      const ligados = itens.filter((i) => cfgItem(i.id).ligado);
      if (!ligados.length) { estado('Ligue o robô em pelo menos um item.', 'erro'); return; }
      config.rodada += 1; salvarConfig();
      const em = new Date().toISOString(), resumo = [], linhas = [];
      for (const i of ligados) {
        const cfg = cfgItem(i.id), { casas } = R().casasDe(cfg), dif = diferencaMinima(casas);
        const par = parametrosItem({ ...dadosItem(i), cfg, diferencaMinima: dif });
        const rotulo = rotuloItem(i);
        if (!par.ok) { resumo.push(h('li', { 'data-situacao': 'erro', texto: `${rotulo}: ${par.erro}` })); continue; }
        // Semente = rodada + posição do item: a mesma rodada se repete igual, a próxima muda os concorrentes.
        const semente = config.rodada * 1000 + itens.indexOf(i) + 1;
        const concorrentes = R().gerarConcorrentes({ semente, quantidade: qtd, referencia: par.inicial, piso: par.piso });
        const { log, resultado } = R().simular({ itemId: i.id, modo, piso: par.piso, inicial: par.inicial, decremento: par.decremento, intervalo: par.intervalo, diferencaMinima: dif, concorrentes, semente,
          casas, aguardarFinal: !cfg.naoAguardar, estrategia: config.estrategia, variacaoMax: par.variacaoMax, arredondar: par.arredondar, quandoNaoDa1: par.quandoNaoDa1 });
        resumo.push(h('li', { 'data-situacao': resultado.voceVenceu ? 'ok' : 'atencao' },
          h('strong', { texto: `${rotulo}: ` }),
          h('span', { texto: resultado.voceVenceu ? `você ficou em 1º com ${reais(resultado.seu, casas)}` : `você ficou em ${resultado.posicao}º com ${reais(resultado.seu, casas)}; melhor ${reais(resultado.melhor, casas)}` }),
          h('span', { classe: 'itens-apoio', texto: ` · ${resultado.sugestoes} sugestões · ${resultado.prorrogacoes} prorrogações · ${R().relogio(resultado.fimMs)} de disputa` })));
        for (const e of log) linhas.push(h('tr', { 'data-tipo': e.tipo }, h('td', { texto: R().relogio(e.t) }), h('td', { texto: i.identificador || '—' }), h('td', { texto: e.texto }), h('td', { texto: e.valor === null ? '' : reais(e.valor, casas) })));
        registro = registro.concat(entradasRegistro(log, { itemId: i.id, rotulo, modo, rodada: config.rodada, em })).slice(-LIMITE_REGISTRO);
      }
      gravar(chaveRegistro, registro);
      el('[data-robo-resumo]').replaceChildren(...resumo);
      el('[data-robo-linhas]').replaceChildren(...linhas);
      el('[data-robo-resultado]').hidden = false;
      renderRegistro();
      estado(`Rodada ${config.rodada} simulada (${R().MODOS[modo]}).`, 'ok');
      el('#robo-resultado-titulo').focus?.();
    }

    const lerCampo = (t, campo) => (t.type !== 'checkbox' ? t.value.trim().slice(0, 20) : campo === 'quandoNaoDa1' ? (t.checked ? t.value : 'parar') : t.checked);
    alvo.addEventListener('toggle', (ev) => {
      const id = ev.target.dataset?.roboConfig;
      if (id) { if (ev.target.open) abertos.add(id); else abertos.delete(id); }
    }, true);
    alvo.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.dataset.roboModo !== undefined) { config.modo = R().MODOS[t.value] ? t.value : 'aberto'; dicaEstrategia(); renderItens(); }
      else if (t.dataset.roboEstrategia !== undefined) { config.estrategia = R().ESTRATEGIAS[t.value] ? t.value : 'dentro10'; dicaEstrategia(); renderItens(); }
      else if (t.dataset.roboDiferenca !== undefined) { config.diferenca = t.value.trim(); renderPadrao(); renderItens(); }
      else if (t.dataset.roboConcorrentes !== undefined) config.concorrentes = Number(t.value);
      else if (t.dataset.padrao && t.dataset.padrao in PADRAO) {
        config.padrao[t.dataset.padrao] = lerCampo(t, t.dataset.padrao);
        renderPadrao(); renderItens();
        (t.id ? doc.getElementById(t.id) : alvo.querySelector(`[data-robo-padrao] [data-padrao="${t.dataset.padrao}"]`))?.focus?.();
      } else if (t.dataset.campo) {
        const id = t.closest('[data-robo-item]')?.dataset.roboItem;
        if (!id) return;
        const campo = t.dataset.campo, valor = lerCampo(t, campo), novo = { ...(config.itens[id] || {}), [campo]: valor };
        // Igual ao padrão geral = não personaliza (o item volta a seguir o padrão nesse campo).
        if (campo in PADRAO && String(valor) === String(config.padrao[campo])) delete novo[campo];
        config.itens[id] = novo;
        // Mudou a situação: o item vai para outra aba; a aba atual continua a mesma.
        renderItens();
        (t.id ? doc.getElementById(t.id) : alvo.querySelector(`[data-robo-item="${id}"] [data-campo="${t.dataset.campo}"]`))?.focus?.();
      } else return;
      salvarConfig();
    });
    alvo.addEventListener('click', (ev) => {
      const b = ev.target.closest?.('button');
      if (!b) return;
      if (b.dataset.roboAba) { aba = b.dataset.roboAba; pagina = 1; renderItens(); el(`#robo-aba-${aba}`)?.focus?.(); }
      else if (b.dataset.roboSimular !== undefined) simular();
      else if (b.dataset.roboAtualizar !== undefined) void carregar();
      else if (b.dataset.roboLimpar !== undefined) { registro = []; gravar(chaveRegistro, registro); renderRegistro(); }
      else if (b.dataset.roboVoltar) { voltarPadrao(b.dataset.roboVoltar); salvarConfig(); renderItens(); el(`[data-robo-item="${b.dataset.roboVoltar}"] summary`)?.focus?.(); }
      else if (b.dataset.roboAplicarTodos !== undefined) {
        const n = Object.keys(config.itens).filter((id) => personalizadosDe(id).length).length;
        if (n && doc.defaultView?.confirm && !doc.defaultView.confirm(`${n} item(ns) personalizado(s) vão voltar ao padrão geral. Continuar?`)) return;
        for (const id of Object.keys(config.itens)) voltarPadrao(id);
        salvarConfig(); renderItens(); estado(n ? `Padrão aplicado a todos os itens (${n} personalizado(s) voltaram ao padrão).` : 'Todos os itens já seguem o padrão geral.', 'ok');
      }
    });
    renderPadrao();
    renderRegistro();
    void carregar();
    return { fechar() { vivo = false; alvo.replaceChildren(); } };
  }

  const api = { montar, parametrosItem, entradasRegistro, estadoItem, personalizados, ESTADOS, PADRAO };
  global.LicitaRoboLancesUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
