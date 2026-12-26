/* Coluna lateral de filtros (26/12, dono: "filtros na lateral, igual ao ConLicitação, e é só recolher"). Componente do
   design system (CSS em interno-premium.css): qualquer .layout-filtros com uma .filtros-coluna e um botão .filtros-abrir.
   - Tela larga: "‹" recolhe a coluna e "Filtros" a reabre; a escolha fica no navegador (lp_filtros_recolhido:<nome>).
   - Tela útil abaixo de 900 px: a coluna é uma gaveta (janela modal); "Filtros" abre, "‹", Esc, o fundo escuro ou o
     botão de pesquisar do rodapé fecham; o Tab fica preso dentro dela e o foco volta para onde estava. Trocar de tela
     (o # muda ou a seção some) fecha a gaveta, senão a trava de rolagem ficava na tela seguinte.
   - "Limpar" devolve cada campo da coluna ao valor inicial da página e avisa a tela (input/change), como se o cliente
     tivesse apagado à mão; a busca só roda quando ele clicar em pesquisar.
   - O número no botão "Filtros" conta os campos preenchidos, para a coluna recolhida não esconder o que está valendo.
   Campos dentro de [data-filtro-avulso] (filtros salvos, IA, achar pelo número) são ferramentas à parte: não contam
   e o Limpar não mexe neles. Só interface: não lê nem grava dado do cliente. */
(function () {
  "use strict";

  // Campos que o cliente preenche (sem as caixas internas do seletor de estados: o <select> dele é a fonte).
  function campos(raiz) {
    return Array.prototype.filter.call(raiz.querySelectorAll("input, select, textarea"), function (el) {
      return el.type !== "hidden" && el.type !== "submit" && el.type !== "button" && !el.closest(".seletor-ufs") && !el.closest("[data-filtro-avulso]");
    });
  }
  // Select sem opção marcada no HTML começa na 1ª (simples) ou em nenhuma (múltiplo), como o navegador faz.
  // Lista calculada uma vez por select: o de municípios tem milhares de opções (por opção virava O(n²) e travava).
  function iniciais(el) {
    var algumInicial = Array.prototype.some.call(el.options, function (o) { return o.defaultSelected; });
    return Array.prototype.map.call(el.options, function (o, i) { return algumInicial ? o.defaultSelected : (!el.multiple && i === 0); });
  }
  // Select simples: só compara índices (sem montar vetor do tamanho da lista de ~5.500 municípios a cada clique).
  function indiceInicial(el) {
    for (var i = 0; i < el.options.length; i++) if (el.options[i].defaultSelected) return i;
    return el.options.length ? 0 : -1;
  }
  function preenchido(el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked !== el.defaultChecked;
    if (el.tagName === "SELECT" && !el.multiple) return el.selectedIndex !== indiceInicial(el);
    if (el.tagName === "SELECT") {
      var ini = iniciais(el);
      return Array.prototype.some.call(el.options, function (o, i) { return o.selected !== ini[i]; });
    }
    return el.value !== el.defaultValue;
  }
  function limpar(el) {
    // Só avisa quem mudou: o change no estado intocado remontava as ~5.500 opções de município à toa.
    if (!preenchido(el)) return;
    if (el.type === "checkbox" || el.type === "radio") el.checked = el.defaultChecked;
    else if (el.tagName === "SELECT" && !el.multiple) el.selectedIndex = indiceInicial(el);
    else if (el.tagName === "SELECT") {
      var ini = iniciais(el);
      Array.prototype.forEach.call(el.options, function (o, i) { o.selected = ini[i]; });
    } else el.value = el.defaultValue;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function focaveis(raiz) {
    return Array.prototype.filter.call(raiz.querySelectorAll("button, [href], input, select, textarea, summary, [tabindex]:not([tabindex='-1'])"), function (el) {
      return !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    });
  }

  function iniciar(layout, ESTREITO) {
    var coluna = layout.querySelector(".filtros-coluna");
    var abrir = layout.querySelector(".filtros-abrir");
    var recolherBtn = layout.querySelector(".filtros-recolher");
    var limparBtn = layout.querySelector(".filtros-limpar");
    var titulo = layout.querySelector(".filtros-coluna-titulo");
    var contagem = layout.querySelector(".filtros-contagem");
    var corpo = layout.querySelector(".filtros-coluna-corpo") || coluna;
    if (!coluna || !abrir) return;
    var chave = "lp_filtros_recolhido:" + (layout.dataset.filtros || "");
    var fundo = document.createElement("div");
    fundo.className = "filtros-fundo";
    fundo.hidden = true;
    layout.appendChild(fundo);
    var gaveta = false, voltarPara = null;

    function marcar() {
      var n = 0;
      campos(corpo).forEach(function (el) {
        var ativo = preenchido(el);
        if (ativo) n += 1;
        if (el.type !== "checkbox" && el.type !== "radio") el.classList.toggle("filtro-ativo", ativo);
        if (el.tagName === "SELECT") {
          var seletor = el.nextElementSibling;
          if (seletor && seletor.classList.contains("seletor-ufs")) seletor.classList.toggle("filtro-ativo", ativo);
        }
      });
      if (contagem) { contagem.textContent = String(n); contagem.hidden = n === 0; }
      abrir.setAttribute("aria-label", n ? "Filtros (" + n + " preenchido" + (n > 1 ? "s" : "") + ")" : "Filtros");
    }
    function sincronizar() {
      var visivel = ESTREITO.matches ? gaveta : !layout.classList.contains("recolhido");
      abrir.setAttribute("aria-expanded", String(visivel));
      if (ESTREITO.matches) { coluna.setAttribute("role", "dialog"); coluna.setAttribute("aria-modal", "true"); }
      else { coluna.removeAttribute("role"); coluna.removeAttribute("aria-modal"); }
    }
    function recolher(sim) {
      layout.classList.toggle("recolhido", sim);
      try { localStorage.setItem(chave, sim ? "1" : "0"); } catch (e) { /* sem armazenamento: vale só nesta visita */ }
      sincronizar();
      (sim ? abrir : titulo || coluna).focus();
    }
    // Teclado com a gaveta aberta, ouvido no documento (o foco pode estar fora dela) e na captura: assim o seletor de
    // estados aberto ainda está aberto quando olhamos, e o Esc fecha só o menu dele.
    function teclado(ev) {
      if (!gaveta) return;
      if (ev.key === "Escape") {
        if (!coluna.querySelector(".seletor-ufs.aberto")) { ev.preventDefault(); abrirGaveta(false); }
        return;
      }
      if (ev.key !== "Tab") return;
      var lista = focaveis(coluna);
      if (!lista.length) return;
      var primeiro = lista[0], ultimo = lista[lista.length - 1], atual = document.activeElement;
      if (!coluna.contains(atual)) { ev.preventDefault(); primeiro.focus(); }
      else if (ev.shiftKey && (atual === primeiro || atual === titulo)) { ev.preventDefault(); ultimo.focus(); }
      else if (!ev.shiftKey && atual === ultimo) { ev.preventDefault(); primeiro.focus(); }
    }
    function abrirGaveta(sim, semFoco) {
      if (gaveta === sim) return;
      gaveta = sim;
      coluna.classList.toggle("gaveta-aberta", sim);
      fundo.hidden = !sim;
      document.documentElement.classList.toggle("filtros-gaveta-aberta", sim);
      if (sim) document.addEventListener("keydown", teclado, true);
      else document.removeEventListener("keydown", teclado, true);
      sincronizar();
      if (semFoco) return;
      // Ao abrir, a visibilidade troca sem transição (CSS), então o foco já entra na gaveta aqui.
      if (sim) { voltarPara = document.activeElement; (titulo || coluna).focus(); }
      else if (voltarPara && voltarPara.focus && voltarPara.isConnected) voltarPara.focus();
    }

    if (titulo && !titulo.hasAttribute("tabindex")) titulo.setAttribute("tabindex", "-1");
    try { if (localStorage.getItem(chave) === "1") layout.classList.add("recolhido"); } catch (e) { /* segue aberta */ }
    abrir.addEventListener("click", function () { if (ESTREITO.matches) abrirGaveta(true); else recolher(false); });
    if (recolherBtn) recolherBtn.addEventListener("click", function () { if (ESTREITO.matches) abrirGaveta(false); else recolher(true); });
    fundo.addEventListener("click", function () { abrirGaveta(false); });
    // Pesquisar no rodapé (ou "Achar" dentro da coluna) fecha a gaveta depois que a tela tratar o clique.
    coluna.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest(".filtros-coluna-rodape button, .filtros-coluna-corpo form button[type=submit]");
      if (b && gaveta) setTimeout(function () { abrirGaveta(false); }, 0);
    });
    // Limpar dispara input/change em cada campo; recontar a cada um relia os ~5.500 municípios (585 ms em CPU lenta).
    var limpando = false;
    var marcarSeLivre = function () { if (!limpando) marcar(); };
    if (limparBtn) limparBtn.addEventListener("click", function () {
      limpando = true;
      try { campos(corpo).forEach(limpar); } finally { limpando = false; }
      marcar();
    });
    corpo.addEventListener("input", marcarSeLivre);
    corpo.addEventListener("change", marcarSeLivre);
    var mudou = function () { if (!ESTREITO.matches && gaveta) abrirGaveta(false, true); sincronizar(); };
    if (ESTREITO.addEventListener) ESTREITO.addEventListener("change", mudou);
    // Troca de tela com a gaveta aberta: fecha sem mexer no foco (a tela nova cuida dele).
    window.addEventListener("hashchange", function () { abrirGaveta(false, true); });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(function () { if (gaveta && !layout.getClientRects().length) abrirGaveta(false, true); }).observe(layout);
    }
    sincronizar();
    marcar();
    // Campos que a tela preenche depois (filtro salvo, perfil): recontar quando ela terminar de montar.
    window.addEventListener("load", marcar);
    layout.filtrosColuna = { marcar: marcar, abrirGaveta: abrirGaveta };
  }

  window.FiltrosColuna = { preenchido: preenchido, limpar: limpar };
  if (typeof document === "undefined" || !document.querySelectorAll) return; // testes (node): só as funções acima
  var ESTREITO = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };
  function todos() { Array.prototype.forEach.call(document.querySelectorAll(".layout-filtros"), function (l) { iniciar(l, ESTREITO); }); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", todos);
  else todos();
})();
