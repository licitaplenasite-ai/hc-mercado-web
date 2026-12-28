// Robô "chat do pregoeiro na nuvem". Lê o chat PÚBLICO da sessão, sem login, para os processos acompanhados no CRM,
// e grava cada mensagem nova do pregoeiro em operacao_monitor_mudancas (tipo "chat", fonte "portal"). Dali o aviso já
// existente leva ao celular (scripts/avisos_celular.js) e ao e-mail (scripts/lembretes_licitacoes.py).
// Estudo: _historico/estudo-monitor-chat-nuvem-20261130.md. Plano do teste: _historico/plano-teste-chat-20261203.md.
//
// Só lê portal em que o chat é público SEM captcha e o robots.txt permite (fonteDoLink + podeLerPeloRobots). Hoje:
// Portal de Compras Públicas (página www; a API compras.api... tem "Disallow: /" e NÃO é chamada). Compras.gov, BLL, BNC
// e Licitações-e exigem token de captcha nas chamadas do chat: ficam com a extensão (computador ligado) ou com o canal
// oficial pago (Integra Compras, Serpro). Nunca resolve, gera nem reaproveita token de captcha; nunca usa senha.
//
// Processo entra no robô de 2 jeitos: (a) está no monitor (PNCP ou Compras.gov) com a sessão na janela; (b) tem o link
// público do PCP em url_origem: o robô cadastra no monitor sozinho, mesmo sem PNCP e sem data da sessão. Sem data, só é
// lido no modo vigia (--vigia), que é ligado à mão para a sessão.
//
// Uso: node scripts/chat_portais.js                  uma rodada, depois de conferir o robots.txt (precisa de SUPABASE_SERVICE_ROLE_KEY)
//      node scripts/chat_portais.js --vigia [min]    modo vigia: a cada 3 min, rodada + avisos no celular + e-mail,
//                                                    até acabar o tempo (padrão 350 min); no fim ou na falha, avisa
//                                                    "parei de vigiar" (celular + e-mail) a quem cadastrou e à equipe
//      node scripts/chat_portais.js --parei "<motivo>"  só manda o aviso "parei de vigiar" (passo de falha do workflow)
//      node scripts/chat_portais.js <link do portal>  só lê e imprime (não grava nada)
// Env obrigatória (rodada): SUPABASE_SERVICE_ROLE_KEY. Opcionais: PAUSA_CHAT_MS (3000, mínimo 2000 entre páginas),
//   LIMITE_MINUTOS_CHAT (4, orçamento da rodada), VIGIA_FALHAS_MAX (5 voltas seguidas sem ler = para e avisa),
//   PYTHON (python, para o e-mail), VAPID_CHAVE_PUBLICA/VAPID_CHAVE_PRIVADA (aviso "parei" no celular), SITE_URL.
// Pré-requisito no banco: supabase/chat_portais_esboco.sql.
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { mudancasDoChat, citaCnpj, referenciaDoProcesso, encerramentoDoVigia } = require("./monitor_processos");

const PAUSA_MS = Math.max(2000, Number(process.env.PAUSA_CHAT_MS ?? 3000)); // cortesia: 1 página a cada 3 s
const POR_LINK_MS = 3 * 60000; // no máximo 1 leitura a cada 3 min do mesmo processo (regra de cortesia com o PCP)
const INTERVALO_VIGIA_MS = 3 * 60000;
const LIMITE_MS = Math.max(1, Number(process.env.LIMITE_MINUTOS_CHAT || 4)) * 60000;
const FALHAS_MAX = Math.max(1, Number(process.env.VIGIA_FALHAS_MAX || 5));
const JANELA_MS = 30 * 60000; // mensagem mais velha que isto, ao ser vista pela 1ª vez, entra sem alerta (histórico)
const LEITURA_MAX_MS = 24 * 3600000; // "desde a última leitura" (mudancasDoPortal) só vale com leitura de até 24 h
const ANTES_MS = 10 * 60000, DEPOIS_MS = 15 * 24 * 3600000; // lê de 10 min antes da sessão até 15 dias depois
const MAX_BYTES = 3 * 1024 * 1024;
// O PCP serve a página pública a navegador; UA de robô arrisca bloqueio. Mesmo UA do monitor (monitor_processos.js).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const PCP = "https://www.portaldecompraspublicas.com.br";
const STATUS_FORA = "perdido,arquivado,contratado";
const SITE_URL = process.env.SITE_URL || "https://licitaplena.com.br";
const PYTHON = process.env.PYTHON || "python";
const iso = (ms) => new Date(ms).toISOString();

// Link -> de onde o robô pode ler. servidor:false = só a extensão (ou canal oficial), com o motivo verificado em 30/11/2026.
function fonteDoLink(link) {
  let u;
  try { u = new URL(String(link || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (h === "www.portaldecompraspublicas.com.br" && /^\/processos\/[A-Z]{2}\/[^/]+\/[^/]+-\d+$/.test(u.pathname)) {
    return { portal: "pcp", servidor: true, link: `https://${h}${u.pathname}` };
  }
  if (h === "cnetmobile.estaleiro.serpro.gov.br") return { portal: "comprasgov", servidor: false, motivo: "hCaptcha em toda chamada pública" };
  if (/(^|\.)(bllcompras\.com|bnccompras\.com)$/.test(h)) return { portal: h.includes("bll") ? "bll" : "bnc", servidor: false, motivo: "reCAPTCHA no botão Mensagens" };
  if (h === "licitacoes-e2.bb.com.br") return { portal: "licitacoes-e", servidor: false, motivo: "Turnstile no histórico de mensagens" };
  if (/(^|\.)compras\.mg\.gov\.br$/.test(h)) return { portal: "compras-mg", servidor: false, motivo: "robots.txt: Disallow: /" };
  return null;
}
const linkLegivel = (url) => { const f = fonteDoLink(url); return f?.servidor ? f.link : null; };

// robots.txt -> o caminho pode ser lido? Regras do grupo "*" (o robô se apresenta como navegador); a regra mais longa
// vence e Allow ganha no empate (RFC 9309). Aceita os curingas "*" e "$".
function podeLerPeloRobots(texto, caminho) {
  const regras = [];
  let grupo = [], noGrupo = false;
  for (const bruta of String(texto || "").split(/\r?\n/)) {
    const linha = bruta.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(linha);
    if (!m) continue;
    const campo = m[1].toLowerCase(), valor = m[2].trim();
    if (campo === "user-agent") {
      if (!noGrupo) grupo = [];
      noGrupo = true;
      grupo.push(valor);
      continue;
    }
    noGrupo = false;
    if ((campo === "allow" || campo === "disallow") && grupo.includes("*") && valor) regras.push({ permite: campo === "allow", valor });
  }
  let melhor = null;
  for (const r of regras) {
    const re = new RegExp(`^${r.valor.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\?\$$/, "$")}`);
    if (!re.test(caminho)) continue;
    if (!melhor || r.valor.length > melhor.valor.length || (r.valor.length === melhor.valor.length && r.permite)) melhor = r;
  }
  return melhor ? melhor.permite : true;
}

// Página pública do PCP (Next.js) -> mensagens do bloco do chat que a própria página traz (50 mais recentes,
// da mais nova para a mais velha). dataHoraFrase vem em horário de Brasília (conferido ao vivo em 30/11/2026).
function lerChatPcp(html) {
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  for (let m; (m = re.exec(String(html || ""))); ) {
    let bloco;
    try { bloco = JSON.parse(m[1]); } catch { continue; }
    if (!bloco.includes('"initialData":{"mensagens"')) continue;
    let dados;
    try { dados = JSON.parse(bloco.slice(bloco.indexOf(":") + 1)); } catch { continue; }
    const d = Array.isArray(dados) ? dados.find((x) => x && typeof x === "object" && !Array.isArray(x) && x.initialData) : null;
    const lista = d?.initialData?.mensagens;
    if (!Array.isArray(lista)) continue;
    return {
      licitacao: Number(d.codigoLicitacao) || null,
      mensagens: lista.filter((x) => x && typeof x.frase === "string" && x.frase.trim()).map((x) => ({
        autor: String(x.apelido || "").trim().slice(0, 40),
        data_hora: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(x.dataHoraFrase || "") ? x.dataHoraFrase : null,
        texto: x.frase.replace(/\s+/g, " ").trim().slice(0, 4000),
      })),
    };
  }
  return null; // estrutura mudou ou página sem chat: quem chama registra erro e não alerta
}

const ehPregoeiro = (m) => /^(pregoeir[oa]|agente de contrata|comiss[aã]o|leiloeir)/i.test(m.autor);
const ehSistema = (m) => /^sistema$/i.test(m.autor);
// Mensagem do sistema só alerta quando muda o rumo do pregão (o resto é "lote aberto/encerrado"). No PCP a negociação
// do pregoeiro chega como "Sistema" com "Motivo: ..." e o prazo como "data limite" (visto ao vivo em 30/11/2026).
const SISTEMA_IMPORTA = /^motivo:|negocia|data limite|prazo|suspen|reabert|retomad|convoca|recurso|aceit|habilit|desclassific|inabilit|anex|adjudic|cancelad|revogad|fracassad|desert/i;

// No PCP o pregoeiro chama a empresa pelo nome. Razão social -> núcleos comparáveis (sem acento): o nome sem a forma
// jurídica e sem palavra genérica nas pontas ("alfa comercio de alimentos") e só as palavras próprias ("alfa alimentos").
const JURIDICO = new Set(["ltda", "me", "epp", "eireli", "sa", "s", "a", "mei", "cia"]);
const GENERICO = new Set(["comercio", "servicos", "industria", "e", "de", "da", "do", "das", "dos"]);
const palavras = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
function nucleosDoNome(razao) {
  const p = palavras(razao);
  while (p.length && JURIDICO.has(p.at(-1))) p.pop();
  const inteiro = p.join(" "), proprias = p.filter((x) => !GENERICO.has(x));
  // Uma palavra própria só ("Comercio e Servicos Silva" -> "silva") casaria com qualquer Silva: exige o nome inteiro.
  if (proprias.length < 2) return proprias.length && inteiro.length >= 5 && inteiro !== proprias[0] ? [inteiro] : [];
  while (GENERICO.has(p.at(-1))) p.pop();
  while (GENERICO.has(p[0])) p.shift();
  return [...new Set([inteiro, p.join(" "), proprias.join(" ")].filter((n) => n.length >= 5))]; // nome curto demais daria alarme falso
}
const citaNome = (texto, nucleos) => {
  const t = ` ${palavras(texto).join(" ")} `;
  return nucleos.some((n) => t.includes(` ${n} `));
};

// Mensagens lidas -> linhas de operacao_monitor_mudancas para UM processo. Mensagem de licitante nunca entra
// (não é do órgão e não precisamos guardar texto de terceiros). Reaproveita o texto e a regra de CNPJ do monitor.
// lidoEm (ms): última leitura com sucesso deste processo (chat_lido_em). Com ela, alerta tudo o que apareceu depois dela
// (com folga de JANELA_MS), mesmo que o vigia tenha ficado parado mais de 30 min: antes a mensagem do período parado
// entrava como histórico, sem aviso (mensagem perdida). Sem ela (1ª leitura) vale só a janela de 30 min.
function mudancasDoPortal(lidas, { link, cnpj = null, empresa = null, agora = Date.now(), lidoEm = NaN }) {
  const doOrgao = (lidas || []).filter((m) => ehPregoeiro(m) || ehSistema(m));
  const nucleos = nucleosDoNome(empresa);
  // Teto: última leitura com mais de 24 h (processo voltando para a janela dias depois) volta à regra de 30 min.
  const desdeLeitura = Number.isFinite(lidoEm) && agora - lidoEm <= LEITURA_MAX_MS;
  const base = doOrgao.map((m) => ({
    chave: crypto.createHash("md5").update(`${link}|${m.data_hora}|${m.autor}|${m.texto}`).digest("hex"),
    numero_item: 0, data_hora: m.data_hora, texto: m.texto, tipo: null, autor: m.autor,
  }));
  return mudancasDoChat(base, cnpj).map((mud, i) => {
    const m = base[i];
    const quando = m.data_hora ? Date.parse(`${m.data_hora}-03:00`) : NaN;
    const recente = Number.isFinite(quando) && (agora - quando <= JANELA_MS || (desdeLeitura && quando >= lidoEm - JANELA_MS));
    const importa = ehPregoeiro(m) || SISTEMA_IMPORTA.test(m.texto) || citaCnpj(m, cnpj);
    const peloNome = !mud.detalhe?.cita_cnpj && citaNome(m.texto, nucleos);
    return { ...mud, fonte: "portal",
      resumo: peloNome ? `O pregoeiro citou a sua empresa (${String(empresa).slice(0, 80)}) no chat: "${m.texto.slice(0, 260)}"` : mud.resumo,
      detalhe: { ...mud.detalhe, autor: m.autor, link, ...(peloNome ? { cita_empresa: true } : {}) },
      // Só o recente alerta, mesmo citando a empresa: na 1ª leitura o histórico inteiro do chat entra como visto,
      // sem tempestade de avisos de mensagens antigas.
      alerta: recente && (Boolean(mud.detalhe?.cita_cnpj) || peloNome || importa) };
  });
}

// Uma página por vez, com pausa, teto de bytes e sem seguir redirecionamento. O mesmo link só é relido depois de
// POR_LINK_MS (o leitor é um só durante todo o vigia). Toda resposta vai ao log com o status: é o que mostra se o
// portal responde a servidor do GitHub (EUA).
function criarLeitor({ fetchImpl = (...a) => fetch(...a), esperar = (ms) => new Promise((r) => setTimeout(r, ms)), agora = Date.now } = {}) {
  let ultimo = null;
  const porUrl = new Map();
  return async (url) => {
    const falta = Math.max(ultimo === null ? 0 : PAUSA_MS - (agora() - ultimo),
      porUrl.has(url) ? POR_LINK_MS - (agora() - porUrl.get(url)) : 0);
    if (falta > 0) await esperar(falta);
    ultimo = agora();
    porUrl.set(url, ultimo);
    const { hostname } = new URL(url);
    let r;
    try {
      r = await fetchImpl(url, { headers: { "User-Agent": UA, Accept: "text/html,application/json,text/plain" }, redirect: "manual", signal: globalThis.AbortSignal.timeout(20000) });
    } catch (erro) {
      console.log(`[chat-portais] ${hostname} sem resposta: ${String(erro?.message || erro).slice(0, 120)}`);
      throw erro;
    }
    // Repositório público: o log do Actions é aberto. Só o domínio e o status, nunca o caminho (link do processo, CNPJ).
    console.log(`[chat-portais] ${hostname} HTTP ${r.status}`);
    if (r.status === 429 || r.status >= 500) throw new Error(`${hostname} HTTP ${r.status} (pausa até a próxima rodada)`);
    if (!r.ok) throw new Error(`${hostname} HTTP ${r.status}`);
    const t = await r.text();
    if (t.length > MAX_BYTES) throw new Error("página grande demais");
    return t;
  };
}

// Processo com o link do PCP colado no CRM entra no monitor mesmo sem PNCP (o monitor só cadastra quem tem PNCP ou
// Compras.gov). Leva a referência do PNCP junto, se houver, para o monitor continuar conferindo o edital.
// Idempotente: quem já está no monitor não é tocado aqui (o link novo é gravado na rodada).
// Sem PNCP, proximo_em vai longe: o monitor do edital não tem o que conferir e a linha não ocupa a fila dele.
// shortcut: se depois colarem o PNCP nesse processo, o monitor não preenche o número (ignora duplicata); apagar a linha resolve.
async function cadastrarLinksPcp(rest, agora = Date.now()) {
  const procs = await (await rest(`operacao_processos?status=not.in.(${STATUS_FORA})&url_origem=like.${encodeURIComponent(`${PCP}/processos/*`)}` +
    "&select=id,organizacao_id,empresa_id,origem_externa_id,url_origem&limit=500")).json();
  const linhas = procs.filter((p) => linkLegivel(p.url_origem)).map((p) => {
    const ref = referenciaDoProcesso(p);
    return { processo_id: p.id, organizacao_id: p.organizacao_id, empresa_id: p.empresa_id,
      numero_controle_pncp: ref?.numero || null, id_compra: ref?.idCompra || null, link_portal: linkLegivel(p.url_origem),
      proximo_em: iso(ref ? agora : agora + 3650 * 86400000) };
  });
  if (linhas.length) {
    await rest("operacao_monitor_processos?on_conflict=processo_id", { method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(linhas) });
  }
  return linhas.length;
}

// Início da sessão = a data mais tarde entre a do PNCP (encerramento_propostas) e a digitada no CRM (data_sessao).
// Na Concorrência o PNCP traz o fim das propostas, dias antes da sessão (TRE-AM: 27/11 no PNCP, sessão em 03/12).
function inicioDaSessao(encerramento, dataSessao) {
  const t = [encerramento, dataSessao].map((d) => Date.parse(d || "")).filter(Number.isFinite);
  return t.length ? Math.max(...t) : NaN;
}

// Processos com a sessão do CRM (data_sessao) na janela: entram no robô mesmo com a data do PNCP fora dela.
async function idsComSessaoNoCrm(rest, ate, desde) {
  return (await (await rest(`operacao_processos?status=not.in.(${STATUS_FORA})&data_sessao=lte.${ate}&data_sessao=gte.${desde}&select=id&limit=500`)).json())
    .map((p) => p.id);
}
// Trecho do filtro "or" do monitor para esses processos ("" se não houver nenhum).
const trechoDosIds = (ids) => (ids.length ? `,processo_id.in.(${ids.join(",")})` : "");

// Linhas do monitor que a rodada lê: sessão (PNCP ou CRM, a mais tarde) na janela; no vigia, também as sem data
// nenhuma (só link do PCP, ou PNCP ainda não conferido pelo monitor).
async function selecionar(rest, inicio, vigia) {
  const ate = encodeURIComponent(iso(inicio + ANTES_MS)), desde = encodeURIComponent(iso(inicio - DEPOIS_MS));
  const filtro = `or=(${vigia ? "encerramento_propostas.is.null," : ""}and(encerramento_propostas.lte.${ate},encerramento_propostas.gte.${desde})` +
    `${trechoDosIds(await idsComSessaoNoCrm(rest, ate, desde))})`;
  // Licitação encerrada (homologada, deserta, fracassada, revogada, anulada) sai do vigia: mesma regra do monitor.
  const candidatos = (await (await rest("operacao_monitor_processos?select=processo_id,organizacao_id,empresa_id,numero_controle_pncp,link_portal," +
    `encerramento_propostas,situacao,chat_lido_em,itens:retrato->itens,itens_completos:retrato->itens_completos&${filtro}&limit=2000`)).json()).filter((l) => !encerramentoDoVigia(l.situacao, l.itens, l.itens_completos !== false));
  if (!candidatos.length) return { monitor: candidatos, procs: [] };
  const procs = await (await rest(`operacao_processos?id=in.(${candidatos.map((l) => l.processo_id).join(",")})&status=not.in.(${STATUS_FORA})` +
    "&select=id,url_origem,criado_por,data_sessao,operacao_empresas!operacao_processos_empresa_id_fkey(cnpj,razao_social)")).json();
  const sessao = new Map(procs.map((p) => [p.id, p.data_sessao]));
  // Sessão do CRM mais tarde que a janela (ainda não começou): fica de fora, mesmo com o PNCP dentro.
  const monitor = candidatos.filter((l) => {
    const t = inicioDaSessao(l.encerramento_propostas, sessao.get(l.processo_id));
    return Number.isNaN(t) || (t <= inicio + ANTES_MS && t >= inicio - DEPOIS_MS); // sem data: o filtro do banco já decidiu
  });
  return { monitor, procs };
}

// Link do portal guardado pela coleta diária do PNCP (oportunidades_abertas); null se o edital não estiver lá.
async function linkDaColeta(rest, numero) {
  const linhas = await (await rest(`oportunidades_abertas?chave=eq.${encodeURIComponent(numero)}&select=link:dado->>linkSistemaOrigem`)).json();
  return linhas[0]?.link || null;
}

// Rodada: processos selecionados -> 1 leitura por link (vários clientes no mesmo pregão = 1 acesso).
async function rodar({ rest = require("./supabase_dados").restFetch, ler = criarLeitor(), agora = Date.now, vigia = false } = {}) {
  const inicio = agora();
  await cadastrarLinksPcp(rest, inicio);
  const { monitor, procs } = await selecionar(rest, inicio, vigia);
  if (!monitor.length) return { links: 0, lidos: 0, novas: 0, falhas: 0, usuarios: [] };
  const porId = new Map(procs.map((p) => [p.id, p]));
  const cnpjDe = (id) => String(porId.get(id)?.operacao_empresas?.cnpj || "").replace(/\D/g, "") || null;
  // Link do portal: o colado no CRM vale mais; senão o linkSistemaOrigem do PNCP, 1 vez por processo. "" = sem link.
  for (const l of monitor.filter((x) => porId.has(x.processo_id))) {
    const doCrm = linkLegivel(porId.get(l.processo_id).url_origem);
    if (doCrm && doCrm !== l.link_portal) {
      l.link_portal = doCrm;
      await marcar(rest, [l], { link_portal: doCrm });
      continue;
    }
    if (l.link_portal != null) continue;
    const p = /^(\d{14})-\d-(\d{6})\/(\d{4})$/.exec(l.numero_controle_pncp || "");
    let link = null;
    if (p) {
      try { link = JSON.parse(await ler(`https://pncp.gov.br/api/consulta/v1/orgaos/${p[1]}/compras/${p[3]}/${Number(p[2])}`)).linkSistemaOrigem || null; } catch {
        // PNCP fora do ar (19/12: 117 voltas seguidas sem resposta ao GitHub): usa o link que o robô de coleta já gravou.
        // Sem .catch um erro do banco derrubava a volta inteira e punha o número do edital no log público.
        link = await linkDaColeta(rest, l.numero_controle_pncp).catch(() => null);
        if (!link) continue;
      }
    }
    l.link_portal = linkLegivel(link) || "";
    await marcar(rest, [l], { link_portal: l.link_portal });
  }
  const porLink = new Map();
  for (const l of monitor) {
    const link = linkLegivel(l.link_portal);
    if (!link || !porId.has(l.processo_id)) continue;
    porLink.set(link, [...(porLink.get(link) || []), l]);
  }
  const usuarios = [...new Set([...porLink.values()].flat().map((l) => porId.get(l.processo_id).criado_por).filter(Boolean))];
  const c = { links: porLink.size, lidos: 0, novas: 0, falhas: 0, usuarios };
  for (const [link, linhas] of porLink) {
    if (agora() - inicio > LIMITE_MS) break;
    try {
      const chat = lerChatPcp(await ler(link));
      if (!chat) throw new Error("chat não encontrado na página (estrutura mudou?)");
      c.lidos += 1;
      const corpo = linhas.flatMap((l) => mudancasDoPortal(chat.mensagens, { link, cnpj: cnpjDe(l.processo_id),
        empresa: porId.get(l.processo_id).operacao_empresas?.razao_social, agora: agora(), lidoEm: Date.parse(l.chat_lido_em || "") })
        .map((m) => ({ organizacao_id: l.organizacao_id, empresa_id: l.empresa_id, processo_id: l.processo_id, chave: m.chave,
          tipo: "chat", resumo: m.resumo.slice(0, 600), detalhe: m.detalhe, fonte: "portal", ocorrido_em: m.ocorrido_em, alerta: m.alerta })));
      if (corpo.length) {
        // Sem aviso repetido: (processo_id, chave) é único; a mesma mensagem lida de novo é ignorada pelo banco e não
        // volta na resposta, então não vira aviso de novo.
        const novas = await (await rest("operacao_monitor_mudancas?on_conflict=processo_id,chave&select=alerta", { method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(corpo) })).json();
        c.novas += novas.filter((m) => m.alerta).length;
      }
      await marcar(rest, linhas, { chat_lido_em: iso(agora()), chat_erro: null });
    } catch (erro) {
      c.falhas += 1;
      await marcar(rest, linhas, { chat_erro: String(erro?.message || erro).slice(0, 300) }).catch(() => {});
    }
  }
  console.log(`[chat-portais] ${JSON.stringify({ ...c, usuarios: usuarios.length })}`);
  return c;
}
const marcar = (rest, linhas, patch) => rest(`operacao_monitor_processos?processo_id=in.(${linhas.map((l) => l.processo_id).join(",")})`,
  { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });

// Modo vigia: uma volta a cada 3 min (de início a início) até acabar o tempo. Volta sem ler nenhum chat (erro, página
// fora do ar, bloqueio) conta como falha; FALHAS_MAX seguidas = para. Sempre termina chamando parar(motivo, usuarios).
async function vigiar({ minutos, rodada, parar, agora = Date.now, esperar = (ms) => new Promise((r) => setTimeout(r, ms)),
  intervaloMs = INTERVALO_VIGIA_MS, falhasMax = FALHAS_MAX }) {
  const fim = agora() + minutos * 60000;
  const usuarios = new Set();
  let voltas = 0, seguidas = 0, ultimoErro = "", motivo = null;
  try {
    while (agora() < fim) {
      const inicio = agora();
      try {
        const c = await rodada();
        (c?.usuarios || []).forEach((u) => usuarios.add(u));
        const leu = !(c?.links > 0 && c.lidos === 0);
        seguidas = leu ? 0 : seguidas + 1;
        if (!leu) ultimoErro = "nenhum chat lido nesta volta";
      } catch (erro) {
        seguidas += 1;
        ultimoErro = String(erro?.message || erro).slice(0, 150);
        console.error(`[vigia] volta falhou: ${ultimoErro}`);
      }
      voltas += 1;
      if (seguidas >= falhasMax) { motivo = `${seguidas} voltas seguidas sem conseguir ler o chat (${ultimoErro})`; break; }
      const proxima = inicio + intervaloMs;
      if (proxima >= fim) break;
      if (proxima > agora()) await esperar(proxima - agora());
    }
    motivo ??= `acabou o tempo do vigia (${minutos} min)`;
  } catch (erro) {
    motivo = `o vigia caiu: ${String(erro?.message || erro).slice(0, 150)}`;
  }
  console.log(`[vigia] PAREI depois de ${voltas} volta(s): ${motivo}`);
  await parar(motivo, [...usuarios]);
  return { voltas, motivo };
}

// "Parei de vigiar": push direto nos aparelhos (sem olhar preferência: é aviso de segurança) e e-mail pelo
// lembretes_licitacoes.py (VIGIA_PAREI_MOTIVO), que também manda à equipe. Nunca lança erro: se lançasse, o processo
// sairia com 1 e o passo de falha do workflow mandaria um segundo "parei".
async function avisarQueParou(motivo, usuarios, { rest = require("./supabase_dados").restFetch, push = require("./web_push").enviarPush,
  exec = execFileSync, env = process.env, buscar = globalThis.fetch } = {}) {
  if (await vigiaSubstituido({ env, buscar })) return console.log("[vigia] substituído por outro vigia: sem aviso de \"parei\".");
  const ids = usuarios.filter((u) => /^[0-9a-f-]{36}$/i.test(u));
  const vapid = { publica: env.VAPID_CHAVE_PUBLICA, privada: env.VAPID_CHAVE_PRIVADA, contato: env.VAPID_CONTATO || "mailto:licitaplena@licitaplena.com.br" };
  if (vapid.publica && vapid.privada && ids.length) {
    try {
      const aparelhos = await (await rest(`avisos_celular_inscricoes?usuario_id=in.(${ids.join(",")})&select=id,usuario_id,endpoint,p256dh,auth`)).json();
      for (const ap of aparelhos) {
        try {
          await push(ap, { titulo: "Parei de vigiar o chat", corpo: `${motivo}. Mensagens do pregoeiro não chegam mais até ligar o vigia de novo.`.slice(0, 240),
            url: `${SITE_URL}/sistema`, tag: "vigia" }, vapid);
        } catch (erro) { console.log(`[vigia] push falhou no aparelho ${ap.id}: ${erro.message}`); }
      }
    } catch (erro) { console.error(`[vigia] aparelhos para o "parei" não lidos: ${erro.message}`); }
  }
  try {
    exec(PYTHON, ["scripts/lembretes_licitacoes.py"], { stdio: "inherit", timeout: 120000,
      env: { ...env, VIGIA_PAREI_MOTIVO: motivo, VIGIA_PAREI_USUARIOS: ids.join(",") } });
  } catch (erro) { console.error(`[vigia] e-mail de "parei" falhou: ${erro.message}`); }
}

// Vigia religado à mão cancela o antigo: o novo já está vigiando, então o "parei" do antigo seria alarme falso.
// Qualquer outra execução do chat-portais.yml ainda não terminada (na fila, esperando ou rodando) conta como substituta.
// shortcut: um disparo de teste (input "compra") também conta como substituto; separar se isso confundir.
const outroVigiaAtivo = (runs, runId) => (runs || []).some((r) => r.status !== "completed" && String(r.id) !== String(runId));

// Fora do GitHub Actions ou com a API fora do ar devolve false: na dúvida, avisa.
async function vigiaSubstituido({ env = process.env, buscar = globalThis.fetch } = {}) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY || !env.GITHUB_RUN_ID) return false;
  try {
    const r = await buscar(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/chat-portais.yml/runs?per_page=20`,
      { headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return outroVigiaAtivo((await r.json()).workflow_runs, env.GITHUB_RUN_ID);
  } catch (erro) {
    console.error(`[vigia] não consegui ver se há outro vigia (${erro.message}): aviso mesmo assim.`);
    return false;
  }
}

// Quem acompanha pregão lido pelo vigia (para o aviso "parei" vindo do passo de falha do workflow).
async function usuariosVigiados(rest, agora = Date.now()) {
  const { monitor, procs } = await selecionar(rest, agora, true);
  const porId = new Map(procs.map((p) => [p.id, p]));
  return [...new Set(monitor.filter((l) => porId.has(l.processo_id) && (linkLegivel(l.link_portal) || linkLegivel(porId.get(l.processo_id).url_origem)))
    .map((l) => porId.get(l.processo_id).criado_por).filter(Boolean))];
}

// O robots.txt do PCP é lido uma vez no começo do vigia; o status vai ao log (teste "o PCP responde aos EUA?").
async function conferirRobots(ler) {
  const texto = await ler(`${PCP}/robots.txt`).catch((erro) => {
    if (/HTTP 4\d\d/.test(erro.message) && !/HTTP 429/.test(erro.message)) return ""; // sem robots.txt = liberado
    throw new Error(`não consegui ler o robots.txt do PCP (${erro.message})`);
  });
  if (!podeLerPeloRobots(texto, "/processos/UF/orgao/processo-1")) throw new Error("o robots.txt do PCP passou a proibir /processos");
}

const executarAvisos = () => {
  for (const [cmd, args, extra] of [["node", ["scripts/avisos_celular.js"], {}], [PYTHON, ["scripts/lembretes_licitacoes.py"], { LEMBRETES_SO_MUDANCAS: "1" }]]) {
    try { execFileSync(cmd, args, { stdio: "inherit", timeout: 90000, env: { ...process.env, ...extra } }); } catch (erro) { console.error(`[vigia] ${args[0]} falhou: ${erro.message}`); }
  }
};

if (require.main === module) {
  const [arg, valor] = process.argv.slice(2);
  let tarefa;
  if (arg === "--vigia") {
    const minutos = Math.min(350, Math.max(1, Number(valor) || 350)); // job do GitHub tem 6 h; sobra para o aviso final
    const ler = criarLeitor();
    // Sem derrubar nada: boletim e chat não dependem um do outro (roda também quando o portal do chat está fora).
    const boletimEmDia = () => require("./boletim_pontual").garantirBoletim().catch((e) => console.error(`[boletim-pontual] ${String(e?.message || e).slice(0, 150)}`));
    tarefa = (async () => {
      await boletimEmDia();
      let robots = null;
      try { await conferirRobots(ler); } catch (erro) { robots = erro.message; }
      if (robots) return avisarQueParou(robots, await usuariosVigiados(require("./supabase_dados").restFetch).catch(() => []));
      return vigiar({ minutos, parar: avisarQueParou, rodada: async () => {
        await boletimEmDia();
        const c = await rodar({ ler, vigia: true });
        executarAvisos();
        return c;
      } });
    })();
  } else if (arg === "--parei") {
    tarefa = (async () => avisarQueParou(String(valor || "o vigia parou sem dizer o motivo").slice(0, 300),
      await usuariosVigiados(require("./supabase_dados").restFetch).catch(() => [])))();
  } else if (arg) {
    tarefa = (async () => {
      const f = fonteDoLink(arg);
      if (!f?.servidor) return console.log(f ? `Sem leitura pelo servidor (${f.portal}): ${f.motivo}.` : "Portal não suportado.");
      const chat = lerChatPcp(await criarLeitor()(f.link));
      console.log(JSON.stringify(chat?.mensagens.filter((m) => ehPregoeiro(m) || ehSistema(m)).slice(0, 10) ?? "chat não encontrado", null, 2));
    })();
  } else {
    tarefa = (async () => { const ler = criarLeitor(); await conferirRobots(ler); return rodar({ ler }); })();
  }
  tarefa.catch((e) => { console.error(`[chat-portais] ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { inicioDaSessao, idsComSessaoNoCrm, trechoDosIds, selecionar, linkLegivel, fonteDoLink, podeLerPeloRobots, lerChatPcp, mudancasDoPortal, nucleosDoNome, citaNome, criarLeitor, cadastrarLinksPcp, rodar, vigiar,
  avisarQueParou, outroVigiaAtivo, vigiaSubstituido, executarAvisos, SISTEMA_IMPORTA, JANELA_MS };
