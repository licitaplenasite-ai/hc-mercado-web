/* Coluna lateral de filtros (26/12, dono: "filtros na lateral, igual ao ConLicitação, e é só recolher"). Componente do
   design system (CSS em interno-premium.css): qualquer .layout-filtros com uma .filtros-coluna e um botão .filtros-abrir.
   - Tela larga: "‹" recolhe a coluna e "Filtros" a reabre; a escolha fica no navegador (lp_filtros_recolhido:<nome>).
   - Tela útil abaixo de 900 px: a coluna é uma gaveta; "Filtros" abre, "‹", Esc, o fundo escuro ou o botão de
     pesquisar do rodapé fecham, e o foco volta para onde estava.
   - "Limpar" devolve cada campo da coluna ao valor inicial da página e avisa a tela (input/change), como se o cliente
     tivesse apagado à mão; a busca só roda quando ele clicar em pesquisar.
   - O número no botão "Filtros" conta os campos preenchidos, para a coluna recolhida não esconder o que está valendo.
   Só interface: não lê nem grava dado do cliente. */
(function () {
  "use strict";
  var ESTREITO = window.matchMedia ? window.matchMedia("(max-width: 899px)") : { matches: false };

  // Campos que o cliente preenche (sem as caixas internas do seletor de estados: o <select> dele é a fonte).
  function campos(raiz) {
    return Array.prototype.filter.call(raiz.querySelectorAll("input, select, textarea"), function (el) {
      return el.type !== "hidden" && el.type !== "submit" && el.type !== "button" && !el.closest(".seletor-ufs");
    });
  }
  function preenchido(el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked !== el.defaultChecked;
    if (el.tagName === "SELECT") {
      return Array.prototype.some.call(el.options, function (o, i) {
        var inicial = o.defaultSelected || (!el.multiple && i === 0 && !Array.prototype.some.call(el.options, function (x) { return x.defaultSelected; }));
        return o.selected !== inicial;
      });
    }
    return el.value !== el.defaultValue;
  }
  function limpar(el) {
    if (el.type === "checkbox" || el.type === "radio") el.checked = el.defaultChecked;
    else if (el.tagName === "SELECT") {
      var algumInicial = Array.prototype.some.call(el.options, function (o) { return o.defaultSelected; });
      Array.prototype.forEach.call(el.options, function (o, i) { o.selected = algumInicial ? o.defaultSelected : (!el.multiple && i === 0); });
    } else el.value = el.defaultValue;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function iniciar(layout) {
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
        if (ativo && el.closest("[data-filtro-avulso]")) ativo = false; // ferramenta à parte (ex.: achar pelo número)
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
    function abrirGaveta(sim, semFoco) {
      gaveta = sim;
      coluna.classList.toggle("gaveta-aberta", sim);
      fundo.hidden = !sim;
      document.documentElement.classList.toggle("filtros-gaveta-aberta", sim);
      sincronizar();
      if (semFoco) return;
      if (sim) { voltarPara = document.activeElement; (titulo || coluna).focus(); }
      else if (voltarPara && voltarPara.focus) voltarPara.focus();
    }

    if (titulo && !titulo.hasAttribute("tabindex")) titulo.setAttribute("tabindex", "-1");
    try { if (localStorage.getItem(chave) === "1") layout.classList.add("recolhido"); } catch (e) { /* segue aberta */ }
    abrir.addEventListener("click", function () { if (ESTREITO.matches) abrirGaveta(true); else recolher(false); });
    if (recolherBtn) recolherBtn.addEventListener("click", function () { if (ESTREITO.matches) abrirGaveta(false); else recolher(true); });
    fundo.addEventListener("click", function () { abrirGaveta(false); });
    coluna.addEventListener("keydown", function (ev) {
      // Esc fecha a gaveta; o seletor de estados aberto trata o próprio Esc antes (ele fecha só o menu dele).
      if (ev.key === "Escape" && gaveta && !coluna.querySelector(".seletor-ufs.aberto")) abrirGaveta(false);
    });
    // Pesquisar no rodapé (ou "Achar"/"Ver órgãos" dentro da coluna) fecha a gaveta depois que a tela tratar o clique.
    coluna.addEventListener("click", function (ev) {
      var b = ev.target.closest && ev.target.closest(".filtros-coluna-rodape button, .filtros-coluna-corpo form button[type=submit]");
      if (b && gaveta) setTimeout(function () { abrirGaveta(false); }, 0);
    });
    if (limparBtn) limparBtn.addEventListener("click", function () { campos(corpo).forEach(limpar); marcar(); });
    corpo.addEventListener("input", marcar);
    corpo.addEventListener("change", marcar);
    var mudou = function () { if (!ESTREITO.matches && gaveta) abrirGaveta(false, true); sincronizar(); };
    if (ESTREITO.addEventListener) ESTREITO.addEventListener("change", mudou);
    sincronizar();
    marcar();
    // Campos que a tela preenche depois (filtro salvo, perfil): recontar quando ela terminar de montar.
    window.addEventListener("load", marcar);
    layout.filtrosColuna = { marcar: marcar, abrirGaveta: abrirGaveta };
  }

  function todos() { Array.prototype.forEach.call(document.querySelectorAll(".layout-filtros"), iniciar); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", todos);
  else todos();
})();
