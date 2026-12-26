/* global window, document, location, module, requestAnimationFrame -- script de navegador (funções puras testadas no Node) */
// Estado de cada tela nesta aba (24/11, dono: "trocar de tela tem que continuar do jeito que tá; se eu voltar, continua.
// Só muda se eu atualizar ou buscar outra coisa"). Guarda filtros e o resultado da última busca de cada tela e a rolagem,
// para a volta desenhar na hora, sem consultar de novo. sessionStorage: some ao fechar a aba; a chave leva o usuário do
// token e a empresa ativa, então outra conta ou outra empresa nunca vê o resultado guardado de quem veio antes.
(function (global) {
  'use strict';
  const PREFIXO = 'lp_tela:';
  const LIMITE = 1500000; // caracteres por tela; o navegador dá uns 5 milhões por site e o resto do sistema também usa
  const VELHO_MS = 15 * 60 * 1000; // passou disso: mostra o guardado e confere de novo em segundo plano
  const VALIDADE_MS = 12 * 60 * 60 * 1000;

  const sessao = () => { try { return global.sessionStorage || null; } catch { return null; } };
  function dono() {
    let usuario = '', empresa = '';
    try {
      const ls = global.localStorage;
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i) || '';
        if (!/^sb-.+-auth-token$/.test(k)) continue;
        const v = JSON.parse(ls.getItem(k) || 'null');
        const s = v && (v.access_token ? v : v.currentSession);
        usuario = (s && s.user && s.user.id) || '';
        break;
      }
      empresa = ls.getItem('licitaplena_empresa_operacional_id') || '';
    } catch { /* sem armazenamento: sem dono, nada é guardado */ }
    return usuario ? `${usuario}:${empresa}` : '';
  }
  const chave = (nome) => { const d = dono(); return d ? `${PREFIXO}${d}:${nome}` : ''; };

  function guardar(nome, dado, agora = Date.now()) {
    const s = sessao(), k = chave(nome);
    if (!s || !k) return false;
    let texto;
    try { texto = JSON.stringify({ em: agora, dado }); } catch { return false; }
    if (texto.length > LIMITE) { try { s.removeItem(k); } catch { /* segue */ } return false; }
    try { s.setItem(k, texto); return true; } catch {
      // Cheio: abre espaço apagando as outras telas guardadas e tenta uma vez.
      try {
        for (let i = s.length - 1; i >= 0; i--) { const x = s.key(i); if (x && x.startsWith(PREFIXO) && x !== k) s.removeItem(x); }
        s.setItem(k, texto); return true;
      } catch { return false; }
    }
  }
  // { dado, em, velho } ou null. "velho": a tela mostra o guardado e confere de novo sem apagar o que está na tela.
  function ler(nome, agora = Date.now()) {
    const s = sessao(), k = chave(nome);
    if (!s || !k) return null;
    try {
      const g = JSON.parse(s.getItem(k) || 'null');
      if (!g || typeof g.em !== 'number' || agora - g.em > VALIDADE_MS || g.em > agora + 60000) return null;
      return { dado: g.dado, em: g.em, velho: agora - g.em > VELHO_MS };
    } catch { return null; }
  }
  // Sair da conta / tela de login: some tudo o que o sistema guardou nesta aba (lp_trava_aprovado, lp_selo_plano,
  // lp_topo_*, lp_tela:*), para a próxima pessoa no mesmo navegador não ver nome, plano ou resultado de quem saiu.
  function limparTudo() {
    memoria.clear();
    const l = local();
    // lp_trava_aprovado: a marca da trava (trava-sessao.js) também fica no localStorage, para a volta no outro dia abrir na hora.
    if (l) try { for (let i = l.length - 1; i >= 0; i--) { const k = l.key(i); if (k && (k.startsWith(PREFIXO_DADOS) || k === 'lp_trava_aprovado')) l.removeItem(k); } } catch { /* segue */ }
    const s = sessao();
    if (!s) return;
    try { for (let i = s.length - 1; i >= 0; i--) { const k = s.key(i); if (k && k.startsWith('lp_')) s.removeItem(k); } } catch { /* segue */ }
  }

  // Dados das ferramentas (03/12, dono: "da segunda vez abre na hora, com o último dado; atualiza em silêncio, sem tela de
  // carregando"). Mostra o salvo e confere ao fundo (stale-while-revalidate). Fica em memória e no localStorage, para
  // sobreviver a F5, a outra aba e a fechar o navegador; a chave leva usuário + empresa ativa + parâmetros (dono()), então
  // trocar de empresa nunca mostra dado de outra. Sair da conta apaga tudo (limparTudo, também chamado pelo login.html).
  const PREFIXO_DADOS = 'lp_dados:';
  const LIMITE_DADOS = 600000; // maior que isso fica só na memória da tela: o localStorage é dividido com o resto do site
  const MAX_DADOS_MS = 3 * 24 * 60 * 60 * 1000; // mais velho que isso nem aparece: busca do zero
  const memoria = new Map();
  const local = () => { try { return global.localStorage || null; } catch { return null; } };
  const chaveDados = (nome) => { const d = dono(); return d ? `${PREFIXO_DADOS}${d}:${nome}` : ''; };

  function lerChaveDados(k, agora) {
    if (!k) return null;
    let g = memoria.get(k);
    if (!g) { try { g = JSON.parse((local() && local().getItem(k)) || 'null'); } catch { g = null; } }
    if (!g || typeof g.em !== 'number' || agora - g.em > MAX_DADOS_MS || g.em > agora + 60000) return null;
    memoria.set(k, g);
    return g;
  }
  function guardarChaveDados(k, dado, agora) {
    if (!k || dado === undefined) return false;
    const g = { em: agora, dado };
    memoria.set(k, g);
    const l = local();
    let texto;
    try { texto = JSON.stringify(g); } catch { return false; }
    if (!l) return false;
    if (texto.length > LIMITE_DADOS) { try { l.removeItem(k); } catch { /* segue */ } return false; }
    try { l.setItem(k, texto); return true; } catch {
      // Cheio: apaga os outros dados guardados (nunca filtros e marcas do usuário) e tenta uma vez.
      try {
        for (let i = l.length - 1; i >= 0; i--) { const x = l.key(i); if (x && x.startsWith(PREFIXO_DADOS) && x !== k) l.removeItem(x); }
        l.setItem(k, texto); return true;
      } catch { return false; }
    }
  }
  // { dado, em } do usuário e da empresa ativa de agora, ou null.
  function lerDados(nome, agora = Date.now()) { const g = lerChaveDados(chaveDados(nome), agora); return g ? { dado: g.dado, em: g.em } : null; }
  function guardarDados(nome, dado, agora = Date.now()) { return guardarChaveDados(chaveDados(nome), dado, agora); }

  // mostrar(dado, { salvo, em }) desenha na hora com o salvo; buscar() traz o novo ao fundo e mostrar só roda de novo se
  // ele mudou. Dentro de validadeMs o salvo basta (não consulta); forcar (botão Atualizar) consulta sempre.
  // Falha com algo salvo: fica o salvo na tela. Sem nada salvo, a falha sobe para a tela tratar como antes.
  async function mostrarEAtualizar(nome, buscar, mostrar, { validadeMs = 5 * 60 * 1000, forcar = false, agora = Date.now } = {}) {
    const k = chaveDados(nome);
    const salvo = lerChaveDados(k, agora());
    if (salvo) mostrar(salvo.dado, { salvo: true, em: salvo.em });
    if (salvo && !forcar && agora() - salvo.em < validadeMs) return salvo.dado;
    let novo;
    try { novo = await buscar(); } catch (e) { if (salvo) return salvo.dado; throw e; }
    if (novo === undefined) return salvo ? salvo.dado : undefined;
    guardarChaveDados(k, novo, agora());
    // Empresa (ou conta) trocada durante a consulta: guarda na chave de quem pediu, mas não desenha na tela da outra.
    if (chaveDados(nome) !== k) return novo;
    if (!salvo || JSON.stringify(novo) !== JSON.stringify(salvo.dado)) mostrar(novo, { salvo: false, em: agora() });
    return novo;
  }
  function esquecer(nome) { const s = sessao(), k = chave(nome); if (s && k) try { s.removeItem(k); } catch { /* segue */ } }

  // Rolagem por tela (e por seção do painel, que fica no #). Volta para onde estava quando a tela já tem altura.
  const chaveRolagem = (onde) => 'rolagem:' + String(onde || '').replace(/\.html(?=#|$)/, '');
  const aqui = () => location.pathname + (location.hash || '');
  function guardarRolagem(onde = aqui()) {
    if (global.scrollY > 0) guardar(chaveRolagem(onde), Math.round(global.scrollY)); else esquecer(chaveRolagem(onde));
  }
  let tentativa = 0;
  function restaurarRolagem(onde = aqui()) {
    const g = ler(chaveRolagem(onde));
    const alvo = g && Number(g.dado);
    const minha = ++tentativa;
    if (!alvo) return;
    const inicio = Date.now();
    const passo = () => {
      if (minha !== tentativa) return; // outra tela/seção pediu depois, ou a pessoa rolou
      const cabe = document.documentElement.scrollHeight - global.innerHeight >= alvo;
      if (cabe || Date.now() - inicio > 4000) { global.scrollTo(0, alvo); return; }
      requestAnimationFrame(passo);
    };
    passo();
  }

  const api = { guardar, ler, esquecer, limparTudo, guardarRolagem, restaurarRolagem, VELHO_MS, LIMITE, lerDados, guardarDados, mostrarEAtualizar };
  global.EstadoTela = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined' || typeof global.addEventListener !== 'function') return;
  // A pessoa mexeu: a volta automática para a rolagem guardada não briga com ela. Sem ouvinte de toque: no Safari do
  // iPhone ele fazia o "voltar" que fecha o resumo devolver a página ao topo (e2e-voltar-iphone, 24/11).
  ['wheel', 'keydown'].forEach((t) => global.addEventListener(t, () => { tentativa++; }, { passive: true }));
  global.addEventListener('pagehide', () => guardarRolagem());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => restaurarRolagem());
  else restaurarRolagem();
})(typeof window !== 'undefined' ? window : globalThis);
