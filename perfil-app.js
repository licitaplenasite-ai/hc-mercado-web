/* global document, window, navigator, localStorage, sessionStorage, fetch, Image, URL, FileReader, SUPABASE_URL, SUPABASE_ANON_KEY -- script de navegador */
// Foto do perfil e "puxar para atualizar" (03/12, dono usa o LicitaPlena instalado no iPhone).
// Painel: <script src="perfil-app.js" defer>; páginas do CRM: menu-lateral.js inclui este arquivo.
// Foto: "Alterar foto" no menu da conta aceita JPG, PNG ou WEBP de até 5 MB (conferido pelos primeiros bytes, não pela
// extensão; SVG fica de fora por risco de script), encaixa a imagem INTEIRA num quadrado de até 512x512 com fundo branco
// (27/12, dono: a logo da empresa saía cortada pelo recorte em círculo) e envia JPEG ~85% ao Storage, bucket privado
// "avatares", arquivo "<user_id>.jpg" (supabase/avatares_20261203.sql: só JPEG até 512 KB). Fica guardada no aparelho em data: (o CSP
// só libera data: em img-src) e aparece no botão da conta; sem foto, ficam as iniciais/ícone de sempre.
// Puxar para atualizar: só no app instalado (iOS não tem o gesto fora do Safari). A página pode trocar o recarregar
// por uma atualização própria definindo window.LicitaPlenaAtualizar = async () => {...}.

const LIMIAR_PUXAR = 70; // px de dedo para atualizar
const LADO_FOTO = 512;
const MAX_FOTO_MB = 5;

// Tipo real pelos primeiros bytes (JPEG FF D8 FF, PNG 89 50 4E 47, WEBP "RIFF....WEBP"); outro tipo dá null.
function tipoPelaAssinatura(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  const txt = (i, n) => String.fromCharCode(...b.slice(i, i + n));
  if (b.length >= 12 && txt(0, 4) === "RIFF" && txt(8, 4) === "WEBP") return "image/webp";
  return null;
}

// Mensagem do que fazer, ou null quando o arquivo serve.
function problemaDaFoto({ tamanho, tipo }) {
  if (!tamanho) return "Esse arquivo está vazio. Escolha outra imagem.";
  if (!tipo) return "Formato não aceito. Use uma imagem JPG, PNG ou WEBP (SVG, HEIC e PDF não servem).";
  if (tamanho > MAX_FOTO_MB * 1024 * 1024) return `Imagem grande demais (${(tamanho / 1048576).toFixed(1).replace(".", ",")} MB). Escolha uma de até ${MAX_FOTO_MB} MB.`;
  return null;
}

// Imagem inteira centrada num quadrado (nada cortado), com 6% de folga em volta; nunca amplia além de 2x o original.
function encaixeQuadrado(largura, altura, ladoMax = LADO_FOTO) {
  const lado = Math.max(64, Math.min(ladoMax, Math.max(largura, altura) * 2));
  const util = lado * 0.88, escala = util / Math.max(largura, altura);
  const dw = Math.round(largura * escala), dh = Math.round(altura * escala);
  return { lado, dx: Math.round((lado - dw) / 2), dy: Math.round((lado - dh) / 2), dw, dh };
}

// Erro do Storage em português, com o código para o suporte achar a causa.
function mensagemErroEnvio(status, texto) {
  const t = String(texto || "");
  if (status === 401 || /jwt|expired|token/i.test(t)) return "Sua sessão venceu. Entre de novo e tente outra vez.";
  if (status === 413 || /size|too large|maximum/i.test(t)) return "A foto ficou grande demais para salvar. Tente outra imagem.";
  if (/bucket not found/i.test(t)) return "O armazenamento de fotos não está ligado no servidor. Avise o suporte (erro 404-bucket).";
  if (status === 403 || /row-level security|unauthorized/i.test(t)) return "O servidor recusou salvar a foto (permissão). Avise o suporte (erro 403).";
  if (/mime|content type/i.test(t)) return "O servidor recusou o formato da foto. Avise o suporte (erro 415).";
  return `Não foi possível salvar a foto agora (erro ${status || "de rede"}). Tente de novo.`;
}

// O gesto só começa no app instalado, com a página no topo e fora de área com rolagem própria ou janela aberta.
function podeComecarPuxar({ instalado, rolagemPagina, dentroDeArea }) {
  return Boolean(instalado) && rolagemPagina <= 0 && !dentroDeArea;
}

// Distância mostrada (o dedo "pesa" metade, com teto) e se soltar ali atualiza.
function estadoPuxar(dedo) {
  const d = Math.max(0, dedo);
  return { mostrado: Math.min(d * 0.5, 90), atualiza: d >= LIMIAR_PUXAR };
}

if (typeof module !== "undefined" && module.exports) module.exports = { tipoPelaAssinatura, problemaDaFoto, encaixeQuadrado, mensagemErroEnvio, MAX_FOTO_MB, podeComecarPuxar, estadoPuxar, LIMIAR_PUXAR };

(function () {
  "use strict";
  if (typeof document === "undefined" || window.LicitaPlenaPerfil) return;
  window.LicitaPlenaPerfil = true;

  const estilo = document.createElement("style");
  estilo.textContent = `
    .lp-foto-perfil { width: 100%; height: 100%; border-radius: inherit; object-fit: contain; display: block; background: #fff; }
    .lp-com-foto { padding: 0 !important; overflow: hidden; border-radius: 10px !important; background: #fff !important; border: 1px solid #d0d7e2 !important; }
    .lp-com-foto > :not(.lp-foto-perfil) { display: none !important; }
    .lp-puxar { position: fixed; top: 0; left: 50%; z-index: 1000; width: 40px; height: 40px; margin-left: -20px; border-radius: 50%;
      display: grid; place-items: center; background: var(--surface-raised, #fff); color: var(--action-strong, #1d4ed8);
      box-shadow: 0 4px 14px rgba(0,0,0,.2); transform: translateY(-48px); pointer-events: none; }
    .lp-puxar svg { width: 22px; height: 22px; }
    .lp-puxar.girando svg { animation: lp-girar .8s linear infinite; }
    @keyframes lp-girar { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .lp-puxar.girando svg { animation-duration: 2.4s; } }
    .topo-conta .lp-foto-item { min-height: 40px; padding: 0 12px; border: 1px solid var(--border-default, #d0d7e2); border-radius: 10px;
      background: var(--surface-default, #fff); color: var(--text-primary, #1a2b45); font: 500 14px/20px var(--font-sans, system-ui); cursor: pointer; }
    .lp-foto-mini { width: 36px; height: 36px; flex-shrink: 0; display: inline-grid; place-items: center; padding: 0; border: 1px solid var(--border-default, #d0d7e2);
      border-radius: 10px; background: var(--surface-default, #fff); color: var(--action-strong, #3772F8); cursor: pointer; }
    .lp-foto-mini svg { width: 20px; height: 20px; }
    .lp-foto-mini:focus-visible, .lp-foto-item:focus-visible { outline: 3px solid #22D3EE; outline-offset: 2px; }
    /* No computador o CRM troca a foto pelo quadradinho com a foto (no celular ele vai para o botão da conta). */
    @media (min-width: 769px) { .topo-conta .lp-foto-item { display: none; } }
    @media (max-width: 768px) { .lp-foto-mini { display: none; } }
    .lp-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }`;
  document.head.append(estilo);

  // Sessão salva pelo supabase-js (o cliente da página renova o token e regrava aqui).
  function sessao() {
    try {
      for (const chave of Object.keys(localStorage)) {
        if (!/^sb-.+-auth-token$/.test(chave)) continue;
        const v = JSON.parse(localStorage.getItem(chave) || "null");
        const s = v && (v.access_token ? v : v.currentSession);
        if (s && s.access_token && s.user) return s;
      }
    } catch { /* sem armazenamento */ }
    return null;
  }
  const temSupabase = () => typeof SUPABASE_URL !== "undefined" && typeof SUPABASE_ANON_KEY !== "undefined";
    // Leitura: /object/authenticated/... (bucket privado); envio: /object/...
  const urlFoto = (uid, leitura) => `${SUPABASE_URL}/storage/v1/object/${leitura ? "authenticated/" : ""}avatares/${encodeURIComponent(uid)}.jpg`;
  const chaveFoto = (uid) => `lp-foto-${uid}`;

  // ---------- Foto no botão da conta ----------
  function aplicarFoto(dataUrl) {
    if (dataUrl && !String(dataUrl).startsWith("data:image/jpeg")) return; // só a foto que nós geramos: barra valor plantado no localStorage (ex.: pixel externo)
    for (const botao of document.querySelectorAll("#header-user-btn, #topo-conta-btn, .lp-foto-mini")) {
      let img = botao.querySelector(".lp-foto-perfil");
      if (!dataUrl) { img?.remove(); botao.classList.remove("lp-com-foto"); continue; }
      if (!img) { img = Object.assign(document.createElement("img"), { className: "lp-foto-perfil", alt: "" }); botao.append(img); }
      img.src = dataUrl;
      botao.classList.add("lp-com-foto");
    }
  }

  const paraDataUrl = (blob) => new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = erro; r.readAsDataURL(blob); });

  async function carregarFoto() {
    const s = sessao();
    if (!s || !temSupabase()) return;
    const uid = s.user.id;
    let guardada = null;
    try { guardada = localStorage.getItem(chaveFoto(uid)); } catch { /* segue */ }
    if (guardada) aplicarFoto(guardada);
    // Confere no Storage uma vez por aba (outra pessoa pode ter trocado a foto em outro aparelho).
    try { if (sessionStorage.getItem("lp-foto-conferida") === uid) return; } catch { /* segue */ }
    try {
      const cab = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}` };
      // Lista primeiro (200 com [] quando não há foto): pedir o arquivo inexistente dava 400 vermelho no console.
      const lista = await fetch(`${SUPABASE_URL}/storage/v1/object/list/avatares`, { method: "POST", cache: "no-store",
        headers: { ...cab, "Content-Type": "application/json" }, body: JSON.stringify({ prefix: "", search: `${uid}.jpg`, limit: 1 }) });
      if (!lista.ok) return; // sem como conferir agora: fica a guardada e tenta na próxima aba
      const existe = (await lista.json()).some((o) => o && o.name === `${uid}.jpg`);
      const r = existe ? await fetch(urlFoto(uid, true), { headers: cab, cache: "no-store" }) : { ok: false, status: 404 };
      if (r.ok) {
        const dataUrl = await paraDataUrl(await r.blob());
        aplicarFoto(dataUrl);
        try { localStorage.setItem(chaveFoto(uid), dataUrl); } catch { /* sem espaço: só não guarda */ }
      } else if (r.status === 400 || r.status === 404) {
        aplicarFoto(null);
        try { localStorage.removeItem(chaveFoto(uid)); } catch { /* segue */ }
      }
      try { sessionStorage.setItem("lp-foto-conferida", uid); } catch { /* segue */ }
    } catch { /* sem rede: fica a guardada */ }
  }

  async function preparar(arquivo) {
    // data: e não blob:: o CSP (img-src 'self' data: https:) bloqueia blob: e a imagem nunca abria.
    const url = await paraDataUrl(arquivo);
    return new Promise((ok, erro) => {
      const img = new Image();
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) { erro(new Error("Não deu para ler o tamanho dessa imagem. Escolha outra.")); return; }
        const { lado, dx, dy, dw, dh } = encaixeQuadrado(img.naturalWidth, img.naturalHeight);
        const tela = Object.assign(document.createElement("canvas"), { width: lado, height: lado });
        const c = tela.getContext("2d");
        c.fillStyle = "#ffffff"; // JPEG não tem transparência: a logo de fundo transparente fica sobre branco
        c.fillRect(0, 0, lado, lado);
        c.imageSmoothingQuality = "high";
        c.drawImage(img, dx, dy, dw, dh);
        tela.toBlob((b) => (b ? ok(b) : erro(new Error("Não deu para preparar a foto. Tente outra imagem."))), "image/jpeg", 0.85);
      };
      img.onerror = () => { erro(new Error("O aparelho não conseguiu abrir essa imagem. Escolha um JPG, PNG ou WEBP.")); };
      img.src = url;
    });
  }

  let avisoFoto = null;
  function avisar(texto, erro) {
    if (!avisoFoto) {
      avisoFoto = Object.assign(document.createElement("div"), { role: "status" });
      avisoFoto.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:1000;max-width:calc(100vw - 32px);padding:10px 16px;border-radius:10px;background:#071B70;color:#fff;font:500 14px/20px var(--font-sans,system-ui);box-shadow:0 6px 20px rgba(0,0,0,.25)";
      document.body.append(avisoFoto);
    }
    avisoFoto.textContent = (erro ? "Não salvou: " : "") + texto;
    avisoFoto.setAttribute("role", erro ? "alert" : "status");
    avisoFoto.style.borderLeft = erro ? "4px solid #22D3EE" : "0";
    avisoFoto.hidden = false;
    clearTimeout(avisar.t);
    avisar.t = setTimeout(() => { avisoFoto.hidden = true; }, erro ? 9000 : 4000);
  }

  async function enviarFoto(arquivo) {
    const s = sessao();
    if (!s || !temSupabase()) { avisar("Faça login de novo para trocar a foto.", true); return; }
    let tipo = null;
    try { tipo = tipoPelaAssinatura(new Uint8Array(await arquivo.slice(0, 12).arrayBuffer())); } catch { /* fica null */ }
    const problema = problemaDaFoto({ tamanho: arquivo.size, tipo });
    if (problema) { avisar(problema, true); return; }
    avisar("Enviando a foto…");
    try {
      const jpeg = await preparar(arquivo);
      let r;
      try {
        r = await fetch(urlFoto(s.user.id, false), { method: "POST", body: jpeg,
          headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}`, "Content-Type": "image/jpeg", "x-upsert": "true", "Cache-Control": "no-cache" } });
      } catch { throw new Error("Sem conexão com o servidor. Confira a internet e tente de novo."); }
      if (!r.ok) throw new Error(mensagemErroEnvio(r.status, await r.text().catch(() => "")));
      const dataUrl = await paraDataUrl(jpeg);
      aplicarFoto(dataUrl);
      // As outras telas abertas na casca recebem pelo evento "storage" e trocam a foto na hora.
      try { localStorage.setItem(chaveFoto(s.user.id), dataUrl); } catch { /* segue */ }
      avisar("Foto do perfil atualizada.");
    } catch (e) { avisar(e.message, true); }
  }

  const entrada = Object.assign(document.createElement("input"), { type: "file", accept: "image/jpeg,image/png,image/webp", hidden: true });
  entrada.setAttribute("aria-label", "Escolher foto do perfil");
  entrada.addEventListener("change", () => { const f = entrada.files && entrada.files[0]; entrada.value = ""; if (f) enviarFoto(f); });

  // "Alterar foto" no menu da conta: no Painel, depois do interruptor de avisos; no CRM, junto do nome (vai com ele
  // para o menu da conta no celular).
  function instalarItem() {
    document.body.append(entrada);
    const painel = document.getElementById("header-user-dropdown");
    if (painel && !painel.querySelector(".lp-foto-item")) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "menu-conta-item lp-foto-item", textContent: "📷 Alterar foto" });
      b.addEventListener("click", () => entrada.click());
      const conta = painel.querySelector('[data-acao="conta"]');
      if (conta) conta.after(b); else painel.prepend(b);
    }
    const crm = document.querySelector(".topo-conta");
    if (crm && !crm.querySelector(".lp-foto-item")) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "lp-foto-item", textContent: "📷 Alterar foto" });
      b.addEventListener("click", () => entrada.click());
      crm.append(b);
      const mini = Object.assign(document.createElement("button"), { type: "button", className: "lp-foto-mini", title: "Alterar foto do perfil" });
      mini.setAttribute("aria-label", "Alterar foto do perfil");
      mini.innerHTML = '<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M208,56H180.28L166.65,35.56A8,8,0,0,0,160,32H96a8,8,0,0,0-6.65,3.56L75.71,56H48A24,24,0,0,0,24,80V192a24,24,0,0,0,24,24H208a24,24,0,0,0,24-24V80A24,24,0,0,0,208,56Zm8,136a8,8,0,0,1-8,8H48a8,8,0,0,1-8-8V80a8,8,0,0,1,8-8H80a8,8,0,0,0,6.66-3.56L100.28,48h55.43l13.63,20.44A8,8,0,0,0,176,72h32a8,8,0,0,1,8,8ZM128,88a44,44,0,1,0,44,44A44.05,44.05,0,0,0,128,88Zm0,72a28,28,0,1,1,28-28A28,28,0,0,1,128,160Z"/></svg>';
      mini.addEventListener("click", () => entrada.click());
      crm.prepend(mini);
    }
  }

  // ---------- Puxar para atualizar ----------
  const instalado = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  // Área com rolagem própria (lista do chat, tabela), janela/gaveta aberta ou campo de texto: o gesto é dela.
  function dentroDeArea(alvo) {
    for (let el = alvo; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.matches?.("dialog, [role=dialog], [aria-modal=true], .modal, .modal-ia-fundo, .lp-gaveta-fundo, .topo-conta-menu, #header-user-dropdown, input, textarea, select, [contenteditable]")) return true;
      const cs = window.getComputedStyle(el);
      if ((/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) || (/(auto|scroll)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1)) return true;
    }
    return false;
  }

  function instalarPuxar() {
    if (!instalado()) return;
    const icone = document.createElement("div");
    icone.className = "lp-puxar";
    icone.setAttribute("aria-hidden", "true");
    icone.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>';
    const leitor = Object.assign(document.createElement("div"), { className: "lp-sr", role: "status" });
    document.body.append(icone, leitor);
    let inicio = null, dedo = 0, atualizando = false;
    const desenhar = (px, giro) => { icone.style.transform = `translateY(${px - 48 + 12}px) rotate(${giro}deg)`; };
    document.addEventListener("touchstart", (e) => {
      if (atualizando || e.touches.length !== 1) return;
      const rolagem = window.scrollY || document.documentElement.scrollTop || 0;
      inicio = podeComecarPuxar({ instalado: true, rolagemPagina: rolagem, dentroDeArea: dentroDeArea(e.target) }) ? e.touches[0].clientY : null;
      dedo = 0;
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (inicio === null) return;
      dedo = e.touches[0].clientY - inicio;
      if (dedo <= 0 || window.scrollY > 0) { inicio = null; icone.style.transform = ""; return; }
      const { mostrado, atualiza } = estadoPuxar(dedo);
      desenhar(mostrado, dedo * 2);
      leitor.textContent = atualiza ? "Solte para atualizar" : "";
    }, { passive: true });
    document.addEventListener("touchend", async () => {
      if (inicio === null) return;
      inicio = null;
      if (!estadoPuxar(dedo).atualiza) { icone.style.transform = ""; return; }
      atualizando = true;
      desenhar(56, 0);
      icone.classList.add("girando");
      leitor.textContent = "Atualizando…";
      if (typeof window.LicitaPlenaAtualizar !== "function") { window.location.reload(); return; }
      try { await window.LicitaPlenaAtualizar(); } catch { window.location.reload(); return; }
      icone.classList.remove("girando");
      icone.style.transform = "";
      leitor.textContent = "Atualizado";
      atualizando = false;
    });
    document.addEventListener("touchcancel", () => { inicio = null; icone.style.transform = ""; });
  }

  function iniciar() {
    instalarItem();
    // O botão da conta do CRM nasce no menu-lateral.js e o do Painel já está no HTML.
    carregarFoto();
    window.addEventListener("storage", (ev) => { const s = sessao(); if (s && ev.key === chaveFoto(s.user.id)) aplicarFoto(ev.newValue); });
    instalarPuxar();
  }
  if (document.body) iniciar(); else document.addEventListener("DOMContentLoaded", iniciar);
})();
