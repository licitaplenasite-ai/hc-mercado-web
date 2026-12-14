/* global document, window */
// Caixas "Os órgãos costumam escrever assim" embaixo das palavras-chave do Boletim e do Encontrar Licitações.
// As regras e o dicionário ficam em termos-mercado.js (testado); aqui só o desenho e os eventos.
(function () {
  "use strict";
  const TM = window.TermosMercado;
  if (!TM) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function ligar(campo) {
    if (!campo) return;
    const caixa = document.createElement("div");
    caixa.id = `${campo.id}-termos`;
    caixa.className = "tm-caixa";
    caixa.hidden = true;
    campo.parentElement.append(caixa);
    campo.setAttribute("aria-controls", caixa.id);

    function desenhar() {
      const vazio = !campo.value.trim();
      // Campo vazio no Boletim: o ramo pela razão social da empresa do filtro (gráfica → serviços gráficos). Antes só os
      // filtros prontos fixos, iguais para toda empresa. Sem tema no nome, ficam os filtros prontos (nada pré-marcado).
      const doRamo = vazio && campo.id === "bol-palavras" ? TM.sugerir(window.__filtroBoletimEmpresaNome || "") : [];
      const temas = vazio ? doRamo : TM.sugerir(campo.value);
      if (vazio && !doRamo.length) {
        caixa.innerHTML = `<p class="tm-titulo">Não sabe por onde começar? Filtros prontos:</p><div class="tm-chips">${
          TM.EXEMPLOS.map((e, i) => `<button type="button" class="tm-exemplo" data-exemplo="${i}">${esc(e.rotulo)}<span class="tm-exemplo-termos">${esc(e.termos.join(", "))}</span></button>`).join("")}</div>`;
        caixa.hidden = false;
        return;
      }
      caixa.hidden = !temas.length;
      const titulo = vazio ? "Pelo ramo da sua empresa, os órgãos costumam escrever assim. Marque para incluir na busca:"
        : "Os órgãos costumam escrever assim. Marque para incluir na busca:";
      caixa.innerHTML = temas.length ? `<p class="tm-titulo">${titulo}</p>${temas.map((t) => `<fieldset class="tm-grupo"><legend>${esc(t.tema)}</legend><div class="tm-chips">${
        t.termos.map((termo) => `<label class="tm-chip"><input type="checkbox" value="${esc(termo)}"${TM.temNoCampo(campo.value, termo) ? " checked" : ""}><span>${esc(termo)}</span></label>`).join("")}</div></fieldset>`).join("")}` : "";
    }

    // Mesmo efeito do ouvinte de "input" do painel (mostrarErroCampo): campo preenchido tira o aviso de vazio.
    // Não dispara "input" de propósito: as sugestões por começo de palavra (busca-extra-ui.js) trocariam o termo marcado.
    const preenchido = () => {
      if (!campo.value.trim()) return;
      const erro = document.getElementById(campo.getAttribute("aria-describedby") || "");
      if (erro) erro.hidden = true;
      campo.removeAttribute("aria-invalid");
    };

    let espera = 0;
    campo.addEventListener("input", () => { window.clearTimeout(espera); espera = window.setTimeout(desenhar, 250); });
    campo.addEventListener("focus", desenhar);
    // O painel avisa quando preenche o campo sozinho (troca de empresa, formulário "Monte seu boletim" aberto): as
    // sugestões do ramo da empresa nova aparecem sem esperar o clique no campo (ao vivo, 14/12, a RYMO ficava sem nada).
    campo.addEventListener("lp:termos-redesenhar", desenhar);
    // Marcar/desmarcar não redesenha: a lista fica parada enquanto a pessoa escolhe (o foco não pula).
    caixa.addEventListener("change", (ev) => {
      const c = ev.target;
      if (c.type !== "checkbox") return;
      campo.value = TM.alternarTermo(campo.value, c.value, c.checked);
      for (const outra of caixa.querySelectorAll("input[type=checkbox]")) outra.checked = TM.temNoCampo(campo.value, outra.value);
      preenchido();
    });
    caixa.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-exemplo]");
      if (!b) return;
      campo.value = TM.EXEMPLOS[Number(b.dataset.exemplo)].termos.join(", ");
      preenchido();
      desenhar();
      caixa.querySelector("input[type=checkbox]")?.focus();
    });
  }

  ligar(document.getElementById("bol-palavras"));
  ligar(document.getElementById("op-palavras"));
})();
