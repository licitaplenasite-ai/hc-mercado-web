/* global module, URL */
// Portal onde a disputa acontece (pedido do dono, 19/11): o PNCP traz em cada contratação
// "usuarioNome" (sistema que publicou) e "linkSistemaOrigem" (página do processo nesse sistema).
// Aqui o nome vira o rótulo amigável que o licitante conhece e o link só passa se for http(s).
// Sem DOM nem rede: painel.html, sistema.html (CRM) e a function busca-publica usam este arquivo.
// Variações levantadas numa amostra real de 1.350 contratações (_historico/portais-origem-pncp-20261119.md).
(function (raiz) {
  "use strict";
  const norm = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  // Ordem importa: o primeiro padrão que casar vence.
  const PORTAIS = [
    [/compras\.gov|comprasnet|comprasgov|siasg|cnetmobile/, "Compras.gov.br"],
    [/ecustomize|portal de compras publicas|portaldecompraspublicas/, "Portal de Compras Públicas"],
    [/licitanet/, "Licitanet"],
    [/\bbll\b/, "BLL"],
    [/bolsa nacional de compras|\bbnc\b/, "BNC"],
    [/bbmnet|\bbbm\b/, "BBMNET"],
    [/br ?conectado/, "BR Conectado"],
    [/licitacoes-e\b|licitacoes e bb|banco do brasil/, "Licitações-e (BB)"],
    [/licitar digital/, "Licitar Digital"],
    [/licita ?\+ ?brasil|licita mais brasil/, "Licita+Brasil"],
    [/licitacon/, "LicitaCon (TCE-RS)"],
    [/e-compras\.?am|e-compras am/, "e-Compras AM"],
    [/comprasbr/, "ComprasBR"],
    [/\b1 ?doc\b/, "1Doc"],
  ];

  // Portal citado no TEXTO de um aviso de diário (12/2026: o diário só diz "sessão em www.licitanet.com.br").
  // Mais estrito que PORTAIS (que lê o campo usuarioNome do PNCP): no texto corrido "banco do brasil" ou "bnc"
  // aparecem por outros motivos ("BNCC", conta para pagamento). Vence o portal citado primeiro no texto.
  const PORTAIS_TEXTO = [
    [/licitanet|licita net\b/, "Licitanet"],
    [/bllcompras|bll\.org|\bbll compras\b|bolsa de licitacoes e leiloes|\bb\.l\.l\b/, "BLL"],
    [/bnccompras|bnc\.org|bolsa nacional de compras|plataforma bnc\b|sistema bnc\b|portal bnc\b/, "BNC"],
    [/portaldecompraspublicas|portal de compras publicas/, "Portal de Compras Públicas"],
    [/e-compras\.am|e-compras\s*am\b|compras amazonas/, "e-Compras AM"],
    [/compras\.gov\.br|comprasnet|comprasgov|cnetmobile|compras governamentais|portal de compras do governo federal|\buasg\s*:?\s*\d{5,6}/, "Compras.gov.br"],
    [/licitacoes-e|licitacoes e do banco do brasil/, "Licitações-e (BB)"],
    [/licitardigital|licitar digital/, "Licitar Digital"],
    [/bbmnet|bbm net\b/, "BBMNET"],
    [/1doc\.com\.br/, "1Doc"],
    [/comprasbr\.com|\bcomprasbr\b/, "ComprasBR"],
    [/licitamaisbrasil|licita\s*\+\s*brasil|licita mais brasil/, "Licita+Brasil"],
    // Portais de associação/banco vistos nos diários de 03/12/2026 (AMM-MG e prefeituras do RS).
    [/ammlicita|amm licita/, "AMM Licita"],
    [/pregaobanrisul|pregao banrisul|portal de compras do banrisul/, "Pregão Banrisul"],
  ];
  function portalNoTexto(texto) {
    const n = norm(texto);
    let melhor = null;
    for (const [padrao, nome] of PORTAIS_TEXTO) {
      const m = padrao.exec(n);
      if (m && (!melhor || m.index < melhor.indice)) melhor = { nome, indice: m.index };
    }
    return melhor ? melhor.nome : null;
  }

  // Para onde mandar o licitante quando o aviso não traz o link do processo. busca: página de pesquisa do portal
  // com o número já preenchido (conferida à mão em 03/12/2026); sem busca por link, a página inicial + nota.
  // Licitanet, Licitar Digital, BBMNET, 1Doc, ComprasBR e Licita+Brasil: a pesquisa não aceita filtro pela URL.
  // BLL e BNC: a pesquisa com filtro exige reCAPTCHA; a vitrine pública lista os processos recebendo proposta.
  // Licitações-e e e-Compras AM: pesquisa só por formulário (POST).
  const semAcento = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "");
  const numeroAno = (r) => {
    const n = String(r.numeroCompra || "").split("/")[0].replace(/\D/g, "");
    return n && r.anoCompra ? { n, ano: String(r.anoCompra) } : null;
  };
  // id da compra no Compras.gov = UASG (6) + modalidade (2) + número (5) + ano (4); 05 pregão, 06 dispensa (busca-extra.js).
  function buscaComprasGov(r) {
    const na = numeroAno(r);
    const uasg = String(r.codigoUnidade || r.uasg || "").replace(/\D/g, "");
    const mod = /preg/i.test(semAcento(r.modalidadeNome)) ? "05" : /dispensa/i.test(semAcento(r.modalidadeNome)) ? "06" : null;
    if (!na || !mod || !uasg || uasg.length > 6 || na.n.length > 5) return null;
    return `https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/landing?destino=acompanhamento-compra&compra=${uasg.padStart(6, "0")}${mod}${na.n.padStart(5, "0")}${na.ano}`;
  }
  function buscaPortalCompras(r) {
    const na = numeroAno(r);
    if (!na) return null;
    const p = new URLSearchParams({ processo: `${Number(na.n)}/${na.ano}` });
    if (r.municipio) p.set("orgao", semAcento(r.municipio));
    return `https://www.portaldecompraspublicas.com.br/processos?${p}`;
  }
  const PORTAIS_INFO = {
    Licitanet: { home: "https://www.licitanet.com.br/" },
    BLL: { home: "https://bllcompras.com/Process/ProcessSearchPublic?param1=1" },
    BNC: { home: "https://bnccompras.com/Process/ProcessSearchPublic?param1=1" },
    "Portal de Compras Públicas": { home: "https://www.portaldecompraspublicas.com.br/processos", busca: buscaPortalCompras },
    "Compras.gov.br": { home: "https://www.gov.br/compras/pt-br", busca: buscaComprasGov },
    "Licitações-e (BB)": { home: "https://www.licitacoes-e.com.br/aop/index.jsp" },
    "e-Compras AM": { home: "https://www.e-compras.am.gov.br/publico/" },
    "Licitar Digital": { home: "https://licitardigital.com.br/" },
    BBMNET: { home: "https://bbmnet.com.br/" },
    "1Doc": { home: "https://1doc.com.br/" },
    ComprasBR: { home: "https://comprasbr.com.br/" },
    "Licita+Brasil": { home: "https://licitamaisbrasil.com.br/" },
    "AMM Licita": { home: "https://www.ammlicita.org.br/" },
    "Pregão Banrisul": { home: "https://pregaobanrisul.com.br/" },
  };

  const linkPncpDe = (controle) => {
    const m = /^(\d{14})-\d+-(\d+)\/(\d{4})$/.exec(String(controle || ""));
    return m ? `https://pncp.gov.br/app/editais/${m[1]}/${m[3]}/${Number(m[2])}` : null;
  };

  // Licitação fora do PNCP (diário, portal de órgão): para onde vai "Acessar local da disputa". Ordem (dono, 03/12):
  // link do processo citado/achado > página do PNCP (aviso ligado a uma compra do PNCP) > pesquisa do portal com o
  // número > página inicial do portal com nota > página de origem do registro. Nunca devolve url vazia se o
  // registro tem qualquer link; como: "link" | "pncp" | "busca" | "home" | "origem".
  function destinoDisputa(r) {
    if (!r || typeof r !== "object") return { nome: null, url: null, como: null, nota: null };
    const nome = r.portal || nomePortal(r.usuarioNome) || null;
    const info = r.portal ? PORTAIS_INFO[r.portal] : null;
    const busca = info && info.busca ? info.busca(r) : null;
    const direto = linkDisputa(r.link_disputa) || linkDisputa(r.urlDisputa);
    // "www.licitanet.com.br" citado no aviso é só a página inicial do portal, não o processo: vale como "home".
    const inicial = direto && /^https?:\/\/[^/?#]+\/?$/i.test(direto);
    if (direto && !inicial) return { nome, url: direto, como: "link", nota: null };
    // vinculoRegra >= 2: vínculo feito com todas as conferências de scripts/fontes/disputa.js#casaComPncp.
    const pncp = r.vinculoRegra >= 2 ? linkPncpDe(r.numeroControlePncpVinculado) : null;
    if (pncp) return { nome, url: pncp, como: "pncp", nota: null };
    const na = numeroAno(r);
    const onde = nome ? `no ${nome}` : "no portal";
    // Sem número nem órgão a nota não diz nada ("Procure no BNC pelo órgão."): fica sem nota.
    const procure = na ? `Procure ${onde} pelo número ${na.n}/${na.ano}${r.orgao ? ` – ${r.orgao}` : ""}.` : r.orgao ? `Procure ${onde} pelo órgão ${r.orgao}.` : null;
    if (busca) return { nome, url: busca, como: "busca", nota: procure };
    if (info || inicial) return { nome, url: inicial ? direto : info.home, como: "home", nota: procure };
    const origem = linkDisputa(r.linkSistemaOrigem) || linkDisputa(r.link);
    const ehDiario = /^fonte:(diario-|dou:|qd:)/.test(String(r.numeroControlePNCP || "")) || /^(diario-|dou$|qd$)/.test(String(r.fonteId || ""));
    return { nome, url: origem, como: origem ? "origem" : null, nota: ehDiario && origem ? "O aviso não diz em qual portal é a disputa: confira na publicação do diário." : null };
  }

  function nomePortal(bruto) {
    if (typeof bruto !== "string" || !bruto.trim()) return null;
    const n = norm(bruto);
    for (const [padrao, nome] of PORTAIS) if (padrao.test(n)) return nome;
    return bruto.replace(/\s+/g, " ").trim().slice(0, 80);
  }

  // Link vem do órgão (cadastro livre no PNCP) e vira href: só http(s) com host válido.
  function linkDisputa(url) {
    if (typeof url !== "string" || !url.trim() || url.length > 2000) return null;
    let texto = url.trim();
    // Auditoria 26/12 (L1): 6,6% dos links do PNCP vêm sem esquema ("app2.licitardigital.com.br/pesquisa/22994") e o botão
    // sumia. Só prefixa quando começa por "www." ou o host termina em .br/.com/.net/.org/.gov: "edital.pdf" e
    // "processo.zip" (.zip e .mov são TLDs reais, usados em golpe) não viram link; "javascript:" também não.
    if (!/^https?:\/\//i.test(texto) && /^(www\.[\w-]+(\.[\w-]+)+|[\w-]+(\.[\w-]+)*\.(br|com|net|org|gov))(:\d+)?([/?#]|$)/i.test(texto)) texto = `https://${texto}`;
    try {
      const u = new URL(texto);
      // Guarda: o Compras.gov só abre a compra com id de 17 dígitos (UASG6+modalidade2+número5+ano4). Id de outro
      // tamanho (cadastro malfeito do órgão) devolve null e cai na pesquisa/página inicial válida.
      if (/(^|\.)serpro\.gov\.br$/i.test(u.hostname) && u.searchParams.has("compra") && !/^\d{17}$/.test(u.searchParams.get("compra"))) return null;
      return (u.protocol === "https:" || u.protocol === "http:") && u.hostname ? u.href : null;
    } catch {
      return null;
    }
  }

  // Registro do robô/busca (usuarioNome) ou do detalhe (plataforma); sistema = coluna do CRM.
  function portalDe(r) {
    if (!r || typeof r !== "object") return { nome: null, link: null };
    return { nome: nomePortal(r.usuarioNome || r.plataforma || r.sistema), link: linkDisputa(r.linkSistemaOrigem) };
  }

  // Auditoria 26/12 (L2): ~45% dos editais do PNCP vêm sem linkSistemaOrigem, com " "/"#" ou só a página inicial do
  // portal (o CE manda "http://comprasgovernamentais.gov.br/"). Mesmo caminho de destinoDisputa: link do processo >
  // pesquisa do portal com o número > página inicial com a nota de onde procurar > página do edital no PNCP. Nunca botão morto.
  function destinoPncp(r) {
    const nome = nomePortal(r.usuarioNome || r.plataforma || r.sistema);
    const origem = linkDisputa(r.linkSistemaOrigem);
    const inicial = origem && /^https?:\/\/[^/?#]+\/?$/i.test(origem);
    if (origem && !inicial) return { nome, url: origem, nota: null };
    // Portal conhecido: a home/pesquisa cadastrada aqui vale mais que a home genérica (ou antiga) que o órgão mandou.
    const conhecido = PORTAIS_INFO[nome] ? nome : null;
    const d = destinoDisputa({ ...r, portal: conhecido, link_disputa: conhecido ? null : origem, urlDisputa: null,
      linkSistemaOrigem: null, link: null, vinculoRegra: null, fonteId: null });
    if (d.url) return { nome, url: d.url, nota: d.nota };
    const pncp = linkPncpDe(r.numeroControlePNCP);
    return { nome, url: pncp, nota: pncp ? "O órgão não informou o link do processo: veja os dados da disputa no PNCP." : null };
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Selo + link prontos para os cartões; vazio quando o registro não tem nenhum dos dois.
  // Fora do PNCP (r.fonte) o link segue destinoDisputa; no PNCP, destinoPncp. A nota diz onde procurar quando o link não é do processo.
  function htmlPortal(r) {
    // Aviso de diário (scripts/fontes/disputa.js#aplicarDisputa, regra do dono de 03/12/2026): presencial sem portal
    // mostra o selo "Presencial" com endereço/e-mail; eletrônico sem portal no aviso abre o texto completo do diário
    // (nunca um botão morto).
    if (r && r.fonte && r.forma === "presencial" && !r.portal && !linkDisputa(r.link_disputa)) {
      const onde = [r.localPresencial, r.emailEdital ? `E-mail: ${r.emailEdital}` : null].filter(Boolean).join(" · ");
      return `<div class="portal-origem"><span class="portal-selo">Presencial</span>${onde ? `<span class="portal-nota">${esc(onde)}</span>` : ""}</div>`;
    }
    if (r && r.fonte && r.semPortal) {
      const texto = r.textoDiario ? `<details class="portal-aviso"><summary class="portal-link">Ver aviso completo</summary><p style="white-space:pre-wrap">${esc(r.textoDiario)}</p></details>` : "";
      const link = !texto && linkDisputa(r.link) ? `<a class="portal-link" href="${esc(linkDisputa(r.link))}" target="_blank" rel="noopener noreferrer">Ver aviso completo</a>` : "";
      return `<div class="portal-origem"><span class="portal-selo">Eletrônico — portal não informado no aviso</span>${texto}${link}</div>`;
    }
    const destino = !r || typeof r !== "object" ? null : r.fonte ? destinoDisputa(r) : destinoPncp(r);
    const { nome, link } = destino ? { nome: destino.nome, link: destino.url } : portalDe(r);
    if (!nome && !link) return "";
    const selo = nome ? `<span class="portal-selo">Portal: ${esc(nome)}</span>` : "";
    // Página do PNCP não é a sala da disputa: o rótulo diz o que abre.
    const rotulo = link && /^https?:\/\/([^/]+\.)?pncp\.gov\.br(\/|$)/i.test(link) ? "Ver edital no PNCP" : "Acessar local da disputa";
    const a = link ? `<a class="portal-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer" aria-label="${rotulo} (abre em nova aba)">${rotulo}</a>` : "";
    const nota = destino && destino.nota ? `<span class="portal-nota">${esc(destino.nota)}</span>` : "";
    return `<div class="portal-origem">${selo}${a}${nota}</div>`;
  }

  // Selo das licitações fora do PNCP (scripts/fontes): o id da fonte vem em dado.fonteId ou no prefixo da chave
  // "fonte:<id>:...". Linhas antigas só têm o rótulo genérico em r.fonte; Sistema S traz o próprio nome em r.fonte.
  const ROTULOS_FONTE = { faepi: "FAEPI", faepi_cotacoes: "FAEPI", aadc: "AADC", sebrae: "SEBRAE", bll: "BLL Compras", dou: "Diário Oficial da União", senac_am: "SENAC", senar_am: "SENAR", senar: "SENAR", sest_senat: "SEST SENAT", fiemg: "FIEMG (SESI/SENAI)", firjan: "FIRJAN (SESI/SENAI)", fiesc: "FIESC (SESI/SENAI)", fieb: "FIEB (SESI/SENAI)", sfiec: "FIEC (SESI/SENAI)", fiems: "FIEMS (SESI/SENAI)", petrobras: "Petrobras", cemig: "Cemig", itaipu: "Itaipu", banrisul: "Banrisul", correios: "Correios", tce_ce: "TCE-CE", caixa_imoveis: "Caixa — imóveis", detran_am: "DETRAN-AM" };
  function rotuloFonte(r) {
    if (!r || typeof r !== "object") return null;
    const id = String(r.fonteId || (/^fonte:([^:]+):/.exec(r.numeroControlePNCP || "") || [])[1] || "");
    if (ROTULOS_FONTE[id]) return ROTULOS_FONTE[id];
    if (/^diario-/.test(id) || id === "qd") return "Diário Oficial";
    return r.fonte || null;
  }

  const api = { nomePortal, linkDisputa, portalDe, htmlPortal, rotuloFonte, portalNoTexto, destinoDisputa, linkPncpDe, PORTAIS_INFO };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.PortalOrigem = api;
})(globalThis);
