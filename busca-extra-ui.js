/* global document, window, fetch, URLSearchParams */
// Telas da busca v2 do painel (Encontrar Licitações e Início): sugestão de palavras, "Já tenho o número",
// filtro "sem ninguém participando", Órgãos compradores e a faixa "publicadas hoje / novidades".
// As regras ficam em busca-extra.js (testado); aqui só DOM e consultas ao Supabase (RLS de cliente aprovado).
(function () {
  "use strict";
  const BX = window.BuscaExtra;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];
  const hojeBrasilia = () => new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
  const sb = async () => {
    if (window.__clientePronto) await window.__clientePronto;
    if (!window.__sbClient) throw new Error("Sessão não iniciada.");
    return window.__sbClient;
  };
  const opcoes = (lista) => lista.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  $("op-portal").insertAdjacentHTML("beforeend", opcoes(BX.PORTAIS));
  $("op-orgaos-portal").insertAdjacentHTML("beforeend", opcoes(BX.PORTAIS));
  // Órgãos compradores: vários estados de uma vez (07/12). O <select> do painel é simples; aqui vira o menu de caixas do
  // painel (criarSeletorUfs). Se o painel já entregar o campo pronto (popularSelectsUf), nada é refeito.
  const campoUfOrgaos = $("op-orgaos-uf");
  if (campoUfOrgaos.options.length <= 1) campoUfOrgaos.insertAdjacentHTML("beforeend", opcoes(UFS));
  if (typeof window.criarSeletorUfs === "function" && !campoUfOrgaos._seletorUfs) {
    campoUfOrgaos.multiple = true;
    if (campoUfOrgaos.options[0] && !campoUfOrgaos.options[0].value) campoUfOrgaos.remove(0); // "Escolha": no menu, nenhum marcado já diz isso
    for (const o of campoUfOrgaos.options) o.selected = false;
    campoUfOrgaos.classList.add("select-uf-multiplo");
    window.criarSeletorUfs(campoUfOrgaos);
  }
  // Cada estado custa até 5 leituras de 1.000 licitações: com todos os estados seriam dezenas de milhares de linhas no
  // navegador. shortcut: até 5 estados por vez; para "todos", trocar por uma contagem agrupada no banco.
  const MAX_UFS_ORGAOS = 5;

  // --- Sugestão de palavras enquanto digita ---
  const caixaSug = $("op-sugestoes"), campoPalavras = $("op-palavras");
  campoPalavras.addEventListener("input", () => {
    const sugestoes = BX.sugerirPalavras(campoPalavras.value);
    caixaSug.hidden = !sugestoes.length;
    caixaSug.innerHTML = sugestoes.map((t) => `<button type="button" class="op-sugestao" data-termo="${esc(t)}">${esc(t)}</button>`).join("");
  });
  caixaSug.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-termo]");
    if (!b) return;
    campoPalavras.value = BX.aplicarSugestao(campoPalavras.value, b.dataset.termo);
    caixaSug.hidden = true;
    campoPalavras.focus();
  });

  // --- "Sem ninguém participando": histórico de pregões anteriores (historico_compras/itens/participacoes) ---
  async function sinaisDoHistorico(resultados) {
    const uasgs = [...new Set(resultados.map((r) => String(r.codigoUnidade || "").replace(/^0+/, "")).filter((u) => /^\d{1,8}$/.test(u)))].slice(0, 100);
    if (!uasgs.length) return new Map();
    const { data, error } = await (await sb()).from("historico_compras")
      .select("uasg, historico_itens(situacao_item, valor_estimado, historico_participacoes(valor_lance, valor_negociado))")
      .in("uasg", [...new Set(uasgs.flatMap((u) => [u, u.padStart(6, "0")]))]).limit(300);
    return error ? new Map() : BX.sinaisPorUasg(data);
  }
  async function filtrarSemDisputa(resultados) {
    const caixa = $("op-sem-disputa"), rotulo = $("op-sem-disputa-rotulo");
    let sinais = new Map();
    try { sinais = await sinaisDoHistorico(resultados); } catch { /* sem histórico: o filtro fica escondido */ }
    const comSinal = (r) => BX.temSinal(sinais.get(String(r.codigoUnidade || "").replace(/^0+/, "")));
    const n = resultados.filter(comSinal).length;
    rotulo.hidden = !n && !caixa.checked;
    rotulo.lastChild.textContent = ` Só órgãos com itens desertos, fracassados ou com lance acima do estimado (${n} nesta busca, pelo histórico que já temos)`;
    return caixa.checked ? resultados.filter(comSinal) : resultados;
  }
  $("op-sem-disputa").addEventListener("change", () => $("op-buscar").click());

  // --- Produto ou serviço e valor do item: lê os itens no PNCP (/api/pncp-itens) das primeiras licitações ---
  // shortcut: confere só as 40 primeiras da lista (4 por vez, cache na sessão); o resto fica de fora e a tela avisa.
  const MAX_CONFERIR = 40;
  const cacheItens = new Map();
  async function itensDe(r) {
    const k = r.numeroControlePNCP, partes = BX.partesControle(k);
    if (!partes) return null;
    if (cacheItens.has(k)) return cacheItens.get(k);
    let salvo = null;
    try { salvo = JSON.parse(window.sessionStorage.getItem(`lp-itens-${k}`) || "null"); } catch { /* sem storage */ }
    if (salvo) { cacheItens.set(k, salvo); return salvo; }
    const resp = await (window.fetchComSessao || fetch)(`/api/pncp-itens?${new URLSearchParams({ cnpj: partes.cnpj, ano: String(partes.ano), sequencial: String(partes.sequencial) })}`);
    const j = resp.ok ? await resp.json().catch(() => null) : null;
    if (!j || j.erro || !Array.isArray(j.itens)) return null;
    const enxuto = j.itens.map((i) => ({ materialOuServico: i.materialOuServico, valorUnitarioEstimado: i.valorUnitarioEstimado }));
    cacheItens.set(k, enxuto);
    try { window.sessionStorage.setItem(`lp-itens-${k}`, JSON.stringify(enxuto)); } catch { /* cheio: só a memória */ }
    return enxuto;
  }
  async function filtrarPorItens(resultados, f) {
    const nota = $("op-itens-nota");
    if (!BX.temFiltroDeItem(f)) { if (nota) nota.hidden = true; return resultados; }
    const lote = resultados.slice(0, MAX_CONFERIR), ok = new Array(lote.length).fill(false);
    let falhas = 0, proximo = 0;
    const trabalhar = async () => {
      while (proximo < lote.length) {
        const i = proximo++;
        try { const itens = await itensDe(lote[i]); if (itens) ok[i] = BX.itensConferem(itens, f); else falhas += 1; } catch { falhas += 1; }
      }
    };
    await Promise.all([1, 2, 3, 4].map(trabalhar));
    const saida = lote.filter((_, i) => ok[i]);
    if (nota) {
      nota.hidden = false;
      nota.textContent = `Filtro por item: conferimos os itens das ${lote.length} primeiras licitações da lista no PNCP; ${saida.length} têm item que confere.` +
        (resultados.length > lote.length ? ` As outras ${resultados.length - lote.length} ficaram de fora: refine as palavras para conferir menos.` : "") +
        (falhas ? ` ${falhas} não responderam e ficaram de fora.` : "");
    }
    return saida;
  }

  // --- "Já tenho o número" (UASG ou cidade/órgão + número do pregão) ---
  // Procura na base do robô (só UASG) e, sem achado, na busca ao vivo do PNCP (BX.consultasNumero, da mais precisa
  // à mais larga). O cartão é o mesmo do Encontrar: dali o "Acompanhar" põe o edital no Hoje da empresa escolhida.
  // silencioso: veio da busca livre sem "UASG"/"pregão"; sem achado, volta a dica e a busca comum assume. Devolve se achou.
  async function acharPorNumero(chave, numero, silencioso = false) {
    const status = $("op-numero-status");
    const dica = status.innerHTML;
    const uasg = /^\d{1,6}$/.test(chave) ? chave : "";
    if (!chave || !BX.lerNumero(numero)) { status.textContent = "Confira: informe a UASG (ou a cidade/órgão) e o número no formato 90012/2026."; return false; }
    const id = uasg ? BX.idCompraGov(uasg, $("op-numero-mod").value, numero) : null;
    const link = id ? BX.linkComprasGov(id) : null;
    const linkHtml = (texto) => (link ? ` <a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${texto}</a>.` : "");
    const botao = $("op-numero-buscar");
    botao.disabled = true;
    status.textContent = "Procurando...";
    try {
      let achados = [];
      if (uasg) {
        const cliente = await sb();
        // O robô grava a UASG com zero à esquerda ("070011"); quem digita pode tirar: consulta as duas formas.
        const semZeros = uasg.replace(/^0+/, "");
        const { data } = await cliente.from("oportunidades_abertas").select("dado").in("dado->>codigoUnidade", [...new Set([semZeros, semZeros.padStart(6, "0")])]).limit(200);
        achados = (data || []).map((l) => l.dado).filter((r) => BX.mesmoNumero(r, uasg, numero));
      }
      for (const texto of achados.length ? [] : BX.consultasNumero(chave, numero)) {
        const q = new URLSearchParams({ tipos_documento: "edital", q: texto, status: "todos", ordenacao: "-data", tam_pagina: "50", pagina: "1" });
        const resp = await (window.fetchComSessao || fetch)(`/api/pncp-proxy?url=${encodeURIComponent(`https://pncp.gov.br/api/search?${q}`)}`);
        const dados = resp.ok ? await resp.json().catch(() => null) : null;
        achados = ((dados && dados.items) || []).map(BX.editalDaBusca).filter((r) => BX.mesmoNumero(r, chave, numero))
          .map((r) => ({ ...r, link: r.numeroControlePNCP ? `https://pncp.gov.br/app/editais/${r.numeroControlePNCP.replace(/^(\d{14})-\d+-0*(\d+)\/(\d{4})$/, "$1/$3/$2")}` : null }));
        if (achados.length) break;
      }
      const aviso = link ? `<div class="aviso">Compra ${esc(id)}: <a href="${esc(link)}" target="_blank" rel="noopener noreferrer">abrir "Acompanhar contratação" no Compras.gov.br</a>.</div>` : "";
      if (achados.length && window.__buscaPainel) {
        window.__buscaPainel.renderizar($("op-resultado"), achados, aviso);
        status.textContent = `Achamos ${achados.length === 1 ? "a licitação" : `${achados.length} registros`} desse número. Veja abaixo e clique em "Acompanhar" para levar ao Hoje da empresa.`;
        return true;
      }
      if (silencioso) status.innerHTML = dica;
      else {
        status.innerHTML = "Não achamos esse número nas licitações publicadas no PNCP. Confira a UASG (ou o nome da cidade/órgão) e o número." + linkHtml("Abrir direto no Compras.gov.br");
      }
    } catch {
      status.innerHTML = silencioso ? dica : "Não deu para procurar agora. Tente de novo em instantes." + linkHtml("Abrir direto no Compras.gov.br");
    } finally {
      botao.disabled = false;
    }
    return false;
  }
  $("op-numero-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    void acharPorNumero($("op-numero-uasg").value.trim(), $("op-numero-num").value.trim());
  });
  // Busca livre no campo de palavras-chave ("UASG 257025 pregão 90005/2026", "Tabatinga 026/2026"): painel.html chama
  // antes da busca comum; resolve true só quando achou o edital (sem achado, a busca comum roda normalmente).
  window.__acharNumeroLivre = async (texto) => {
    const livre = BX.lerBuscaLivre(texto);
    if (!livre) return false;
    $("op-numero-uasg").value = livre.chave;
    $("op-numero-num").value = livre.numero;
    if (livre.explicito) $("op-numero").open = true;
    const achou = await acharPorNumero(livre.chave, livre.numero, !livre.explicito);
    if (achou) $("op-numero").open = true;
    return achou;
  };

  // --- Órgãos compradores por UF/portal, com CAPAG (só prefeituras) ---
  let capagBase = null;
  $("op-orgaos-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const ufs = [...campoUfOrgaos.options].filter((o) => o.selected && o.value).map((o) => o.value), portal = $("op-orgaos-portal").value, texto = BX.norm($("op-orgaos-texto").value);
    const status = $("op-orgaos-status"), alvo = $("op-orgaos-resultado");
    if (!ufs.length) { status.textContent = "Marque ao menos um estado."; return; }
    const muitos = ufs.length > MAX_UFS_ORGAOS;
    // O catálogo de órgãos não guarda o portal: com filtro de portal continua valendo a leitura por estado (até 5).
    if (muitos && portal) { status.textContent = `Com filtro de portal, marque até ${MAX_UFS_ORGAOS} estados por vez (você marcou ${ufs.length}).`; return; }
    status.textContent = "Carregando órgãos...";
    try {
      const cliente = await sb();
      capagBase = capagBase || await fetch("data/capag-municipios.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const capag = (g) => (window.Capag ? window.Capag.consultarCapag(capagBase, { orgao: g.orgao, municipio: g.municipio, uf: g.uf, esferaId: g.esferaId }) : null);
      if (muitos) {
        // Mais de 5 estados (ou todos): ler licitação por licitação não cabe (SP sozinho passa de 13 mil). O catálogo de
        // órgãos (listar_orgaos, supabase/orgaos_navegacao.sql) já tem a contagem pronta e aceita a lista de estados.
        const { data, error } = await cliente.rpc("listar_orgaos", { p_uf: ufs.length >= 27 ? null : ufs.join(","), p_so_abertas: true, p_agrupar: false, p_limite: 60, p_termo: texto || null });
        if (error) throw error;
        const itens = (data && data.itens) || [];
        status.textContent = itens.length ? `Os ${itens.length} órgãos com mais licitações abertas ${ufs.length >= 27 ? "no Brasil" : `em ${ufs.length} estados`}${data.total > itens.length ? ` (de ${data.total})` : ""}. Use o nome para achar outro; portal e UASG aparecem ao marcar até ${MAX_UFS_ORGAOS} estados.`
          : "Nenhum órgão com licitação aberta com esse nome nesses estados.";
        alvo.innerHTML = itens.length ? `<div class="tabela-rolavel"><table><tr><th>Órgão</th><th>Município</th><th>Abertas</th><th>CAPAG</th></tr>${itens.map((o) => {
          const c = capag({ orgao: o.nome, municipio: o.municipio, uf: o.uf, esferaId: o.esfera });
          return `<tr><td>${esc(o.nome)}</td><td>${esc([o.municipio, o.uf].filter(Boolean).join("/"))}</td><td>${Number(o.abertas) || 0}</td>
        <td>${c && c.disponivel ? `<span class="badge-modalidade">${esc(c.nota)}</span>` : '<span class="dica-clique">não se aplica</span>'}</td></tr>`; }).join("")}</table></div>` : "";
        return;
      }
      // Uma leitura por estado, em paralelo (no máximo MAX_UFS_ORGAOS): o teto de linhas vale para cada estado, e um
      // estado grande não tira os outros da lista (com .in("uf", ...) numa leitura só, o teto cortaria pelo total).
      const lerEstado = async (uf) => {
        const doEstado = [];
        // shortcut: até 5.000 licitações abertas por UF (5 páginas de 1.000); subir se algum estado passar disso.
        for (let i = 0; i < 5000; i += 1000) {
          const { data, error } = await cliente.from("oportunidades_abertas")
            .select("uf, orgao:dado->>orgao, municipio:dado->>municipio, codigoUnidade:dado->>codigoUnidade, usuarioNome:dado->>usuarioNome, esferaId:dado->>esferaId")
            .eq("uf", uf).order("chave").range(i, i + 999);
          if (error) throw error;
          doEstado.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        return doEstado;
      };
      const linhas = (await Promise.all(ufs.map(lerEstado))).flat();
      const orgaos = BX.agruparOrgaos(linhas, capag)
        .filter((g) => (!portal || g.portais.includes(portal)) && (!texto || BX.norm(g.orgao).includes(texto) || g.uasgs.some((u) => u.includes(texto))));
      status.textContent = `${orgaos.length} órgão(s) com licitação aberta em ${ufs.join(", ")}${portal ? ` no ${portal}` : ""}. Ainda não há dados públicos suficientes para estimar em quantos dias cada órgão paga; por isso mostramos só a CAPAG.`;
      alvo.innerHTML = orgaos.length ? `<div class="tabela-rolavel"><table><tr><th>Órgão</th><th>Município</th><th>UASG</th><th>Portal</th><th>Abertas</th><th>CAPAG</th></tr>${orgaos.slice(0, 200).map((g) => `<tr>
        <td>${esc(g.orgao)}</td><td>${esc(g.municipio)}</td><td>${esc(g.uasgs.join(", ") || "-")}</td><td>${esc(g.portais.join(", ") || "-")}</td><td>${g.abertas}</td>
        <td>${g.capag ? `<span class="badge-modalidade">${esc(g.capag)}</span>` : '<span class="dica-clique">não se aplica</span>'}</td></tr>`).join("")}</table></div>${orgaos.length > 200 ? '<p class="dica-clique">Mostrando os 200 com mais licitações abertas. Use o nome ou a UASG para achar outro.</p>' : ""}` : "";
    } catch {
      status.textContent = "Não foi possível carregar os órgãos agora. Tente de novo.";
    }
  });

  // --- Início: faixa "publicadas hoje" + última novidade ---
  const novidade = (window.__muralNovidades || [])[0];
  if (novidade) $("dash-faixa-novidade").innerHTML = `<span class="mural-tag mural-tag-${esc(novidade.tag)}">Novidade</span> ${esc(novidade.titulo)} <a href="#mural-novidades">ver todas</a>`;
  // Só quando o Dashboard abre (painel.html, carga preguiçosa de 24/11).
  // O card "Novas hoje" do painel conta o mesmo: quem chega em até 1 min reaproveita a consulta (window.__lpPublicadasHoje);
  // erro não fica guardado. Mesma linha em painel.html.
  const contarPublicadasHoje = (cliente, dia) => { const m = window.__lpPublicadasHoje; if (m && m.dia === dia && Date.now() - m.em < 60000) return m.p; const novo = { dia, em: Date.now() }; novo.p = Promise.resolve(cliente.from("oportunidades_abertas").select("chave", { count: "exact", head: true }).eq("publicacao", dia)).then((r) => { if (r && r.error && window.__lpPublicadasHoje === novo) window.__lpPublicadasHoje = null; return r; }, (e) => { if (window.__lpPublicadasHoje === novo) window.__lpPublicadasHoje = null; throw e; }); window.__lpPublicadasHoje = novo; return novo.p; };
  (window.__quandoAbrirSecao || ((_, fn) => fn()))(['dashboard'], () => sb().then((cliente) => contarPublicadasHoje(cliente, hojeBrasilia()))
    .then(({ count, error }) => { if (!error && typeof count === "number") $("dash-faixa-publicadas").textContent = count.toLocaleString("pt-BR"); })
    .catch(() => { /* faixa fica com "–" */ }));

  window.BuscaExtraUI = { filtrarSemDisputa, filtrarPorItens };
})();
