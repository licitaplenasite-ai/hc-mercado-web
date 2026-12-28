/* global document, window, module -- script de navegador (module só no Node, nos testes) */
// "Ler aqui": abre o PDF do edital (ou de outro documento do PNCP) dentro da tela, sem baixar. O arquivo passa pela
// função /api/pncp-baixar com ver=1 (inline, só para PDF, emoldurável só pelo próprio site) e o navegador mostra no
// leitor de PDF dele. Nada é guardado no servidor. Qualquer botão com data-ler-pdf="<link do /api/pncp-baixar>" abre.
// Também: window.LicitaVisualizadorPdf.abrir(link, titulo). Aguarda aprovação do dono (visual).
// Desde 27/12 a função exige login: antes de abrir, pede com o token da sessão (fetchComSessao) um link assinado de
// 5 minutos (&assinar=1) e usa esse link no iframe/aba. Todo <a href="/api/pncp-baixar?..."> da página passa pelo
// mesmo caminho (clique interceptado abaixo). Link assinado em vez de blob: para não abrir blob: na CSP (frame-src).
(function (global) {
  "use strict";
  if (global.LicitaVisualizadorPdf) return;

  // Só o proxy do próprio site (endereço relativo): nada de abrir URL de fora dentro da moldura.
  function linkParaVer(link) {
    const s = String(link || "");
    if (!/^\/api\/pncp-baixar\?/.test(s)) return null;
    return /[?&]ver=1(&|$)/.test(s) ? s : `${s}&ver=1`;
  }
  // Título que já diz outro formato (planilha, zip, Word) não ganha "Ler aqui": esses só baixam.
  const pareceNaoPdf = (titulo) => /\.(zip|rar|7z|docx?|xlsx?|odt|ods|csv|txt)$/i.test(String(titulo || "").trim());

  // Pede ao servidor o link assinado (5 min) com o token da sessão; erro vira mensagem legível.
  async function assinar(link, buscar = global.fetchComSessao || global.fetch) {
    let r, d = {};
    try {
      r = await buscar(`${link}&assinar=1`, { credentials: "same-origin" });
      d = await r.json();
    } catch { /* rede ou resposta sem JSON */ }
    if (r && r.ok && typeof d.link === "string" && /^\/api\/pncp-baixar\?/.test(d.link)) return d.link;
    throw new Error(d.erro || "Não foi possível abrir o arquivo agora. Tente de novo em instantes.");
  }
  // Baixar: aba aberta já no clique (bloqueador de pop-up), igual ao target=_blank de antes; o link vem depois.
  function baixarArquivo(link) {
    const aba = global.open("", "_blank");
    assinar(link).then((l) => { if (aba) aba.location.href = l; else global.location.href = l; }).catch((e) => {
      if (aba) aba.close();
      global.alert(e.message);
    });
  }

  // Auditoria 27/12: o PNCP chama de "Edital" (sem extensão) arquivos que são ZIP; no quadro ficava cinza vazio.
  // HEAD pela própria API (mesmo cabeçalho do GET) diz o tipo antes de mostrar; nome do arquivo já vem com a extensão certa.
  async function tipoDoArquivo(ver, buscar = global.fetch) {
    try {
      const r = await buscar(ver, { method: "HEAD", credentials: "same-origin" });
      if (!r.ok) return { pdf: false, erro: r.status };
      // Só "inline" quando a função confirmou a assinatura %PDF- (o PNCP às vezes rotula ZIP como PDF).
      if (/^inline/i.test(r.headers.get("content-disposition") || "")) return { pdf: true };
      const nome = /filename="?([^";]+)/i.exec(r.headers.get("content-disposition") || "");
      const ext = nome && /\.([a-z0-9]{1,5})$/i.exec(nome[1].trim());
      return { pdf: false, ext: ext ? ext[1].toLowerCase() : null };
    } catch {
      return { pdf: false, erro: 0 };
    }
  }
  function avisoNaoPdf(t) {
    if (t.erro !== undefined) return "Não foi possível abrir o arquivo agora (o PNCP pode estar lento). Tente Baixar em instantes.";
    return t.ext ? `Este arquivo é .${t.ext}, não PDF: use Baixar.` : "Este arquivo não é PDF: use Baixar.";
  }
  // Celular: o leitor de PDF não roda dentro de iframe (Android/iOS mostram quadro vazio); abre em nova aba.
  const ehCelular = () => (global.innerWidth || 1024) < 768 || /Android|iPhone|iPad|iPod/i.test((global.navigator && global.navigator.userAgent) || "");

  let fundo, moldura, tituloEl, baixar, nota, vez = 0;
  function montar() {
    const d = document;
    fundo = d.createElement("div");
    fundo.className = "lp-pdf-fundo";
    fundo.hidden = true;
    fundo.innerHTML = '<div class="lp-pdf-caixa" role="dialog" aria-modal="true" aria-labelledby="lp-pdf-titulo">' +
      '<div class="lp-pdf-topo"><h2 id="lp-pdf-titulo"></h2><a class="lp-pdf-baixar" target="_blank" rel="noopener">Baixar</a>' +
      '<button type="button" class="lp-pdf-fechar" aria-label="Fechar leitura do documento">✕</button></div>' +
      '<iframe class="lp-pdf-moldura" title="Documento"></iframe>' +
      '<p class="lp-pdf-nota" role="status"></p></div>';
    d.body.append(fundo);
    moldura = fundo.querySelector("iframe");
    tituloEl = fundo.querySelector("h2");
    baixar = fundo.querySelector(".lp-pdf-baixar");
    nota = fundo.querySelector(".lp-pdf-nota");
    fundo.querySelector(".lp-pdf-fechar").addEventListener("click", fechar);
    fundo.addEventListener("click", (e) => { if (e.target === fundo) fechar(); });
    d.addEventListener("keydown", (e) => { if (e.key === "Escape" && !fundo.hidden) fechar(); });
    if (!d.querySelector('link[href^="visualizador-pdf.css"]')) d.head.append(Object.assign(d.createElement("link"), { rel: "stylesheet", href: "visualizador-pdf.css" }));
  }
  const NOTA_PDF = "A cópia oficial é a do PNCP. Se o documento não aparecer, use Baixar.";
  function fechar() { vez++; fundo.hidden = true; moldura.src = "about:blank"; }
  function abrir(link, titulo) {
    const ver = linkParaVer(link);
    if (!ver) return false;
    const minha = ++vez;
    // Janela aberta já no clique: depois do await o bloqueador de pop-up barraria.
    const aba = ehCelular() ? global.open("", "_blank") : null;
    // Sem isso a aba fica em branco (preta no tema escuro) durante a conferência.
    try { if (aba) aba.document.write('<meta name="viewport" content="width=device-width"><p style="font:16px sans-serif;padding:24px">Conferindo o arquivo...</p>'); } catch { /* aba de outra origem */ }
    if (!fundo) montar();
    tituloEl.textContent = String(titulo || "Documento").slice(0, 200);
    baixar.href = ver.replace(/&ver=1(?=&|$)/, "");
    moldura.src = "about:blank";
    moldura.hidden = true;
    nota.textContent = "Conferindo o arquivo...";
    fundo.hidden = false;
    fundo.querySelector(".lp-pdf-fechar").focus();
    assinar(ver).then((assinado) => tipoDoArquivo(assinado).then((t) => {
      if (minha !== vez) { if (aba) aba.close(); return; }
      if (t.pdf && aba) { aba.location.href = assinado; fechar(); return; }
      if (aba) aba.close();
      if (!t.pdf) { nota.textContent = avisoNaoPdf(t); return; }
      nota.textContent = NOTA_PDF;
      moldura.hidden = false;
      moldura.src = assinado;
    })).catch((e) => {
      if (aba) aba.close();
      if (minha === vez) nota.textContent = e.message;
    });
    return true;
  }

  global.LicitaVisualizadorPdf = { abrir, baixarArquivo, assinar, linkParaVer, pareceNaoPdf, tipoDoArquivo, avisoNaoPdf };
  if (typeof document !== "undefined") {
    // Clique normal e do meio (auxclick) em link do proxy: sem isso o navegador abriria o link sem token (401).
    const aoClicarLink = (e) => {
      if (e.type === "auxclick" && e.button !== 1) return;
      const a = e.target.closest?.('a[href^="/api/pncp-baixar?"]');
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      baixarArquivo(a.getAttribute("href"));
    };
    document.addEventListener("click", aoClicarLink);
    document.addEventListener("auxclick", aoClicarLink);
    document.addEventListener("click", (e) => {
      const alvo = e.target.closest?.("[data-ler-pdf]");
      if (!alvo) return;
      e.preventDefault();
      e.stopPropagation();
      abrir(alvo.dataset.lerPdf, alvo.dataset.titulo);
    });
  }
  if (typeof module !== "undefined" && module.exports) module.exports = global.LicitaVisualizadorPdf;
})(typeof window !== "undefined" ? window : globalThis);
