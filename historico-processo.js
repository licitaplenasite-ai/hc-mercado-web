// Voltar do navegador no Hoje (sistema.html), 28/12, dono: "clico em voltar e ele volta de forma aleatória, para outras
// ferramentas". Abrir um processo não criava entrada no histórico: o voltar do Chrome saía do Hoje para a tela anterior
// da casca. Agora abrir um processo empilha uma entrada (mesma URL, marcador lpProcesso no state, como faz
// voltar-fecha-modal.js); o voltar a consome e mostra o Hoje; o avançar reabre o mesmo processo.
(function (raiz) {
  'use strict';
  // reabrir(empresaId, processoId) e voltar() vêm do controlador (abrirProcesso / voltarHoje).
  function criarHistoricoProcesso(win, { reabrir, voltar }) {
    // Mesma conta de voltar-fecha-modal.js: troca de tela da casca depois de abrir o processo deixa a entrada no lugar
    // (o history.back() do botão voltaria a tela da casca, não o Hoje).
    const trocas = () => { try { return (win.parent && win.parent !== win && win.parent.__casca && win.parent.__casca.trocas) || 0; } catch { return 0; } };
    let trocasAoAbrir = 0;
    const marcado = () => (win.history.state && win.history.state.lpProcesso) || null;

    function abriu({ empresaId, processoId }) {
      const m = marcado();
      if (m && m.empresaId === empresaId && m.processoId === processoId) return; // reaberto pelo avançar/voltar
      const state = { ...(win.history.state || {}), lpProcesso: { empresaId, processoId } };
      // Já num processo (troca pelo seletor): a entrada passa a ser do processo novo, sem empilhar outra.
      if (m) { win.history.replaceState(state, '', win.location.href); return; }
      delete state.voltarFecha;
      win.history.pushState(state, '', win.location.href);
      trocasAoAbrir = trocas();
    }

    // Botão "Voltar para Hoje": consome a entrada do processo (o popstate mostra o Hoje), sem deixar avançar órfão.
    function voltarPeloBotao() {
      if (marcado() && trocasAoAbrir === trocas()) { win.history.back(); return; }
      if (marcado()) { const s = { ...win.history.state }; delete s.lpProcesso; win.history.replaceState(s, '', win.location.href); }
      voltar();
    }

    function aoVoltar() {
      const s = win.history.state;
      if (s && s.voltarFecha) return; // entrada de modal (voltar-fecha-modal.js): não é troca de processo
      const m = s && s.lpProcesso;
      if (m) reabrir(m.empresaId, m.processoId); else voltar();
    }
    win.addEventListener('popstate', aoVoltar);
    return { abriu, voltarPeloBotao, aoVoltar };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { criarHistoricoProcesso };
  else raiz.criarHistoricoProcesso = criarHistoricoProcesso;
})(typeof window !== 'undefined' ? window : globalThis);
