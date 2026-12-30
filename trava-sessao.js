/* Conferências da conta guardadas entre telas (07/12, dono: "clicar no menu tem de abrir na hora"). Medido no ar: toda
   tela refazia em fila, antes de buscar o dado dela, clientes?select=status (a trava abaixo e de novo o portão da própria
   tela), rpc/meu_plano e operacao_membros, ~0,3 s cada. Aqui a resposta dessas três leituras fica 10 min no
   sessionStorage, presa ao id do usuário do token que fez o pedido: a tela seguinte recebe a resposta guardada na hora e
   o pedido de verdade sai ao fundo, um só por tela (pedidos iguais em andamento dividem a mesma ida). Se o servidor
   responder diferente (conta reprovada, plano vencido, vínculo retirado), apaga o guardado, esconde a tela e recarrega:
   a recarga consulta o servidor e cada portão aplica o bloqueio de sempre.
   Fica antes da trava porque o supabase-js guarda o fetch que existe quando o cliente é criado.
   Isto é só o que aparece na tela: os dados continuam barrados no servidor (RLS e functions com login), que nunca lê
   nada daqui. Chaves "lp_": Sair apaga (EstadoTela.limparTudo), e a trava apaga ao mandar para o login.
   shortcut: no plano, "uso" (contagens do dia) pode vir de até 10 min atrás quando nada foi gravado nesta aba; gravação
   em tabela, arquivo ou /api apaga o plano guardado. Se uma tela precisar da contagem exata, tirar meu_plano de regraDe. */
(function () {
  "use strict";
  var buscar = window.fetch;
  if (typeof buscar !== "function" || typeof SUPABASE_URL !== "string" || typeof Response !== "function") return;
  var BASE = SUPABASE_URL + "/rest/v1/", PREFIXO = "lp_conta:", VALIDADE = 10 * 60 * 1000;
  var andamento = {}, conferidas = {};
  function regraDe(metodo, caminho, corpo) {
    if (metodo === "POST") return caminho === "rpc/meu_plano" && corpo === "{}" ? "plano" : "";
    if (metodo !== "GET") return "";
    if (/^clientes\?/.test(caminho) && /[?&]select=status(&|$)/.test(caminho) && /[?&]id=eq\./.test(caminho)) return "status";
    return /^operacao_membros\?/.test(caminho) ? "membros" : "";
  }
  function usuarioDe(autorizacao) {
    try { return String(JSON.parse(atob(autorizacao.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub || ""); } catch (e) { return ""; }
  }
  // O que conta para "mudou": no plano, tudo menos as contagens de uso (mudam a cada ação e não tiram acesso).
  function essencial(regra, corpo) {
    if (regra !== "plano") return corpo;
    try { var p = JSON.parse(corpo); delete p.uso; return JSON.stringify(p); } catch (e) { return corpo; }
  }
  function apagar(regra) {
    try {
      for (var i = sessionStorage.length - 1; i >= 0; i--) {
        var k = sessionStorage.key(i) || "";
        if (k.indexOf(PREFIXO + regra) === 0) sessionStorage.removeItem(k);
      }
    } catch (e) { /* sem armazenamento: nada guardado */ }
  }
  function guardado(chave, usuario) {
    try {
      var g = JSON.parse(sessionStorage.getItem(chave) || "null"), idade = g ? Date.now() - g.em : -1;
      return g && g.u === usuario && typeof g.b === "string" && idade >= 0 && idade < VALIDADE ? g : null;
    } catch (e) { return null; }
  }
  function resposta(g) { return new Response(g.b, { status: g.s, headers: { "Content-Type": g.c } }); }
  function pedir(chave, usuario, argumentos) {
    var voo = chave + "|" + usuario; // pedido em voo é por conta: outra conta na mesma página nunca recebe a resposta desta
    if (!andamento[voo]) {
      andamento[voo] = buscar.apply(window, argumentos).then(function (r) {
        return r.text().then(function (b) { return { u: usuario, em: Date.now(), s: r.status, c: r.headers.get("content-type") || "application/json", b: b }; });
      }).then(function (g) {
        delete andamento[voo];
        if (g.s >= 200 && g.s < 300) { conferidas[chave] = Date.now(); try { sessionStorage.setItem(chave, JSON.stringify(g)); } catch (e) { /* segue sem guardar */ } }
        return g;
      }, function (erro) { delete andamento[voo]; throw erro; });
    }
    return andamento[voo];
  }
  // Recarga por mudança: 2 em 2 min quer dizer resposta que nunca repete; o atalho fica desligado por 10 min (as telas
  // voltam a esperar o servidor) em vez de recarregar a cada clique do menu.
  function recarregar() {
    var agora = Date.now(), t = null;
    try { t = JSON.parse(sessionStorage.getItem("lp_conta_troca") || "null"); } catch (e) { t = null; }
    apagar("");
    try { sessionStorage.setItem("lp_conta_troca", JSON.stringify(t && agora - t.em < 120000 ? { em: agora, pausa: agora + VALIDADE } : { em: agora })); } catch (e) { /* recarrega do mesmo jeito */ }
    document.documentElement.style.visibility = "hidden";
    location.reload();
  }
  function emPausa() {
    try { var t = JSON.parse(sessionStorage.getItem("lp_conta_troca") || "null"); return Boolean(t && t.pausa > Date.now()); } catch (e) { return false; }
  }
  window.fetch = function (recurso, opcoes) {
    var regra = "", chave = "", usuario = "";
    try {
      var url = typeof recurso === "string" ? recurso : "", metodo = String((opcoes && opcoes.method) || "GET").toUpperCase();
      if (metodo !== "GET" && metodo !== "HEAD") {
        // Gravação nesta aba: o guardado da tabela (e o uso do plano) deixa de valer.
        if (url.indexOf(BASE + "clientes") === 0) apagar("status");
        else if (url.indexOf(BASE + "operacao_membros") === 0) apagar("membros");
        if (/\/rest\/v1\/(?!rpc\/)|\/storage\/v1\/object\/|\/api\//.test(url)) apagar("plano");
      }
      if (url.indexOf(BASE) === 0) {
        var cabecalhos = new Headers((opcoes && opcoes.headers) || {});
        regra = cabecalhos.get("Prefer") || cabecalhos.get("Range") ? "" : regraDe(metodo, url.slice(BASE.length), opcoes && opcoes.body);
        usuario = regra ? usuarioDe(cabecalhos.get("Authorization") || "") : "";
        chave = PREFIXO + regra + ":" + (cabecalhos.get("Accept") || "") + ":" + url;
      }
    } catch (e) { regra = ""; }
    if (!regra || !usuario || emPausa()) return buscar.apply(this, arguments);
    var g = guardado(chave, usuario);
    if (!g) return pedir(chave, usuario, arguments).then(resposta);
    if (!(Date.now() - conferidas[chave] < 30000)) {
      conferidas[chave] = Date.now();
      pedir(chave, usuario, arguments).then(function (novo) {
        if (novo.s >= 200 && novo.s < 300) { if (essencial(regra, novo.b) !== essencial(regra, g.b)) recarregar(); return; }
        // Token vencido com a aba parada (401) não é decisão de acesso: só deixa de valer o guardado; a sessão é da trava.
        if (novo.s === 401 || novo.s === 403) try { sessionStorage.removeItem(chave); } catch (e) { /* segue */ }
      }, function () { /* sem rede: a próxima tela confere de novo */ });
    }
    return Promise.resolve(resposta(g));
  };
})();

/* Trava de sessão das telas do sistema (24/11/2026, auditoria de segurança).
   Por quê: cada tela interna checava o login só no fim da página, depois de desenhada; por um instante (ou para sempre,
   se o JS falhasse) a tela aparecia para quem não estava logado. O dono exige: nenhuma tela do sistema sem cadastro.
   Como: carregado SEM defer no <head>, logo depois do supabase-js e do supabase-config.js. Esconde a página, manda
   direto para o login quem não tem sessão guardada e só mostra a tela depois de confirmar a sessão no Supabase e o
   cadastro "aprovado". data-exige="sessao" (só a tela de pagamento) aceita conta ainda não aprovada.
   Troca de tela rápida (24/11, queixa do dono "dá uma carregada"): esperar o Supabase a cada clique do menu deixava a
   tela escondida ~0,3-0,5 s. Quem já foi confirmado "aprovado" nesta aba nos últimos 10 min (sessionStorage, preso ao
   id do usuário do token guardado) vê a tela na hora; a confirmação no Supabase roda do mesmo jeito em segundo plano e,
   se falhar, apaga a marca e manda ao login. Sem token guardado continua indo ao login na hora.
   Piscada na troca de menu (24/11, dono "fica piscando, tá pior"): a causa era esta trava escondendo a tela inteira até o
   Supabase responder (o navegador mostrava o fundo vazio ~0,5-0,8 s a cada clique). A marca passou a valer 8 h (renovada
   a cada tela) para a piscada não voltar depois de uma pausa; a conferência em segundo plano continua em toda tela.
   Volta no dia seguinte (26/12, dono: "logou ontem, hoje aparece a tela logando, esse delay não pode ter"): aba nova não
   tem a marca da aba e a tela ficava escondida até o Supabase renovar o token e responder o cadastro (~0,5-1 s). A mesma
   marca fica também no localStorage por até 7 dias (LOCAL), presa ao id do usuário do token guardado: com ela a tela
   aparece na hora e a conferência roda igual ao fundo; se falhar, a tela some antes de ir ao login e as duas marcas são
   apagadas. Sem token guardado (Sair apaga) vai ao login na hora. Só a marca da aba (sessionStorage) vale para as telas
   que pulam a própria consulta do cadastro (operacao, processos, quadros, orçamento).
   Os dados continuam protegidos no servidor (RLS e functions com login); esta trava cuida do que aparece na tela. */
(function () {
  "use strict";
  var raiz = document.documentElement;
  var exige = (document.currentScript && document.currentScript.dataset.exige) || "aprovado";
  var MARCA = "lp_trava_aprovado", VALIDADE = 8 * 60 * 60 * 1000, LOCAL = 7 * 24 * 60 * 60 * 1000;
  raiz.style.visibility = "hidden";
  // Tema e menu recolhido certos já no 1º quadro (antes: o Hoje pintava claro e só depois virava escuro; o menu
  // recolhido abria largo e encolhia quando o menu-lateral.js rodava, no fim da página).
  try {
    var tema = localStorage.getItem("licitaplena_tema") || (localStorage.getItem("licitaplena.tema") === "dark" ? "escuro" : "");
    if (tema === "escuro") { raiz.dataset.theme = "dark"; if (raiz.classList) raiz.classList.remove("tema-claro"); }
    if (localStorage.getItem("hc_sidebar_colapsada") === "1" && typeof MutationObserver === "function") {
      var vigia = new MutationObserver(function () {
        var nav = document.getElementById("menu-principal");
        if (nav) { nav.classList.add("colapsada"); vigia.disconnect(); }
      });
      vigia.observe(raiz, { childList: true, subtree: true });
      document.addEventListener("DOMContentLoaded", function () { vigia.disconnect(); });
    }
  } catch (e) { /* sem armazenamento: cada página aplica o padrão */ }
  function esquecer() {
    try {
      sessionStorage.removeItem(MARCA);
      localStorage.removeItem(MARCA);
      for (var i = sessionStorage.length - 1; i >= 0; i--) if ((sessionStorage.key(i) || "").indexOf("lp_conta:") === 0) sessionStorage.removeItem(sessionStorage.key(i));
    } catch (e) { /* sem armazenamento */ }
  }
  // Com o #: o link do e-mail (painel.html?edicao=...#boletim) volta para o Boletim depois do login, não para a busca.
  // Dentro da casca (app.html) quem vai ao login é a aba inteira, voltando depois para a mesma tela dentro dela.
  var casca = null;
  try { casca = (window.parent !== window && window.parent.__casca) || null; } catch (e) { casca = null; }
  function irParaLogin() {
    raiz.style.visibility = "hidden"; // tela liberada pela marca e reprovada ao fundo: nada fica à vista até o login
    esquecer();
    if (casca) { casca.irAoLogin(window); return; }
    location.replace("login.html?voltar=" + encodeURIComponent(location.pathname + location.search + location.hash));
  }
  function liberar() { raiz.style.visibility = ""; }

  var temToken = false, usuario = "";
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var chave = localStorage.key(i) || "";
      if (!/^sb-.+-auth-token$/.test(chave)) continue;
      temToken = true;
      try {
        var v = JSON.parse(localStorage.getItem(chave) || "null");
        var s = v && (v.access_token ? v : v.currentSession);
        usuario = (s && s.user && s.user.id) || "";
      } catch (e) { /* token ilegível: sem atalho, o Supabase decide abaixo */ }
      break;
    }
  } catch (e) { temToken = true; } // sem acesso ao armazenamento: deixa o Supabase decidir abaixo
  if (!temToken) { irParaLogin(); return; }

  // Atalho: aprovado confirmado há pouco, nesta aba, para este mesmo usuário (aprovado também satisfaz "sessao").
  function marcaValida(texto, prazo) {
    try {
      var m = JSON.parse(texto || "null");
      return Boolean(usuario && m && m.usuario === usuario && typeof m.ate === "number" && Date.now() < m.ate && m.ate - Date.now() <= prazo);
    } catch (e) { return false; }
  }
  try {
    if (marcaValida(sessionStorage.getItem(MARCA), VALIDADE) || marcaValida(localStorage.getItem(MARCA), LOCAL)) liberar();
  } catch (e) { /* sem marca: espera a confirmação */ }

  // Sessão conferida (token renovado e cadastro aprovado): plano-trava.js espera isto para ler o plano com token novo.
  var avisarConferida = null;
  try { window.__lpSessaoConferida = new Promise(function (ok) { avisarConferida = ok; }); } catch (e) { /* sem Promise: plano-trava usa o relógio */ }
  async function conferir() {
    try {
      /* global SUPABASE_URL, SUPABASE_ANON_KEY */
      // Um cliente por página (window.__lpSb): cada createClient liga o seu renovador de token, e eram 3 renovações
      // em paralelo por tela (29/12, "Multiple GoTrueClient instances"). Painel, Hoje e Processos usam o mesmo.
      var sb = window.__lpSb || (window.__lpSb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY));
      var r = await sb.auth.getSession();
      var sessao = r && r.data && r.data.session;
      if (!sessao) { irParaLogin(); return; }
      if (exige === "aprovado") {
        var c = await sb.from("clientes").select("status").eq("id", sessao.user.id).maybeSingle();
        if (!c || !c.data || c.data.status !== "aprovado") { irParaLogin(); return; }
        try { sessionStorage.setItem(MARCA, JSON.stringify({ usuario: sessao.user.id, ate: Date.now() + VALIDADE })); } catch (e) { /* segue sem atalho */ }
        try { localStorage.setItem(MARCA, JSON.stringify({ usuario: sessao.user.id, ate: Date.now() + LOCAL })); } catch (e) { /* segue sem atalho */ }
      }
      liberar();
      if (avisarConferida) avisarConferida();
    } catch (e) { irParaLogin(); }
  }
  if (window.supabase && typeof SUPABASE_URL !== "undefined") conferir();
  else document.addEventListener("DOMContentLoaded", conferir);
  // Voltar do navegador depois de Sair pode devolver a página guardada inteira na memória (bfcache), com os dados de
  // quem saiu (na casca, todas as telas vivas). Volta assim: esconde e confere de novo; sem token guardado vai ao login.
  if (typeof window.addEventListener === "function") window.addEventListener("pageshow", function (ev) {
    if (!ev.persisted) return;
    var ainda = false;
    try {
      for (var j = 0; j < localStorage.length; j++) if (/^sb-.+-auth-token$/.test(localStorage.key(j) || "")) { ainda = true; break; }
    } catch (e) { ainda = true; }
    raiz.style.visibility = "hidden";
    if (!ainda) { irParaLogin(); return; }
    conferir();
  });
})();

/* Navegação do menu (24/11): pré-busca o HTML da tela ao passar o mouse no item do menu (Speculation Rules; navegadores
   sem suporte só ignoram). Fica aqui porque este é o único arquivo que todas as telas internas já carregam no <head>.
   Sem prerender e sem @view-transition (revisão do mesmo dia): o prerender rodava a tela escondida antes do clique e lia
   o estado guardado da tela anterior antes de ela gravá-lo (pagehide), e a transição esmaecia a tela a cada clique. */
(function () {
  "use strict";
  var cabeca = document.head;
  if (!cabeca || typeof document.createElement !== "function") return;
  try { if (window.parent !== window && window.parent.__casca) return; } catch (e) { /* segue como página sozinha */ }
  // Conexão com o Supabase aberta já no <head> (na 1ª tela poupa DNS+TLS antes da primeira consulta).
  if (typeof SUPABASE_URL === "string" && /^https?:\/\//.test(SUPABASE_URL)) {
    var pre = document.createElement("link");
    pre.rel = "preconnect"; pre.href = SUPABASE_URL; pre.crossOrigin = "anonymous";
    cabeca.appendChild(pre);
  }
  var MENU = "#menu-principal a[href], .abas-obra a[href]";
  // No Pages "processos.html" é um 308 para "/processos", e pré-busca não aceita desvio (PrefetchFailedIneligibleRedirect).
  // Se esta tela já abriu pela URL limpa, o link do menu passa a apontar direto para a URL limpa quando o mouse/dedo
  // chega nele (o HTML continua com .html: hosts sem URL limpa e os testes seguem iguais).
  if (!/\.html$/i.test(location.pathname)) {
    var limpar = function (ev) {
      var a = ev.target && ev.target.closest && ev.target.closest(MENU);
      var m = a && /^([a-z0-9-]+)\.html([?#].*)?$/i.exec(a.getAttribute("href") || "");
      if (m && m[1] !== "index") a.setAttribute("href", m[1] + (m[2] || ""));
    };
    ["pointerover", "focusin", "touchstart", "click"].forEach(function (t) { document.addEventListener(t, limpar, { capture: true, passive: true }); });
  }
  if (!(window.HTMLScriptElement && HTMLScriptElement.supports && HTMLScriptElement.supports("speculationrules"))) return;
  var onde = { and: [{ selector_matches: MENU }, { href_matches: "/*" },
    { not: { selector_matches: "[target=_blank], [download]" } }] };
  var regras = document.createElement("script");
  regras.type = "speculationrules";
  regras.textContent = JSON.stringify({
    prefetch: [{ source: "document", where: onde, eagerness: "moderate" }],
  });
  cabeca.appendChild(regras);
})();

/* Casca única (25/11, casca.js). Dentro da casca: a tela avisa quando está pronta, quando o endereço muda e quando grava
   dados; navegação para outra tela (menu, "Abrir no Funil", ficha do órgão) vira troca de iframe na casca, e saída do
   sistema (login, termos, outro site) leva a aba inteira. Tema e menu recolhido seguem as outras telas vivas.
   Sozinha (link direto, e-mail): continua igual, e o 1º clique no menu entra na casca já na tela escolhida. */
(function () {
  "use strict";
  var casca = null;
  try { casca = (window.parent !== window && window.parent.__casca) || null; } catch (e) { casca = null; }
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  if (!casca) {
    if (/^\/app(\.html)?$/.test(location.pathname)) return;
    document.addEventListener("click", function (ev) {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      var a = ev.target && ev.target.closest && ev.target.closest("#menu-principal a[href], #menu-principal button[data-alvo]");
      if (!a || a.target === "_blank" || (a.hasAttribute && a.hasAttribute("download"))) return;
      // .click() por código no botão de seção (ajuda, IA, relatórios abrem a seção e preenchem campos): segue na página,
      // senão o painel recarregava na casca e perdia o que o código preencheu. Só o clique de gente vai para a casca.
      if (a.dataset && a.dataset.alvo && ev.isTrusted === false) return;
      // 28/12 (dono: "o voltar do Chrome vai para outra ferramenta"): no painel solto (o login cai nele) as seções do menu
      // são botões que só fazem replaceState, sem entrada no histórico; o voltar saía do sistema. O 1º clique em seção
      // também entra na casca, onde cada troca é uma entrada.
      var u = a.dataset && a.dataset.alvo ? new URL(location.pathname + location.search + "#" + a.dataset.alvo, location.href) : new URL(a.href, location.href);
      var tela = /^\/([a-z0-9-]+?)(?:\.html)?$/i.exec(u.pathname);
      if (u.origin !== location.origin || !tela) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      // replace: a tela solta sai do histórico; o voltar da casca não cai de novo nela (e dela de volta na casca).
      location.replace("/app#/" + tela[1] + u.search + u.hash);
    }, true);
    return;
  }
  var raiz = document.documentElement;
  // Menu único (25/11): na casca o menu lateral é o dela (app.html), fixo. Aqui some o menu da tela, a margem dele e o
  // logo do topo (o conteúdo ocupa a área à direita); no celular o botão "Menu" do topo abre a gaveta da casca.
  raiz.classList.add("lp-na-casca");
  var estilo = document.createElement("style");
  estilo.textContent = ".lp-na-casca #menu-principal,.lp-na-casca #nav-gaveta-fundo{display:none!important}"
    + ".lp-na-casca:not(.lp-casca-celular) #nav-gaveta-btn,.lp-na-casca:not(.lp-casca-celular) header .header-marca,.lp-na-casca:not(.lp-casca-celular) header .app-marca,.lp-na-casca:not(.lp-casca-celular) header .topo-marca-linha>.marca{display:none!important}";
  (document.head || raiz).appendChild(estilo);
  // 28/12 (varredura): o @media aqui media o iframe (~616px com a janela em 769–1000px), não a janela; o "Menu" aparecia
  // ao lado do menu lateral fixo e abria uma gaveta invisível. Vale a mesma regra da casca: a janela de topo até 768px.
  var mqCelular = null;
  try { mqCelular = window.parent.matchMedia ? window.parent.matchMedia("(max-width: 768px)") : null; } catch (e) { mqCelular = null; }
  function marcarCelular() { raiz.classList.toggle("lp-casca-celular", !!(mqCelular && mqCelular.matches)); }
  marcarCelular();
  if (mqCelular && mqCelular.addEventListener) mqCelular.addEventListener("change", marcarCelular);
  document.addEventListener("click", function (ev) {
    if (!(ev.target && ev.target.closest && ev.target.closest("#nav-gaveta-btn"))) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    casca.gaveta();
  }, true);
  ["pushState", "replaceState"].forEach(function (m) {
    var original = history[m];
    history[m] = function () { var r = original.apply(this, arguments); casca.urlMudou(window); return r; };
  });
  window.addEventListener("hashchange", function () { casca.urlMudou(window); });
  window.addEventListener("popstate", function () { casca.urlMudou(window); });
  if (window.navigation && typeof window.navigation.addEventListener === "function") {
    window.navigation.addEventListener("navigate", function (ev) {
      if (!ev.cancelable || ev.hashChange || ev.downloadRequest || ev.navigationType === "traverse" || ev.navigationType === "reload") return;
      if (casca.desviar(window, ev.destination.url)) ev.preventDefault();
    });
  } else {
    // Sem Navigation API: só links; navegação por script cai no aoCarregar da casca.
    window.addEventListener("click", function (ev) {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      var a = ev.target && ev.target.closest && ev.target.closest("a[href]");
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      if (casca.desviar(window, a.href)) ev.preventDefault();
    });
  }
  // Escrita no Supabase (tabela ou arquivo; rpc fica de fora, quase todas só leem): as outras telas vivas ganham o aviso.
  var buscar = window.fetch;
  if (typeof buscar === "function") {
    window.fetch = function (recurso, opcoes) {
      try {
        var metodo = String((opcoes && opcoes.method) || (recurso && recurso.method) || "GET").toUpperCase();
        var url = String((recurso && recurso.url) || recurso);
        if (metodo !== "GET" && metodo !== "HEAD" && /\/(rest\/v1\/(?!rpc\/)|storage\/v1\/object\/)/.test(url)) casca.dadosMudaram(window);
      } catch (e) { /* segue sem aviso */ }
      return buscar.apply(this, arguments);
    };
  }
  window.addEventListener("storage", function (ev) {
    if (ev.key === "licitaplena_tema") {
      var escuro = ev.newValue === "escuro";
      if ((raiz.dataset.theme === "dark") === escuro) return;
      var botao = document.querySelector("#header-tema-btn, #btn-tema, #tema");
      if (botao) { botao.click(); return; }
      raiz.dataset.theme = escuro ? "dark" : "light";
      raiz.classList.toggle("tema-claro", !escuro);
    } else if (ev.key === "licitaplena_empresa_operacional_id") {
      // 1ª escolha automática (sem valor antes, ex.: gravarPreferencia ao carregar) não conta. O painel grava a empresa
      // que escolheu ao carregar (carregarEmpresasAcompanhamentoAgora), então a troca feita depois já tem valor antigo.
      if (ev.oldValue && ev.newValue !== ev.oldValue) casca.empresaMudou(window);
    } else if (ev.key === "hc_sidebar_colapsada") {
      var nav = document.getElementById("menu-principal"), recolher = document.getElementById("nav-colapsar-btn");
      if (nav && recolher && nav.classList.contains("colapsada") !== (ev.newValue === "1")) recolher.click();
    }
  });
  // Ctrl+P com o foco na tela imprime só ela (sem a casca em volta).
  window.addEventListener("keydown", function (ev) {
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && String(ev.key).toLowerCase() === "p") { ev.preventDefault(); window.print(); }
  });
  function avisarPronta() {
    if (raiz.style.visibility === "hidden") { requestAnimationFrame(avisarPronta); return; }
    casca.pronta(window);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", avisarPronta); else avisarPronta();
})();
