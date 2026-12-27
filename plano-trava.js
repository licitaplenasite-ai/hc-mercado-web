// Trava de tela pelo plano da conta (meu_plano, supabase/planos_e_recursos.sql). A garantia é do servidor (rotas /api,
// triggers e RLS); aqui só fica o aviso fixo no lugar da tela, sem pop-up. Três casos:
//   - teste encerrado (plano.bloqueado): trava o <main> inteiro; só o boletim por e-mail continua;
//   - parte fora do plano (ex.: Essencial sem Mercado): trava cada elemento com data-recurso="<codigo do recurso>";
//   - botão que só levaria a uma recusa (ex.: Chat com IA): data-recurso-esconder="<codigo>" some da tela.
// Elementos montados depois (dossiê do processo, botão do chat) entram pelo MutationObserver.
// Nada é apagado: os dados voltam quando a conta assina. Sem SQL aplicado (meu_plano ausente) não trava nada.
(function () {
  "use strict";
  const PLANOS = "assinar.html"; // tela de planos de quem já tem conta: escolhe, pede e paga por Pix

  function tokenDaSessao() {
    try {
      for (const chave of Object.keys(localStorage)) {
        if (!/^sb-.+-auth-token$/.test(chave)) continue;
        const v = JSON.parse(localStorage.getItem(chave) || "null");
        const t = v && (v.access_token || (v.currentSession && v.currentSession.access_token));
        if (t) return t;
      }
    } catch (_) { /* sem armazenamento: não trava (o servidor continua barrando) */ }
    return null;
  }

  async function lerPlano() {
    if (typeof SUPABASE_URL === "undefined" || typeof SUPABASE_ANON_KEY === "undefined") return null;
    const token = tokenDaSessao();
    if (!token) return null;
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/meu_plano`, { method: "POST", body: "{}",
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + token, "Content-Type": "application/json" } });
      return r.ok ? await r.json() : null;
    } catch (_) { return null; }
  }

  function estilo() {
    if (document.getElementById("trava-plano-estilo")) return;
    const s = document.createElement("style");
    s.id = "trava-plano-estilo";
    s.textContent = "[data-travado] > :not(.trava-plano) { display: none !important; }"
      + ".trava-plano { max-width: 560px; margin: 32px auto; padding: 24px; box-sizing: border-box; border-radius: 12px;"
      + " border: 1px solid var(--border-default, #d0d5dd); background: var(--surface-default, #fff); color: var(--text-primary, #1d2939); }"
      + ".trava-plano h2 { margin: 0 0 8px; font-size: 20px; line-height: 28px; }"
      + ".trava-plano p { margin: 0 0 16px; line-height: 1.5; overflow-wrap: anywhere; }"
      + ".trava-plano a { display: inline-block; padding: 10px 20px; border-radius: 8px; text-decoration: none; font-weight: 600;"
      + " background: var(--action-strong, #1849a9); color: #fff; }"
      + "@media (max-width: 480px) { .trava-plano { margin: 16px 0; padding: 16px; } .trava-plano a { display: block; text-align: center; } }";
    document.head.append(s);
  }

  function travar(el, titulo, texto, botao) {
    // A tela pode trocar o conteúdo depois (replaceChildren): sem o aviso, ele volta.
    if (!el || [...el.children].some((f) => f.classList.contains("trava-plano"))) return;
    estilo();
    const caixa = document.createElement("div");
    caixa.className = "trava-plano";
    caixa.setAttribute("role", "status");
    const h = document.createElement("h2"); h.textContent = titulo;
    const p = document.createElement("p"); p.textContent = texto;
    const a = document.createElement("a"); a.href = PLANOS; a.textContent = botao;
    caixa.append(h, p, a);
    el.prepend(caixa);
    el.setAttribute("data-travado", "");
  }

  function aplicar(plano) {
    if (!plano || typeof plano !== "object") return;
    // Selo do topo do painel: o plano que vale hoje (assinatura), não o campo antigo clientes.plano.
    const selo = document.getElementById("header-badge-plano");
    const nomeSelo = plano.bloqueado === true ? (plano.situacao === "teste" || plano.situacao === "sem_assinatura" ? "Teste encerrado" : "Assinatura vencida")
      : plano.nome ? plano.nome + (plano.em_teste === true ? " (teste)" : "") : "";
    if (nomeSelo) { window.__nomePlanoConta = nomeSelo; if (selo && selo.textContent !== nomeSelo) selo.textContent = nomeSelo; }
    const recursos = plano.recursos || {};
    document.querySelectorAll("[data-recurso-esconder]").forEach((el) => {
      const r = recursos[el.getAttribute("data-recurso-esconder")];
      if (plano.bloqueado === true || (r && r.permitido === false)) el.style.setProperty("display", "none", "important");
    });
    if (plano.bloqueado === true) {
      // Assinatura vencida e não renovada fica igual ao teste vencido (só o boletim), com "Renovar" no lugar de "Assinar".
      if (plano.situacao === "teste" || plano.situacao === "sem_assinatura") travar(document.querySelector("main"), "Seu teste grátis terminou",
        "Você continua recebendo o boletim por e-mail. Para voltar a usar as outras telas, assine um plano. O que você salvou continua guardado.", "Assinar");
      else travar(document.querySelector("main"), "Sua assinatura venceu",
        "Você continua recebendo o boletim por e-mail. Para voltar a usar as outras telas, renove a assinatura. O que você salvou continua guardado.", "Renovar");
      return;
    }
    // Carência da cobrança (vencida há poucos dias): tudo continua, com um aviso fixo no topo, sem pop-up.
    if (plano.em_carencia === true && plano.vence_em && plano.carencia_ate && !document.getElementById("aviso-carencia")) {
      const main = document.querySelector("main");
      if (main) {
        const dm = (iso) => String(iso).slice(8, 10) + "/" + String(iso).slice(5, 7);
        const aviso = document.createElement("div");
        aviso.id = "aviso-carencia";
        aviso.setAttribute("role", "status");
        aviso.style.cssText = "margin:0 0 16px;padding:12px 16px;border-radius:8px;border:1px solid #0891b2;background:#e3f9fd;color:#071b70;line-height:1.5";
        aviso.append(`Sua assinatura venceu em ${dm(plano.vence_em)}. Renove até ${dm(plano.carencia_ate)} para não perder o acesso. `);
        const a = document.createElement("a"); a.href = PLANOS; a.textContent = "Renovar"; a.style.cssText = "font-weight:600;color:inherit";
        aviso.append(a);
        main.prepend(aviso);
      }
    }
    document.querySelectorAll("[data-recurso]").forEach((el) => {
      const r = recursos[el.getAttribute("data-recurso")];
      if (r && r.permitido === false) {
        travar(el, "Esta parte não está no seu plano",
          `${r.nome || "Esta ferramenta"} não faz parte do plano ${plano.nome || "atual"}. Para usar, mude de plano. O resto continua funcionando normalmente.`, "Ver planos");
      }
    });
  }

  // Selo do plano sem "piscar" vazio na troca de tela (24/11): repete o da última tela desta aba enquanto meu_plano
  // responde. Só o texto do selo; as travas continuam esperando a resposta do servidor. Preso ao token da sessão.
  const CHAVE_SELO = "lp_selo_plano";
  function seloGuardado(token) {
    try {
      const g = JSON.parse(sessionStorage.getItem(CHAVE_SELO) || "null");
      return g && token && g.t === token.slice(-24) ? g.nome : "";
    } catch (_) { return ""; }
  }

  // Token guardado já vencido (volta no outro dia): meu_plano recusaria. Lê expires_at da sessão guardada.
  function tokenVencido() {
    try {
      for (const chave of Object.keys(localStorage)) {
        if (!/^sb-.+-auth-token$/.test(chave)) continue;
        const v = JSON.parse(localStorage.getItem(chave) || "null");
        const s = v && (v.access_token ? v : v.currentSession);
        return Boolean(s && typeof s.expires_at === "number" && s.expires_at * 1000 <= Date.now());
      }
    } catch (_) { /* sem armazenamento: trata como válido */ }
    return false;
  }
  // Espera a trava (trava-sessao.js) renovar o token e conferir o cadastro; sem ela, 3 s. Nunca mais que 10 s.
  function sessaoRenovada() {
    const conferida = window.__lpSessaoConferida || new Promise((ok) => setTimeout(ok, 3000));
    return Promise.race([conferida, new Promise((ok) => setTimeout(ok, 10000))]);
  }

  async function iniciar() {
    const token = tokenDaSessao();
    const selo = document.getElementById("header-badge-plano");
    const nomeGuardado = seloGuardado(token);
    if (selo && nomeGuardado && !selo.textContent) selo.textContent = nomeGuardado;
    // Volta com token vencido (26/12): quem está com o teste encerrado via a tela inteira até o plano responder.
    // O conteúdo fica escondido até lá (o topo e o menu continuam), e a leitura sai com o token já renovado.
    const vencido = tokenVencido(), main = document.querySelector("main");
    if (vencido && main) main.style.visibility = "hidden";
    let plano = vencido ? null : await lerPlano();
    if (!plano) { await sessaoRenovada(); plano = await lerPlano(); }
    aplicar(plano); // antes de mostrar: teste encerrado já aparece travado
    if (vencido && main) main.style.visibility = "";
    if (!plano) return;
    try { if (token && window.__nomePlanoConta) sessionStorage.setItem(CHAVE_SELO, JSON.stringify({ t: token.slice(-24), nome: window.__nomePlanoConta })); } catch (_) { /* segue */ }
    let agendado = false;
    new MutationObserver(() => {
      if (agendado) return;
      agendado = true;
      requestAnimationFrame(() => { agendado = false; aplicar(plano); });
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
