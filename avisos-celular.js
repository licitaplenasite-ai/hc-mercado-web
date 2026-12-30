/* global document, window, navigator, localStorage, Notification, fetch, atob, SUPABASE_URL, SUPABASE_ANON_KEY -- script de navegador */
// LicitaPlena no celular (item 29 da análise do Siga Pregão): instalável sem loja (PWA) e avisos no celular (Web Push)
// de mudança no edital, prazo, mensagem do pregoeiro, certidão vencendo e oportunidade nova do boletim. Quem envia é o robô scripts/avisos_celular.js.
// Incluir com <script src="avisos-celular.js" defer></script> DEPOIS de ajuda-ui.js: o botão entra ao lado do "?".
// Aqui: manifesto e ícones no <head>, registro do sw.js, botão discreto, a gaveta (instalar, avisos, tipos) e o
// interruptor "Avisos neste celular" do menu da conta (03/12, dono: ligar com um toque, sem passo a passo).
// iPhone: só avisa com o site adicionado à Tela de Início e aberto pelo ícone (iOS 16.4+); o interruptor explica.

// Situação dos avisos neste aparelho, só com dados do navegador (testada em scripts/avisos_celular_ui.test.js):
// "pronto" (pode ligar), "iphone-instalar", "bloqueado" (permissão negada), "ios-antigo" ou "sem-suporte".
function situacaoAvisos({ ua = "", plataforma = "", toques = 0, instalado = false, temPush = false, permissao = "default" } = {}) {
  const iphone = /iPhone|iPad|iPod/.test(ua) || (plataforma === "MacIntel" && toques > 1);
  if (iphone) {
    // "OS 17_2" no iPhone; o iPad em modo computador só traz "Version/17.2".
    const v = /OS (\d+)_(\d+)/.exec(ua) || /Version\/(\d+)\.(\d+)/.exec(ua);
    if (v && Number(v[1]) * 100 + Number(v[2]) < 1604) return "ios-antigo";
    if (!instalado) return "iphone-instalar";
  }
  if (!temPush) return iphone ? "ios-antigo" : "sem-suporte";
  return permissao === "denied" ? "bloqueado" : "pronto";
}

// Aviso de teste ao ligar: no máximo LIMITE_TESTES por dia neste aparelho. Devolve o registro novo ou null (passou do limite).
const LIMITE_TESTES = 3;
function contarTeste(registro, hoje) {
  const n = registro && registro.dia === hoje ? Number(registro.n) || 0 : 0;
  return n >= LIMITE_TESTES ? null : { dia: hoje, n: n + 1 };
}

if (typeof module !== "undefined" && module.exports) module.exports = { situacaoAvisos, contarTeste, LIMITE_TESTES };

(function () {
  "use strict";
  if (typeof document === "undefined" || window.LicitaPlenaCelular || !document.head) return;

  const WHATSAPP_ATIVO = false; // 03/12: dono estacionou o WhatsApp; o código fica pronto para religar
  const TIPOS = [["edital", "Mudança no edital"], ["prazo", "Prazo vencendo"], ["pregoeiro", "Mensagem do pregoeiro"], ["certidao", "Certidão vencendo"], ["boletim", "Oportunidade nova no boletim"]];
  const ehIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const ehAndroid = /Android/.test(navigator.userAgent);
  const instalado = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  const temPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const situacao = () => situacaoAvisos({ ua: navigator.userAgent, plataforma: navigator.platform, toques: navigator.maxTouchPoints,
    instalado: instalado(), temPush: temPush(), permissao: "Notification" in window ? Notification.permission : "default" });
  let pedidoInstalar = null;
  let fundo;

  function criar(tag, props = {}, filhos = []) {
    const no = Object.assign(document.createElement(tag), props);
    for (const f of [].concat(filhos)) if (f != null) no.append(f);
    return no;
  }

  // <head>: o manifesto entra por aqui para não mexer no <head> de cada página.
  function cabecalho() {
    const add = (tag, attrs) => { if (!document.head.querySelector(`${tag}[${Object.keys(attrs)[0]}="${Object.values(attrs)[0]}"]`)) document.head.append(Object.assign(document.createElement(tag), attrs)); };
    add("link", { rel: "manifest", href: "/manifest.webmanifest" });
    add("link", { rel: "apple-touch-icon", href: "/apple-touch-icon.png" });
    add("meta", { name: "theme-color", content: "#0A1B4F" });
    add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
    add("meta", { name: "apple-mobile-web-app-title", content: "LicitaPlena" });
    // O interruptor do menu da conta usa o mesmo CSS da gaveta.
    if (!document.querySelector('link[href^="gaveta-lateral.css"]')) document.head.append(criar("link", { rel: "stylesheet", href: "gaveta-lateral.css" }));
  }

  // Painel expõe o cliente dele; nas outras páginas um cliente próprio lê a mesma sessão salva no navegador.
  let sbProprio = null;
  async function token() {
    if (!window.__sbClient && !sbProprio && window.supabase && typeof SUPABASE_URL !== "undefined") sbProprio = window.__lpSb || (window.__lpSb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY));
    const r = await (window.__sbClient || sbProprio)?.auth.getSession();
    return r?.data?.session?.access_token || null;
  }

  async function api(metodo, corpo) {
    if (!window.__sbClient && !window.supabase) throw new Error("Para ativar os avisos, abra este botão no Painel.");
    const t = await token();
    if (!t) throw new Error("Faça login de novo.");
    const r = await fetch("/api/avisos-celular", { method: metodo, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
      body: corpo ? JSON.stringify(corpo) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.erro || "Não foi possível falar com o LicitaPlena agora.");
    return d;
  }

  const chaveBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const nomeAparelho = () => `${ehIphone ? "iPhone/iPad" : ehAndroid ? "Android" : "Computador"}${instalado() ? " (instalado)" : ""}`;

  async function inscricaoAtual() {
    if (!temPush()) return null;
    const reg = await navigator.serviceWorker.getRegistration("/");
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function estaLigado() {
    return situacao() === "pronto" && Notification.permission === "granted" && Boolean(await inscricaoAtual().catch(() => null));
  }

  // Um toque: permissão, inscrição, "Mensagem do pregoeiro" ligada e um aviso de teste na tela.
  async function ligar() {
    // Primeiro, ainda dentro do toque: o Safari do iPhone só mostra o pedido de permissão vindo direto de um toque.
    const permissao = await Notification.requestPermission();
    if (permissao === "denied") return;
    if (permissao !== "granted") throw new Error("Você não confirmou. Toque de novo e escolha \"Permitir\".");
    const info = await api("GET");
    if (!info.chavePublica) throw new Error("Não foi possível concluir agora. Tente de novo em instantes.");
    // Dentro da casca /app o registro automático não roda (abaixo); a casca registra na janela de topo (casca.js).
    try { await navigator.serviceWorker.register("/sw.js"); } catch { throw new Error("Este navegador não permite avisos no celular. Abra no Chrome ou no Edge."); }
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveBytes(info.chavePublica) });
    await api("POST", { acao: "inscrever", inscricao: sub.toJSON(), aparelho: nomeAparelho() });
    try { localStorage.setItem("lp-avisos-celular-sinc", String(Date.now())); } catch { /* sem armazenamento: só sincroniza de novo */ }
    if (info.preferencias && info.preferencias.pregoeiro === false) {
      await api("POST", { acao: "preferencias", preferencias: { ...info.preferencias, pregoeiro: true } });
    }
    await avisoTeste(reg);
  }

  async function avisoTeste(reg) {
    let registro = null;
    try { registro = JSON.parse(localStorage.getItem("lp-avisos-teste") || "null"); } catch { /* sem armazenamento: conta do zero */ }
    const novo = contarTeste(registro, new Date().toISOString().slice(0, 10));
    if (!novo) return;
    try { localStorage.setItem("lp-avisos-teste", JSON.stringify(novo)); } catch { /* segue */ }
    await reg.showNotification("LicitaPlena", { body: "Pronto! Avisos do LicitaPlena ligados neste aparelho.", tag: "lp-teste",
      icon: "/icone-192.png", badge: "/icone-192.png", data: { url: "/painel.html" } }).catch(() => {});
  }

  async function desligar() {
    const sub = await inscricaoAtual();
    if (!sub) return;
    await api("POST", { acao: "cancelar", endpoint: sub.endpoint });
    await sub.unsubscribe();
  }

  const svg = (corpo) => `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${corpo}</svg>`;
  const ICONE_COMPARTILHAR = svg('<path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/>');
  const ICONE_ADICIONAR = svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>');
  const ICONE_APP = '<img src="/icone-192.png" width="28" height="28" alt="" style="border-radius:7px">';

  // O que fazer em cada situação, em linguagem simples (aparece na gaveta, embaixo do interruptor).
  function orientacao(sit, recontar) {
    const caixa = criar("div", { className: "lp-avisos-guia" });
    const jaFiz = () => {
      const b = criar("button", { type: "button", className: "lp-primario", textContent: "Já fiz" });
      b.addEventListener("click", recontar);
      return b;
    };
    if (sit === "iphone-instalar") {
      const passos = [[ICONE_COMPARTILHAR, "Toque em <strong>Compartilhar</strong> na barra do Safari."],
        [ICONE_ADICIONAR, "Toque em <strong>Adicionar à Tela de Início</strong> e depois em Adicionar."],
        [ICONE_APP, "Abra o LicitaPlena <strong>pelo ícone novo</strong> e toque neste mesmo botão."]];
      caixa.append(criar("p", { className: "lp-dica", textContent: "No iPhone, a Apple só deixa avisar quando o site é aberto pelo ícone da Tela de Início. São 3 toques:" }));
      const lista = criar("ol", { className: "lp-avisos-passos" });
      for (const [icone, texto] of passos) {
        const li = criar("li");
        li.innerHTML = `<span class="lp-avisos-icone">${icone}</span><span>${texto}</span>`;
        lista.append(li);
      }
      caixa.append(lista, jaFiz());
    } else if (sit === "bloqueado") {
      const texto = ehIphone ? "As notificações estão bloqueadas. Abra Ajustes › Notificações › LicitaPlena e ligue \"Permitir Notificações\"."
        : ehAndroid ? "As notificações estão bloqueadas. Toque no cadeado ao lado do endereço › Permissões › Notificações › Permitir."
          : "As notificações estão bloqueadas. Clique no cadeado ao lado do endereço › Notificações › Permitir.";
      caixa.append(criar("p", { className: "lp-dica", textContent: `${texto} Depois volte aqui e toque em Já fiz.` }), jaFiz());
    } else if (sit === "ios-antigo") {
      caixa.append(criar("p", { className: "lp-dica", textContent: "Este iPhone não recebe avisos: precisa do iOS 16.4 ou mais novo (Ajustes › Geral › Atualização de Software). Os avisos por e-mail continuam chegando." }));
    } else if (sit === "sem-suporte") {
      caixa.append(criar("p", { className: "lp-dica", textContent: "Este navegador não recebe avisos. Use o Chrome, o Edge, o Firefox ou o Safari atualizados. Os avisos por e-mail continuam chegando." }));
    }
    return caixa;
  }

  const ROTULO = /iPhone|iPod|Android.*Mobile/.test(navigator.userAgent) ? "Avisos neste celular" : ehIphone || ehAndroid ? "Avisos neste aparelho" : "Avisos neste computador";
  const STATUS = {
    ligado: "Ligado — você recebe cada mensagem do pregoeiro",
    pronto: "Desligado — toque para ligar",
    "iphone-instalar": "Falta um passo no iPhone — toque para ver",
    bloqueado: "Bloqueado neste aparelho — toque para ver como liberar",
    "ios-antigo": "iPhone sem suporte — os avisos chegam por e-mail",
    "sem-suporte": "Navegador sem suporte — os avisos chegam por e-mail",
  };

  // O interruptor único (menu da conta e gaveta). No menu, situação que pede passo extra abre a gaveta com a explicação.
  function interruptor({ noMenu = false } = {}) {
    const b = criar("button", { type: "button", className: `lp-interruptor${noMenu ? " menu-conta-item" : ""}` });
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", "false");
    const status = criar("small", { className: "lp-interruptor-status", textContent: "Verificando…" });
    b.append(criar("span", { className: "lp-interruptor-texto" }, [criar("strong", { textContent: `🔔 ${ROTULO}` }), status]),
      criar("span", { className: "lp-chave" }));
    b.lastChild.setAttribute("aria-hidden", "true");
    const raiz = noMenu ? b : criar("div", { className: "lp-cartao lp-avisos" }, b);
    const erro = criar("p", { className: "lp-dica lp-avisos-erro", role: "status" });
    let guia = null;
    async function atualizar() {
      const sit = situacao();
      const ligado = await estaLigado();
      b.setAttribute("aria-checked", ligado ? "true" : "false");
      b.dataset.situacao = ligado ? "ligado" : sit;
      status.textContent = STATUS[b.dataset.situacao];
      if (noMenu) return;
      const nova = orientacao(sit, async () => { erro.textContent = ""; await atualizar(); if (situacao() === sit && sit !== "pronto") erro.textContent = sit === "iphone-instalar" ? "Ainda está no Safari. Feche e abra pelo ícone LicitaPlena da Tela de Início." : "Ainda bloqueado. Confira o ajuste e tente de novo."; });
      if (guia) guia.replaceWith(nova); else raiz.append(nova);
      guia = nova;
    }
    b.addEventListener("click", async (ev) => {
      const sit = situacao();
      if (sit !== "pronto") {
        if (noMenu) abrir(); // o clique segue e o menu fecha; a gaveta mostra o que fazer
        return;
      }
      if (noMenu) ev.stopPropagation(); // menu fica aberto para ver o "Ligado"
      const ligado = b.getAttribute("aria-checked") === "true";
      b.disabled = true;
      erro.textContent = "";
      status.textContent = ligado ? "Desligando…" : "Ligando…";
      try { if (ligado) await desligar(); else await ligar(); } catch (e) { erro.textContent = e.message; if (noMenu) status.textContent = e.message; }
      b.disabled = false;
      await atualizar();
      if (noMenu && erro.textContent) status.textContent = erro.textContent;
      document.dispatchEvent(new window.CustomEvent("lp-avisos-mudou"));
    });
    document.addEventListener("lp-avisos-mudou", () => { if (!b.disabled) atualizar(); });
    if (!noMenu) raiz.append(erro);
    atualizar();
    return raiz;
  }

  function blocoInstalar() {
    const sec = criar("div", { className: "lp-cartao" }, criar("h3", { textContent: "Ícone na tela inicial" }));
    if (instalado()) { sec.append(criar("p", { className: "lp-dica", textContent: "O LicitaPlena já está instalado neste aparelho." })); return sec; }
    if (pedidoInstalar) {
      const b = criar("button", { type: "button", className: "lp-primario", textContent: "Instalar no celular" });
      b.addEventListener("click", async () => { pedidoInstalar.prompt(); await pedidoInstalar.userChoice; pedidoInstalar = null; abrir(); });
      sec.append(criar("p", { className: "lp-dica", textContent: "Cria um ícone do LicitaPlena na tela inicial, sem loja." }), b);
      return sec;
    }
    const passos = ["Abra o LicitaPlena no Chrome do celular.", "Toque no menu ⋮ (canto de cima).", "Toque em \"Adicionar à tela inicial\" ou na opção de instalar."];
    sec.append(criar("ol", { className: "lp-passos" }, passos.map((p) => criar("li", { textContent: p }))));
    return sec;
  }

  function blocoTipos(info) {
    const sec = criar("div", { className: "lp-cartao" }, [criar("h3", { textContent: "Quais avisos receber" }),
      criar("p", { className: "lp-dica", textContent: "Vale para todos os seus aparelhos." })]);
    const msg = criar("p", { className: "lp-dica", role: "status" });
    const caixas = TIPOS.map(([t, rotulo]) => {
      const c = criar("input", { type: "checkbox", checked: info.preferencias?.[t] !== false, name: t });
      sec.append(criar("label", { className: "lp-opcao" }, [c, rotulo]));
      return c;
    });
    for (const c of caixas) {
      c.addEventListener("change", async () => {
        caixas.forEach((x) => { x.disabled = true; });
        try {
          await api("POST", { acao: "preferencias", preferencias: Object.fromEntries(caixas.map((x) => [x.name, x.checked])) });
          msg.textContent = "Salvo.";
        } catch (e) { c.checked = !c.checked; msg.textContent = e.message; }
        caixas.forEach((x) => { x.disabled = false; });
      });
    }
    sec.append(msg);
    return sec;
  }

  // Mensagem do pregoeiro também no WhatsApp: número + autorização expressa (LGPD), revogável aqui mesmo.
  function blocoWhatsapp(info) {
    const sec = criar("div", { className: "lp-cartao" }, criar("h3", { textContent: "Mensagem do pregoeiro no WhatsApp" }));
    const msg = criar("p", { className: "lp-dica", role: "status" });
    const wa = info.whatsapp || {};
    if (wa.ativo) {
      const b = criar("button", { type: "button", textContent: "Parar de receber no WhatsApp" });
      b.addEventListener("click", async () => {
        b.disabled = true;
        try { await api("POST", { acao: "whatsapp", numero: null }); abrir(); } catch (e) { msg.textContent = e.message; b.disabled = false; }
      });
      sec.append(criar("p", { className: "lp-dica", textContent: `Ligado no número terminado em ${wa.final}. Vale o mesmo ajuste de "Mensagem do pregoeiro" acima.` }), b, msg);
      return sec;
    }
    const numero = criar("input", { type: "tel", id: "lp-whatsapp-numero", autocomplete: "tel-national", inputMode: "tel", maxLength: 20, placeholder: "(92) 99999-0000" });
    const aceite = criar("input", { type: "checkbox", id: "lp-whatsapp-aceite" });
    const b = criar("button", { type: "button", className: "lp-primario", textContent: "Receber no WhatsApp" });
    b.addEventListener("click", async () => {
      if (!aceite.checked) { msg.textContent = "Marque a autorização para continuar."; return; }
      b.disabled = true;
      try { await api("POST", { acao: "whatsapp", numero: numero.value, consentimento: true }); abrir(); } catch (e) { msg.textContent = e.message; b.disabled = false; }
    });
    sec.append(
      criar("label", { htmlFor: "lp-whatsapp-numero", textContent: "Celular com DDD" }), numero,
      criar("label", { className: "lp-opcao" }, [aceite, "Autorizo o LicitaPlena a usar este número só para me avisar no WhatsApp quando o pregoeiro escrever nos meus processos. Posso cancelar quando quiser, aqui mesmo (LGPD, art. 7º, I)."]),
      b, msg);
    return sec;
  }

  function montar() {
    const fechar = criar("button", { type: "button", className: "lp-gaveta-fechar", title: "Fechar", textContent: "✕" });
    fechar.setAttribute("aria-label", "Fechar");
    const gaveta = criar("aside", { className: "lp-gaveta" }, [
      criar("div", { className: "lp-gaveta-topo" }, [criar("h2", { id: "celular-titulo", textContent: "LicitaPlena no celular" }), fechar]),
      criar("div", { className: "lp-gaveta-corpo", id: "celular-corpo" }),
    ]);
    gaveta.setAttribute("role", "dialog");
    gaveta.setAttribute("aria-modal", "true");
    gaveta.setAttribute("aria-labelledby", "celular-titulo");
    fundo = criar("div", { className: "lp-gaveta-fundo", hidden: true }, gaveta);
    document.body.append(fundo);
    fechar.addEventListener("click", () => { fundo.hidden = true; });
    fundo.addEventListener("click", (e) => { if (e.target === fundo) fundo.hidden = true; });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !fundo.hidden) fundo.hidden = true; });
  }

  async function abrir() {
    if (!fundo) montar();
    const corpo = fundo.querySelector("#celular-corpo");
    fundo.hidden = false;
    const sit = situacao();
    // No iPhone fora da Tela de Início o próprio interruptor já mostra os 3 passos de instalar.
    const chave = interruptor();
    // Som e filtro do aviso do chat com a tela aberta (aviso-chat.js): não dependem do push, aparecem em qualquer aparelho.
    const chatNaTela = window.LicitaAvisoChat?.blocoPreferencias?.();
    const fixos = () => [chave, chatNaTela, ehIphone ? null : blocoInstalar()].filter(Boolean);
    corpo.replaceChildren(...fixos(), criar("p", { className: "lp-dica", textContent: "Carregando…" }));
    fundo.querySelector(".lp-gaveta-fechar").focus();
    if (sit === "ios-antigo" || sit === "sem-suporte") { corpo.replaceChildren(...fixos()); return; }
    try {
      const info = await api("GET");
      corpo.replaceChildren(...fixos(), blocoTipos(info), ...(WHATSAPP_ATIVO ? [blocoWhatsapp(info)] : []));
    } catch (e) {
      corpo.replaceChildren(...fixos(), criar("p", { className: "lp-aviso lp-erro", textContent: e.message }));
    }
  }

  const ICONE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/></svg>';
  function botao(classe) {
    const b = criar("button", { type: "button", id: classe.includes("flutuante") ? "celular-btn-flutuante" : "celular-btn", className: classe, title: "LicitaPlena no celular (instalar e avisos)" });
    b.setAttribute("aria-label", "LicitaPlena no celular: instalar e avisos");
    b.innerHTML = ICONE;
    b.addEventListener("click", abrir);
    return b;
  }

  // Ao lado do "?" da Central de ajuda (ajuda-ui.js), com a mesma aparência dele em cada página.
  function instalarBotao() {
    // Menu da conta do Painel (avatar): o interruptor entra no topo da lista, visível no celular e no computador.
    const menuConta = document.getElementById("header-user-dropdown");
    if (menuConta && !menuConta.querySelector(".lp-interruptor")) menuConta.prepend(interruptor({ noMenu: true }));
    const doPainel = document.getElementById("header-ajuda-btn");
    if (doPainel) {
      doPainel.after(botao("header-icone-btn")); // no celular o "?" some do topo, mas este ícone cabe e fica
      return;
    }
    const ajuda = document.getElementById("ajuda-btn");
    if (!ajuda) return;
    ajuda.after(botao(ajuda.classList.contains("lp-ajuda-flutuante") ? "lp-ajuda-flutuante lp-celular-flutuante" : ajuda.className));
  }

  // Inscrição apagada no banco (aparelho trocado, limpeza) com o aparelho ainda inscrito: reenviar 1x por dia.
  async function sincronizar() {
    try {
      if (Notification.permission !== "granted" || Date.now() - Number(localStorage.getItem("lp-avisos-celular-sinc") || 0) < 86400000) return;
      const sub = await inscricaoAtual();
      if (!sub) return;
      await api("POST", { acao: "inscrever", inscricao: sub.toJSON(), aparelho: nomeAparelho() });
      localStorage.setItem("lp-avisos-celular-sinc", String(Date.now()));
    } catch { /* sem sessão ou sem rede: tenta na próxima página */ }
  }

  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); pedidoInstalar = e; });
  cabecalho();
  // Só na janela principal e em contexto seguro: dentro do iframe da casca /app (e em navegador embutido sem suporte)
  // o registro falhava com "An unknown error occurred when fetching the script". Quem já registrou segue registrado.
  if ("serviceWorker" in navigator && window.isSecureContext && window.self === window.top) navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (document.body) instalarBotao(); else document.addEventListener("DOMContentLoaded", instalarBotao);
  if (temPush()) sincronizar();
  window.LicitaPlenaCelular = { abrir };
})();
