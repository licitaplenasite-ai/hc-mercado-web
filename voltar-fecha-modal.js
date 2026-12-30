// "Voltar" do celular (gesto do iPhone, botão do Android) fecha o modal/gaveta aberto em vez de sair da tela (24/11, dono:
// no Resumo do edital o voltar caía no login). Cada janela aberta ganha uma entrada no histórico com a mesma URL; o voltar
// a consome e fecha a janela pelo próprio botão dela; fechar pelo ✕/Esc/fundo tira a entrada para não sobrar voltar extra.
(function (raiz) {
  "use strict";
  // itens: [{ el, aberto: () => bool, fechar: () => void }]. Mudança de classe/hidden/open no el = abriu ou fechou.
  function criarPilhaVoltar(win, itens) {
    const pilha = [];
    // Casca única (app.html): trocas de tela da casca entram no mesmo histórico. Se houve troca depois de a janela abrir,
    // o history.back() do ✕ voltaria a tela da casca, então fica a entrada (no máximo um "voltar" sem efeito).
    const trocas = () => { try { return (win.parent && win.parent !== win && win.parent.__casca && win.parent.__casca.trocas) || 0; } catch { return 0; } };
    const trocasAoAbrir = new Map();
    // Quem abriu a janela (o botão "Resumo" do edital): o foco volta para ele ao fechar, sem rolar a tela.
    const focoAoAbrir = new Map();
    function mudou(item) {
      const i = pilha.indexOf(item);
      if (item.aberto() && i < 0) {
        pilha.push(item);
        trocasAoAbrir.set(item, trocas());
        focoAoAbrir.set(item, win.document && win.document.activeElement);
        // 29/12 (dono): fechar o Resumo no meio da lista jogava a tela para o 1º edital. Ao consumir esta entrada (✕, Esc,
        // fundo ou voltar), o Chrome restaurava a rolagem guardada da entrada de baixo, errada nas listas longas. A entrada
        // só serve para o voltar fechar a janela: com "manual", o navegador não mexe na rolagem e a lista fica onde estava.
        if (win.history.scrollRestoration) win.history.scrollRestoration = "manual";
        win.history.pushState({ voltarFecha: pilha.length }, "", win.location.href);
      } else if (!item.aberto() && i >= 0) {
        pilha.splice(i, 1);
        devolverFoco(item);
        // Só desfaz a entrada se ela ainda está no topo (fechou pelo ✕); se veio do voltar, ela já saiu.
        const nivel = (win.history.state && win.history.state.voltarFecha) || 0;
        if (nivel > pilha.length && trocasAoAbrir.get(item) === trocas()) {
          win.__lpVoltaPendente = true; // a casca espera esta volta antes de empilhar a próxima tela (casca.js)
          win.history.back();
        }
      }
    }
    // Só quando o foco ficou perdido (no corpo ou dentro da janela fechada): quem já pôs o foco em outro lugar
    // (a gaveta do menu devolve ao botão "Menu", o <dialog> nativo ao gatilho) fica como está.
    function devolverFoco(item) {
      const gatilho = focoAoAbrir.get(item), doc = win.document;
      focoAoAbrir.delete(item);
      if (!doc || !gatilho || !gatilho.isConnected || typeof gatilho.focus !== "function") return;
      const ativo = doc.activeElement;
      if (ativo && ativo !== doc.body && !(item.el && item.el.contains(ativo))) return;
      gatilho.focus({ preventScroll: true });
    }
    function aoVoltar() {
      win.__lpVoltaPendente = false;
      const nivel = (win.history.state && win.history.state.voltarFecha) || 0;
      pilha.slice(nivel).reverse().forEach((item) => { pilha.splice(pilha.indexOf(item), 1); item.fechar(); devolverFoco(item); });
    }
    win.addEventListener("popstate", aoVoltar);
    if (typeof win.MutationObserver === "function") {
      for (const item of itens) {
        new win.MutationObserver(() => mudou(item)).observe(item.el, { attributes: true, attributeFilter: ["class", "hidden", "open"] });
      }
    }
    return { mudou, aoVoltar, pilha };
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { criarPilhaVoltar };
  else raiz.criarPilhaVoltar = criarPilhaVoltar;
})(typeof window !== "undefined" ? window : globalThis);
