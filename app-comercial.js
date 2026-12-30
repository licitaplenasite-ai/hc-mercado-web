/* global document, Element, SUPABASE_URL, SUPABASE_ANON_KEY -- script de navegador; as duas constantes vêm de supabase-config.js */
(function () {
  'use strict';
  // Ligação com o DOM real. A lógica fica em app-comercial-controlador.js (testada com doubles).
  const doc = document;
  let storage = null;
  try { storage = globalThis.localStorage; } catch { storage = null; }
  const C = globalThis.LicitaPlenaComercialControlador;
  // sistema.html marca data-modo="producao" e carrega supabase-js + supabase-config.js. Sem a marca (página
  // do harness QA), o controlador usa as rotas /qa/*. SUPABASE_URL é `const` global, não propriedade de window.
  let autenticacao = null;
  let pedirLogin = null;
  // Mesmo cliente (sessão do usuário, RLS) para a autenticação e para o checklist da esteira.
  let cliente = null;
  if (doc.documentElement.dataset.modo === 'producao') {
    try {
      if (globalThis.supabase && typeof SUPABASE_URL === 'string' && typeof SUPABASE_ANON_KEY === 'string') {
        cliente = globalThis.__lpSb || (globalThis.__lpSb = globalThis.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)); // mesmo cliente da trava-sessao.js
      }
    } catch { cliente = null; }
    autenticacao = C.criarAutenticacaoSupabase({ cliente, fetch: (...args) => globalThis.fetch(...args) });
    // Sem login próprio em produção: volta ao login.html, que traz de volta para cá. O motivo vai como código
    // fixo (o login.html só mostra textos dele), nunca como texto livre na URL.
    const CODIGOS = { [C.MSG.naoAprovado]: 'analise', [C.MSG.sessaoExpirada]: 'expirada', [C.MSG.usuarioMudou]: 'expirada', [globalThis.LicitaPlenaComercialCore.MSG_SESSAO_ENCERRADA]: 'saiu' };
    pedirLogin = (mensagem) => {
      const codigo = CODIGOS[mensagem];
      // O link direto (?empresa=&processo=) volta junto; o login.html só aceita caminho interno.
      globalThis.location.replace('/login?voltar=' + encodeURIComponent('/sistema' + globalThis.location.search) + (codigo ? '&aviso=' + codigo : ''));
    };
  }
  let historico = null; // historico-processo.js: liga depois do ctrl (um chama o outro)
  const ctrl = C.criarControlador({
    autenticacao,
    pedirLogin,
    doc,
    fetch: (...args) => globalThis.fetch(...args),
    storage,
    kit: globalThis.LicitaKitDocumentos,
    identificacao: globalThis.OperacaoIdentificacao,
    // Com cliente supabase: "Usar do catálogo" lê o catálogo da empresa (RLS do usuário) uma vez por processo.
    itens: globalThis.LicitaItensProcesso && cliente && globalThis.CatalogoUsar
      ? { ...globalThis.LicitaItensProcesso, montar: (o) => globalThis.LicitaItensProcesso.montar({ ...o, carregarCatalogo: (empresaId) => globalThis.CatalogoUsar.listarAtivos(cliente, empresaId),
        // Tela única de proposta (27/12, dono): itens do edital entram sozinhos e o que foi salvo na antiga "Minhas
        // propostas" (operacao_propostas) é oferecido para trazer. Sem a tabela ou com erro: segue sem.
        importarSeVazio: true,
        propostaAntiga: (processoId) => cliente.from('operacao_propostas').select('itens').eq('processo_id', processoId).maybeSingle()
          .then(({ data, error }) => (error || !Array.isArray(data?.itens) ? [] : data.itens)) }) }
      : globalThis.LicitaItensProcesso,
    // Sem cliente supabase (harness QA): sem checklist.
    esteira: cliente && globalThis.LicitaChecklistEsteira ? { montar: (o) => globalThis.LicitaChecklistEsteira.montar({ ...o, cliente }) } : null,
    // Licitação anterior do processo: mesma sessão (RLS) do checklist.
    anterior: cliente && globalThis.LicitaLicitacaoAnterior ? { montar: (o) => globalThis.LicitaLicitacaoAnterior.montar({ ...o, cliente }) } : null,
    // "Mudou algo no edital?" (monitor-processo-ui.js): mesma sessão (RLS).
    monitor: cliente && globalThis.LicitaMonitorProcesso ? { montar: (o) => globalThis.LicitaMonitorProcesso.montar({ ...o, cliente }) } : null,
    // Documentos já salvos escolhidos para o processo, .zip e resumo de 1 página (processo-documentos-ui.js): mesma sessão (RLS).
    documentos: cliente && globalThis.LicitaProcessoDocumentos ? { montar: (o) => globalThis.LicitaProcessoDocumentos.montar({ ...o, cliente }) } : null,
    // Robô de lances (modo assistido): configuração e registro no localStorage deste navegador.
    robo: globalThis.LicitaRoboLancesUI ? { montar: (o) => globalThis.LicitaRoboLancesUI.montar({ ...o, storage }) } : null,
    // Tela do processo em abas com cabeçalho fixo (processo-abas.js); a página do harness QA não tem as abas.
    abas: globalThis.LicitaProcessoAbas || null,
    confirmar: (mensagem) => globalThis.confirm(mensagem),
    busca: globalThis.location.search,
    aoAbrirProcesso: (c) => historico?.abriu(c),
    // "Mudou algo no edital?" do Hoje segue a empresa da vista ('' = todas); o próprio módulo some sem dados ou sem a tabela.
    aoMudarVista: (empresaId) => {
      if (cliente) void globalThis.LicitaMonitorProcesso?.montarHoje({ alvo: doc.getElementById('hoje-monitor'), cliente, abrir: (e, p) => ctrl.abrirProcesso(e, p), empresaId });
    },
  });

  // Mesma chave e valores do painel ("claro" | "escuro"); lerTema migra a chave antiga uma vez.
  doc.documentElement.dataset.theme = globalThis.LicitaPlenaComercialCore.lerTema(storage) === 'escuro' ? 'dark' : 'light';

  // O formulário só existe na página do harness QA; sistema.html não tem login próprio.
  doc.getElementById('app-login')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    const email = f.elements.email.value;
    const password = f.elements.password.value;
    f.elements.password.value = '';
    ctrl.entrar(email, password);
  });
  // Retorno na hora do clique (28/12, dono: "clico em Abrir processo e não abre"): a consulta leva segundos.
  function abrirComAviso(botao) {
    if (botao.disabled) return;
    const texto = botao.textContent;
    botao.disabled = true;
    botao.textContent = 'Abrindo…';
    Promise.resolve(ctrl.abrirProcesso(botao.dataset.empresa, botao.dataset.processo)).catch(() => {}).finally(() => { botao.disabled = false; botao.textContent = texto; });
  }
  // Delegação: os botões são recriados a cada renderização do Hoje.
  doc.getElementById('hoje-lista').addEventListener('click', (ev) => {
    const alvo = ev.target instanceof Element ? ev.target : null;
    const abrir = alvo ? alvo.closest('button[data-processo]') : null;
    if (abrir) { abrirComAviso(abrir); return; }
    const preparo = alvo ? alvo.closest('button[data-preparar-empresa]') : null;
    if (preparo) { ctrl.prepararEmpresa(preparo.dataset.prepararEmpresa); return; }
    const novo = alvo ? alvo.closest('button[data-novo-empresa]') : null;
    if (novo) ctrl.abrirNovoProcesso(novo.dataset.novoEmpresa);
  });
  // Meu dia: "Abrir processo" de prazo, sessão ou certidão abre o processo na própria tela (os links vão direto).
  doc.getElementById('hoje-meu-dia')?.addEventListener('click', (ev) => {
    const abrir = ev.target instanceof Element ? ev.target.closest('button[data-processo]') : null;
    if (abrir) abrirComAviso(abrir);
  });
  const formNovo = doc.getElementById('form-novo-processo');
  formNovo.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget.elements;
    ctrl.criarProcesso({ objeto: f.objeto.value, numero: f.numero.value, orgao: f.orgao.value, modalidade: f.modalidade.value });
  });
  doc.getElementById('novo-processo-cancelar').addEventListener('click', () => {
    ctrl.fecharNovoProcesso();
    formNovo.reset();
  });
  if (typeof globalThis.criarHistoricoProcesso === 'function') {
    // reabrir devolve false quando o processo não ficou aberto (403, confirm cancelado): o histórico tira o marcador.
    historico = globalThis.criarHistoricoProcesso(globalThis, {
      reabrir: async (e, p) => { await ctrl.abrirProcesso(e, p); return ctrl.estado().visao === 'processo'; },
      voltar: () => ctrl.voltarHoje(),
    });
  }
  // Saiu da tela com "Abrindo…" em curso: cancela (montar escondido empilhava entrada invisível no histórico).
  globalThis.addEventListener('lp:casca-visivel', (ev) => { if (ev.detail && ev.detail.visivel === false) ctrl.cancelarAbertura(); });
  doc.getElementById('voltar-hoje').addEventListener('click', () => { if (historico) historico.voltarPeloBotao(); else ctrl.voltarHoje(); });
  // Menu "Hoje" da casca (ou link para /sistema) com um processo aberto: mostra a lista do Hoje, como o botão "Voltar para
  // Hoje" (o processo continua montado, rascunho junto). 28/12, varredura no celular.
  globalThis.addEventListener('lp:casca-pedida', () => {
    if (ctrl.estado().visao === 'hoje') return;
    if (historico) historico.voltarPeloBotao(); else ctrl.voltarHoje();
  });
  doc.getElementById('sair').addEventListener('click', () => { ctrl.sair(); });
  doc.getElementById('tentar').addEventListener('click', () => { ctrl.tentarNovamente(); });
  doc.getElementById('empresa-ativa').addEventListener('change', (ev) => { ctrl.selecionarEmpresa(ev.currentTarget.value); });
  doc.getElementById('processo-ativo').addEventListener('change', (ev) => { ctrl.selecionarProcesso(ev.currentTarget.value); });
  doc.getElementById('tema').addEventListener('click', () => {
    const proximo = doc.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    doc.documentElement.dataset.theme = proximo;
    try { storage?.setItem('licitaplena_tema', proximo === 'dark' ? 'escuro' : 'claro'); } catch { /* preferência opcional */ }
  });

  ctrl.iniciar();
  globalThis.__lpTemAlteracoes = () => ctrl.haAlteracoesNaoSalvas(); // casca única (casca.js): não descarta o Hoje com alteração
})();
