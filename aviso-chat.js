/* global module, document, window, localStorage, setTimeout, clearTimeout, setInterval, clearInterval, SUPABASE_URL, SUPABASE_ANON_KEY -- script de navegador (regras puras testadas no Node) */
// Aviso NA HORA de mensagem no chat do pregão (07/12, dono: "o pregoeiro escreveu e eu tenho que ver na hora, com o
// LicitaPlena aberto, no computador e no celular"). Com qualquer tela logada aberta:
//   - faixa fixa no topo "Pregoeiro escreveu no chat — <órgão / nº>: <trecho>", com "Abrir chat" e "Marcar como lida";
//   - um toque de som só quando chega mensagem nova (dono, 07/12: som repetindo "é chato"); nunca ao abrir a tela;
//   - título da aba piscando com o contador.
// De onde vem: robôs e extensão gravam cada mensagem em operacao_monitor_mudancas (tipo chat). Esta tela só LÊ, com o
// cliente supabase do usuário: a RLS (pode_acessar_empresa_operacao) decide o que chega, aqui e no Realtime. Chega por
// Realtime (INSERT; a tabela entra na publicação em supabase/chat_vigia_auto_20261203.sql) e, de reserva, por releitura:
// 20 s com a aba visível se o Realtime caiu, 2 min se está ligado.
// "Lida" e as preferências (som, filtro) ficam no navegador (localStorage), como os outros marcadores de leitura do painel.
// shortcut: lida vale por aparelho (marcar no computador não apaga a faixa do celular); se incomodar, gravar no banco.
// Incluir com <script src="aviso-chat.js" defer></script> depois de avisos-celular.js (a gaveta dele mostra as opções daqui).
(function (global) {
  "use strict";
  const JANELA_MS = 12 * 60 * 60 * 1000; // mensagem mais velha que isso não vira faixa ao abrir a tela
  const RESERVA_MS = 20000, RESERVA_ESCONDIDA_MS = 60000, RESERVA_COM_REALTIME_MS = 120000;
  const MAX_LIDAS = 400;
  const PREFS_PADRAO = Object.freeze({ som: true, soCitou: false, palavras: "" });
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------- regras (puras, testadas em aviso-chat.test.js) ----------
  const textoDoResumo = (r) => { const m = /:\s"([\s\S]*)"$/.exec(r || ""); return m ? m[1] : String(r || ""); };
  const normal = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

  // Linha do banco -> o que a faixa precisa. A chave junta a mesma mensagem lida por duas fontes (robô e extensão), como
  // o chat do processo faz (monitor-processo-ui.js juntarChat): mesmo processo, mesmo minuto, mesmo texto.
  function paraAviso(m) {
    const proc = m.operacao_processos || {};
    const quando = m.ocorrido_em || m.detectado_em || "";
    const t = Date.parse(quando);
    const texto = textoDoResumo(m.resumo);
    return {
      id: String(m.id), processoId: m.processo_id, empresaId: m.empresa_id, texto, quando, detectado: m.detectado_em || quando,
      chave: `${m.processo_id}|${Number.isFinite(t) ? Math.floor(t / 60000) : "sem"}|${normal(texto).slice(0, 120)}`,
      onde: [proc.orgao, proc.numero].filter(Boolean).join(" / ") || String(proc.objeto || "").slice(0, 80) || "Pregão acompanhado",
      pregoeiro: !/^sistema$/i.test(m.detalhe?.autor || ""),
      citaEmpresa: Boolean(m.detalhe?.cita_cnpj || m.detalhe?.cita_empresa),
    };
  }

  // Junta a releitura ao que já está na faixa: sem repetir e sem trazer de volta o que já foi lido.
  // lidoAte ("Marcar todas como lidas"): tudo detectado até esse instante está lido, mesmo o que não coube na faixa.
  function somar(atuais, linhas, lidas, lidoAte = "") {
    const corte = Date.parse(lidoAte) || 0;
    const vistos = new Set(atuais.flatMap((a) => [a.id, a.chave]));
    const novas = [];
    for (const m of linhas || []) {
      if (m.tipo !== "chat" || m.alerta === false) continue;
      const a = paraAviso(m);
      if (corte && (Date.parse(a.detectado) || 0) <= corte) continue;
      if ([a.id, a.chave].some((k) => vistos.has(k) || lidas.has(k))) continue;
      vistos.add(a.id); vistos.add(a.chave);
      novas.push(a);
    }
    const lista = [...atuais, ...novas].sort((a, b) => (Date.parse(b.quando) || 0) - (Date.parse(a.quando) || 0));
    return { lista, novas };
  }
  function marcarLidas(lidas, avisos) {
    return [...new Set([...lidas, ...avisos.flatMap((a) => [a.id, a.chave])])].slice(-MAX_LIDAS);
  }
  const filtrarLidas = (avisos, lidas) => avisos.filter((a) => !lidas.has(a.id) && !lidas.has(a.chave));

  function lerPrefs(bruto) {
    let p = null;
    try { p = JSON.parse(bruto || "null"); } catch { /* dado estragado: padrão */ }
    if (!p || typeof p !== "object") return { ...PREFS_PADRAO };
    return { som: p.som !== false, soCitou: p.soCitou === true, palavras: typeof p.palavras === "string" ? p.palavras.slice(0, 300) : "" };
  }
  // Padrão: toca para toda mensagem. Com o filtro: só a que cita a empresa/CNPJ (os robôs já marcam em detalhe) ou
  // traz uma das palavras-chave. A faixa aparece sempre; o filtro vale só para o som.
  function deveSoar(avisos, prefs) {
    if (!prefs.som || !avisos.length) return false;
    if (!prefs.soCitou) return true;
    const palavras = prefs.palavras.split(/[,;\n]/).map(normal).filter(Boolean);
    return avisos.some((a) => a.citaEmpresa || palavras.some((p) => normal(a.texto).includes(p)));
  }

  function tituloAba(original, n, aceso) {
    if (!n) return original;
    return aceso ? `(${n}) Pregoeiro escreveu no chat` : `(${n}) ${original}`;
  }
  function intervaloReserva(statusCanal, visivel) {
    if (statusCanal === "SUBSCRIBED") return RESERVA_COM_REALTIME_MS;
    return visivel ? RESERVA_MS : RESERVA_ESCONDIDA_MS;
  }
  // Só com ids uuid (vêm do banco, mas viram endereço). processos.html troca para a empresa do link e rola até o chat.
  function linkChat(a) {
    return UUID.test(a.processoId || "") && UUID.test(a.empresaId || "") ? `processos.html?empresa=${a.empresaId}&processo=${a.processoId}&aba=chat` : null;
  }
  // Instante até onde "Marcar todas como lidas" vale: agora ou a mensagem mais nova da faixa, o que for maior
  // (relógio do aparelho atrasado não pode deixar mensagem de fora).
  function corteDeLeitura(avisos, agoraMs) {
    return new Date(Math.max(agoraMs, ...avisos.map((a) => Date.parse(a.detectado) || 0))).toISOString();
  }

  // Tela à vista de fato: aba visível e, dentro da casca /app, o iframe é o ativo (o escondido continua "visible" para
  // o navegador). Só ela abre o canal Realtime e consulta: com as telas pré-carregadas eram ~6 canais por pessoa.
  function telaVisivel({ abaOculta, naCasca, ativaNaCasca }) {
    return !abaOculta && (!naCasca || ativaNaCasca);
  }
  const api = { paraAviso, somar, marcarLidas, filtrarLidas, lerPrefs, deveSoar, tituloAba, intervaloReserva, linkChat, corteDeLeitura, telaVisivel, PREFS_PADRAO, MAX_LIDAS, JANELA_MS };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.LicitaAvisoChat = api;
  if (typeof document === "undefined" || !document.head) return;

  // ---------- tela ----------
  const CHAVE_PREFS = "lp-aviso-chat-prefs", CHAVE_SOM_OK = "lp-aviso-chat-som-ok";
  // Armazenamento cheio ou bloqueado (07/12: "marcar como lidas" não marcava): o valor fica na memória desta página.
  const memoria = new Map();
  const guardado = (k) => { if (memoria.has(k)) return memoria.get(k); try { return localStorage.getItem(k); } catch { return null; } };
  const guardar = (k, v) => { try { localStorage.setItem(k, v); memoria.delete(k); } catch { memoria.set(k, v); } };
  const criar = (tag, props = {}, filhos = []) => { const no = Object.assign(document.createElement(tag), props); no.append(...[].concat(filhos).filter((f) => f != null)); return no; };

  let cliente = null, chaveLidas = "", naoLidas = [], prefs = lerPrefs(guardado(CHAVE_PREFS));
  let statusCanal = null, canal = null, relogioReserva = null, lendo = false, pedeDeNovo = false, desligado = false;
  let faixa = null, relogioTitulo = null, tituloOriginal = "", ctx = null, somBloqueado = false, esperandoSom = false, primeiraLeitura = true;

  const lidasAgora = () => { try { return new Set(JSON.parse(guardado(chaveLidas) || "[]")); } catch { return new Set(); } };

  // Som (dois toques curtos, sem arquivo). O navegador só deixa tocar depois de um toque/clique na página: se estiver
  // preso, a faixa mostra "Ativar som" (uma vez; a escolha fica guardada) e qualquer clique na página destrava.
  function bip() {
    [[880, 0], [1175, 0.22]].forEach(([freq, inicio]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = freq; g.gain.value = 0.16; o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + inicio); o.stop(ctx.currentTime + inicio + 0.18);
    });
  }
  function bloquearSom(v) { if (somBloqueado !== v) { somBloqueado = v; desenhar(); } }
  function tocar() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      ctx = ctx || new Ctx();
      if (ctx.state === "running") { bip(); return; }
      bloquearSom(true);
      if (esperandoSom) return;
      esperandoSom = true;
      ctx.resume().then(() => { esperandoSom = false; bloquearSom(false); bip(); }, () => { esperandoSom = false; });
    } catch { /* aparelho sem som: ficam a faixa e o título */ }
  }
  function destravarSom() {
    if (ctx && ctx.state !== "running") ctx.resume().then(() => bloquearSom(false), () => {});
  }

  function estilo() {
    if (document.getElementById("lp-aviso-chat-css")) return;
    // Paleta do site: marinho, royal e destaque ciano #22D3EE. Acima de menus e modais (o maior z-index do site é 10000).
    document.head.append(criar("style", { id: "lp-aviso-chat-css", textContent: `
#lp-aviso-chat{position:fixed;top:0;left:0;right:0;z-index:2147483000;display:flex;align-items:center;gap:12px;padding:10px 16px;
background:linear-gradient(90deg,#0A1B4F,#12308F);color:#fff;border-bottom:3px solid #22D3EE;box-shadow:0 8px 28px rgba(10,27,79,.38);
font:500 15px/1.35 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;animation:lpac-entra .28s ease-out}
#lp-aviso-chat *{box-sizing:border-box}
.lpac-pulso{flex:none;width:12px;height:12px;border-radius:50%;background:#22D3EE;animation:lpac-pulso 1.2s ease-out infinite}
.lpac-texto{flex:1;min-width:0;margin:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.lpac-texto strong{color:#22D3EE;font-weight:700}
.lpac-mais{flex:none;padding:2px 10px;border-radius:999px;background:rgba(34,211,238,.16);border:1px solid rgba(34,211,238,.55);font-size:13px;white-space:nowrap}
.lpac-acoes{flex:none;display:flex;gap:8px}
.lpac-acoes a,.lpac-acoes button{min-height:40px;padding:8px 16px;border-radius:999px;font:600 14px/1 inherit;font-family:inherit;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}
.lpac-abrir{background:#22D3EE;color:#0A1B4F;border:1px solid #22D3EE}
.lpac-abrir:hover{background:#67E8F9}
.lpac-lida,.lpac-som{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.55)}
.lpac-lida:hover,.lpac-som:hover{border-color:#22D3EE;color:#22D3EE}
#lp-aviso-chat :focus-visible{outline:2px solid #fff;outline-offset:2px}
@keyframes lpac-pulso{0%{box-shadow:0 0 0 0 rgba(34,211,238,.7)}100%{box-shadow:0 0 0 12px rgba(34,211,238,0)}}
@keyframes lpac-entra{from{transform:translateY(-100%)}to{transform:none}}
@media (max-width:640px){#lp-aviso-chat{flex-wrap:wrap;gap:8px 10px;padding:10px 12px;font-size:14px}
.lpac-texto{flex-basis:calc(100% - 22px)}.lpac-acoes{flex:1 1 100%}.lpac-acoes a,.lpac-acoes button{flex:1;min-height:44px;padding:8px 10px}}
@media (prefers-reduced-motion:reduce){#lp-aviso-chat,.lpac-pulso{animation:none}}` }));
  }

  function marcar(avisos, todas = false) {
    if (todas) guardar(`${chaveLidas}:ate`, corteDeLeitura(avisos, Date.now()));
    guardar(chaveLidas, JSON.stringify(marcarLidas([...lidasAgora()], avisos)));
    naoLidas = filtrarLidas(naoLidas, lidasAgora());
    desenhar();
  }

  function piscarTitulo(n) {
    if (!n) {
      if (relogioTitulo !== null) { clearInterval(relogioTitulo); relogioTitulo = null; document.title = tituloOriginal; }
      return;
    }
    if (relogioTitulo !== null) return;
    tituloOriginal = document.title;
    let aceso = false;
    const virar = () => { aceso = !aceso; document.title = tituloAba(tituloOriginal, naoLidas.length, aceso); };
    relogioTitulo = setInterval(virar, 1000);
    virar();
  }

  // Tudo por textContent: o texto vem do portal do órgão.
  function desenhar(novas = []) {
    const n = naoLidas.length;
    const soa = deveSoar(naoLidas, prefs);
    if (deveSoar(novas, prefs)) tocar(); // um toque por chegada; não repete
    piscarTitulo(n);
    if (!n) { faixa?.remove(); faixa = null; return; }
    estilo();
    const a = naoLidas[0];
    const texto = criar("p", { className: "lpac-texto" }, [
      criar("strong", { textContent: a.pregoeiro ? "Pregoeiro escreveu no chat" : "Mensagem no chat do pregão" }), ` — ${a.onde}: ${a.texto.slice(0, 220)}`]);
    const acoes = criar("div", { className: "lpac-acoes" });
    if (soa && somBloqueado && guardado(CHAVE_SOM_OK) !== "1") {
      const som = criar("button", { type: "button", className: "lpac-som", textContent: "🔔 Ativar som" });
      som.addEventListener("click", () => { guardar(CHAVE_SOM_OK, "1"); destravarSom(); desenhar(); });
      acoes.append(som);
    }
    const link = linkChat(a);
    if (link) {
      const abrir = criar("a", { className: "lpac-abrir", href: link, textContent: "Abrir chat" });
      // Abrir conta como lida para as mensagens daquele pregão; as de outro pregão continuam avisando na próxima tela.
      abrir.addEventListener("click", () => marcar(naoLidas.filter((x) => x.processoId === a.processoId)));
      acoes.append(abrir);
    }
    const lida = criar("button", { type: "button", className: "lpac-lida", textContent: n > 1 ? "Marcar todas como lidas" : "Marcar como lida" });
    lida.addEventListener("click", () => marcar(naoLidas, true));
    acoes.append(lida);
    const nova = criar("div", { id: "lp-aviso-chat" }, [criar("span", { className: "lpac-pulso" }), texto,
      n > 1 ? criar("span", { className: "lpac-mais", textContent: `+${n - 1} ${n === 2 ? "mensagem" : "mensagens"}` }) : null, acoes]);
    nova.setAttribute("role", "alert");
    nova.firstChild.setAttribute("aria-hidden", "true");
    if (faixa) { nova.style.animation = "none"; faixa.replaceWith(nova); } else document.body.append(nova);
    faixa = nova;
  }

  const semTabela = (erro) => Boolean(erro) && (erro.code === "42P01" || erro.code === "PGRST205" || erro.status === 404);
  async function ler() {
    if (desligado) return;
    if (lendo) { pedeDeNovo = true; return; }
    lendo = true;
    try {
      const r = await cliente.from("operacao_monitor_mudancas")
        .select("id,processo_id,empresa_id,tipo,alerta,resumo,detalhe,ocorrido_em,detectado_em,operacao_processos(objeto,orgao,numero)")
        .eq("tipo", "chat").eq("alerta", true).gte("detectado_em", new Date(Date.now() - JANELA_MS).toISOString())
        .order("detectado_em", { ascending: false }).limit(50);
      if (semTabela(r.error)) { desligar(); return; } // banco sem o monitor: nada a avisar
      if (!r.error) {
        const { lista, novas } = somar(naoLidas, r.data, lidasAgora(), guardado(`${chaveLidas}:ate`) || "");
        naoLidas = lista;
        // Ao abrir a tela mostra a faixa do que está pendente, sem som: som é só para o que chega depois.
        if (novas.length) desenhar(primeiraLeitura ? [] : novas);
        primeiraLeitura = false;
      }
    } catch { /* sem rede: a próxima volta tenta de novo */ } finally {
      lendo = false;
      if (pedeDeNovo) { pedeDeNovo = false; void ler(); }
    }
  }

  let quadro = null;
  try { quadro = window.frameElement && window.parent.__casca ? window.frameElement : null; } catch { quadro = null; }
  const visivel = () => telaVisivel({ abaOculta: document.visibilityState === "hidden", naCasca: Boolean(quadro), ativaNaCasca: Boolean(quadro && quadro.classList.contains("ativa")) });
  function agendarReserva() {
    clearTimeout(relogioReserva);
    if (desligado || (quadro && !visivel())) return; // escondida na casca: não consulta; volta a ler quando aparecer
    relogioReserva = setTimeout(async () => { await ler(); agendarReserva(); }, intervaloReserva(statusCanal, document.visibilityState !== "hidden"));
  }
  function assinar() {
    if (desligado || !cliente.channel || (quadro && !visivel())) return;
    try {
      const meu = cliente.channel("aviso-chat")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "operacao_monitor_mudancas", filter: "tipo=eq.chat" }, () => { void ler(); })
        .subscribe((status) => {
          if (canal !== meu) return;
          statusCanal = status;
          if (status === "SUBSCRIBED") void ler(); // o que chegou enquanto estava fora do ar
          // Canal fechado de vez não volta sozinho: abre outro em 30 s. Erro e demora o próprio supabase-js tenta de novo.
          if (status === "CLOSED") { canal = null; setTimeout(assinar, 30000); void cliente.removeChannel(meu).catch(() => {}); }
          agendarReserva();
        });
      canal = meu;
    } catch { statusCanal = null; }
  }
  // Escondida na casca: fecha o canal (a tela à vista tem o dela) e para a consulta de reserva; à vista de novo, reabre e lê.
  function pausar() {
    clearTimeout(relogioReserva);
    const c = canal; canal = null; statusCanal = null;
    try { if (c) void cliente.removeChannel(c); } catch { /* já fechado */ }
  }
  function retomar() {
    if (desligado || !cliente) return;
    if (!canal) assinar();
    void ler();
    agendarReserva();
  }
  function desligar() {
    desligado = true;
    clearTimeout(relogioReserva);
    const c = canal; canal = null;
    try { if (c) void cliente.removeChannel(c); } catch { /* já fechado */ }
    naoLidas = []; desenhar();
  }

  // Opções na gaveta "LicitaPlena no celular" (avisos-celular.js), junto das outras preferências de aviso.
  function blocoPreferencias() {
    const salvar = () => { prefs = lerPrefs(JSON.stringify({ som: som.checked, soCitou: soCitou.checked, palavras: palavras.value })); guardar(CHAVE_PREFS, JSON.stringify(prefs)); palavras.disabled = !prefs.soCitou; desenhar(); };
    const som = criar("input", { type: "checkbox", checked: prefs.som });
    const soCitou = criar("input", { type: "checkbox", checked: prefs.soCitou });
    const palavras = criar("input", { type: "text", id: "lp-aviso-chat-palavras", maxLength: 300, value: prefs.palavras, disabled: !prefs.soCitou, placeholder: "ex.: diligência, proposta ajustada, lote 2" });
    const testar = criar("button", { type: "button", textContent: "Testar o som" });
    testar.addEventListener("click", () => { guardar(CHAVE_SOM_OK, "1"); tocar(); }); // o próprio clique libera o som no navegador
    for (const c of [som, soCitou, palavras]) c.addEventListener("change", salvar);
    return criar("div", { className: "lp-cartao" }, [
      criar("h3", { textContent: "Chat do pregão com o LicitaPlena aberto" }),
      criar("p", { className: "lp-dica", textContent: "Quando o pregoeiro escreve, aparece uma faixa no topo de qualquer tela. O som toca uma vez quando a mensagem chega. Vale para este aparelho." }),
      criar("label", { className: "lp-opcao" }, [som, "Tocar som quando o pregoeiro escrever"]),
      criar("label", { className: "lp-opcao" }, [soCitou, "Som só quando a mensagem citar minha empresa, meu CNPJ ou as palavras abaixo"]),
      criar("label", { htmlFor: "lp-aviso-chat-palavras", textContent: "Palavras-chave (separe por vírgula)" }), palavras, testar,
    ]);
  }
  api.blocoPreferencias = blocoPreferencias;
  // A tela "Chat do pregoeiro" (chat-central-ui.js) marcou como lidas nesta mesma aba: a faixa acompanha.
  api.relerLidas = () => { if (!chaveLidas) return; naoLidas = filtrarLidas(naoLidas, lidasAgora()); desenhar(); };

  async function iniciar() {
    if (!global.supabase && !window.__sbClient) return;
    // Pré-carregada e escondida na casca: só começa quando a casca mostrar esta tela.
    if (quadro && !visivel()) {
      window.addEventListener("lp:casca-visivel", function aoMostrar(e) { if (e.detail && e.detail.visivel) { window.removeEventListener("lp:casca-visivel", aoMostrar); void iniciar(); } });
      return;
    }
    try {
      // Painel expõe o cliente dele; nas outras páginas um cliente próprio lê a mesma sessão salva no navegador.
      cliente = window.__sbClient || window.__lpSb || (typeof SUPABASE_URL === "string" ? (window.__lpSb = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)) : null);
      const usuario = (await cliente?.auth.getSession())?.data?.session?.user?.id;
      if (!usuario) return; // página pública ou sessão vencida: a guarda da página cuida do login
      chaveLidas = `lp-aviso-chat-lidas:${usuario}`;
    } catch { return; }
    document.addEventListener("pointerdown", destravarSom, true);
    document.addEventListener("keydown", destravarSom, true);
    document.addEventListener("visibilitychange", () => { if (visivel()) { void ler(); agendarReserva(); } });
    // Outra aba marcou como lida ou mudou as opções: esta acompanha (para de tocar junto).
    window.addEventListener("storage", (e) => {
      if (e.key === chaveLidas || e.key === `${chaveLidas}:ate`) { naoLidas = filtrarLidas(naoLidas, lidasAgora()); desenhar(); }
      if (e.key === CHAVE_PREFS) { prefs = lerPrefs(e.newValue); desenhar(); }
    });
    // Uma leitura só ao abrir (eram duas por tela: esta e a do SUBSCRIBED, ~0,3 s cada). Lê quando o canal liga, sem
    // buraco entre ler e assinar; sem Realtime lê já, e com canal demorado lê em 1,5 s.
    assinar();
    setTimeout(() => { if (primeiraLeitura && !lendo) void ler(); }, canal ? 1500 : 0);
    agendarReserva();
    if (quadro) window.addEventListener("lp:casca-visivel", (e) => { if (e.detail && e.detail.visivel) retomar(); else pausar(); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else void iniciar();
})(typeof globalThis !== "undefined" ? globalThis : this);
