// Chat do pregoeiro lido pela EXTENSÃO nas outras plataformas (extensao-leitura/chat-plataformas.mjs): BLL, BNC,
// Licitações-e, Licitanet, Licitar Digital, BBMNET, Compras RJ/MG, BEC SP, e-Compras AM, Petronect. A extensão lê a
// aba que o próprio usuário abriu e manda só as mensagens novas do órgão; aqui elas viram linhas de
// operacao_monitor_mudancas (tipo "chat", fonte "extensao") dos processos DO USUÁRIO que têm esse link colado no CRM.
// Compras.gov (07/12): plataforma "comprasgov", link = página da compra (?compra=<17 dígitos>); o processo é achado
// pela compra (operacao_monitor_processos.id_compra ou link do CRM com esse compra=), não pelo link exato.
// O aviso sai NA HORA, daqui mesmo (_aviso_chat.js: push e e-mail); os robôs (scripts/avisos_celular.js e
// scripts/lembretes_licitacoes.py) seguem como rede de segurança, com a mesma reserva (sem aviso repetido).
//   POST {plataforma, link, mensagens:[{autor, data_hora, texto}]} -> {ok, processos, novas[, avisos:{push, email}]}
//   (avisos só vem quando o aviso foi esperado na resposta; no Cloudflare ele segue ao fundo)
// Por que não /api/pregao-gravado: aquela base é a compartilhada do Compras.gov (id de 17 dígitos); esta mensagem é
// do processo do cliente e fica só na organização dele (RLS de operacao_monitor_mudancas).
// Rota registrada em functions/api/[nome].js ("chat-extensao").
const crypto = require("node:crypto");
const { cabecalhosPadrao, exigirUsuarioAprovado, verificarLimiteDiario, limitarContaPorMinuto } = require("./_auth");
const { semCpf } = require("./_cpf");
const { avisarNaHora } = require("./_aviso_chat");

const SUPABASE_URL = "https://lsqjamqvmrcyrvowndiu.supabase.co";
const LIMITE_DIARIO = 3000; // cada lote de mensagens novas = 1 chamada; uma sessão agitada dá dezenas por hora
const MAX_MENSAGENS = 100;
const MAX_CORPO = 300_000;
const JANELA_MS = 30 * 60000; // mais velha que isto entra sem alerta (mesma regra da extensão e do robô da nuvem)
// Hosts oficiais por plataforma: cópia de PLATAFORMAS (extensao-leitura/chat-plataformas.mjs); o teste garante igualdade.
const HOSTS = {
  bll: ["bllcompras.com", "www.bllcompras.com"], bnc: ["bnccompras.com", "www.bnccompras.com"],
  "licitacoes-e": ["licitacoes-e2.bb.com.br", "www.licitacoes-e.com.br"], licitanet: ["licitanet.com.br", "www.licitanet.com.br"],
  "licitar-digital": ["app2.licitardigital.com.br", "app2.ammlicita.org.br"], bbmnet: ["bbmnet.com.br", "www.bbmnet.com.br"],
  "compras-rj": ["www.compras.rj.gov.br"], "compras-mg": ["compras.mg.gov.br", "www.compras.mg.gov.br"], "bec-sp": ["www.bec.sp.gov.br"],
  "e-compras-am": ["e-compras.am.gov.br", "www.e-compras.am.gov.br"], petronect: ["www.petronect.com.br"],
};
const HOST_COMPRASGOV = "cnetmobile.estaleiro.serpro.gov.br";
// Mesmo endereço que o robô do Serpro grava em detalhe.link (scripts/chat_comprasgov_serpro.js, ACOMPANHAR).
const ACOMPANHAR = `https://${HOST_COMPRASGOV}/comprasnet-web/public/compras/acompanhamento-compra?compra=`;
const REPETIDA_HORAS = 6;
const MESMA_HORA_MS = 2 * 60000; // relógio do portal x o do robô: até 2 min de diferença ainda é a mesma mensagem
const STATUS_FORA = "perdido,arquivado,contratado";
const PAPEL = /^(pregoeir[oa]|agente de contrata|presidente da comiss|comiss[aã]o|equipe de apoio|leiloeir|autoridade competente|comprador|sistema)/i;
// Mesma regra do robô da nuvem (scripts/chat_portais.js, SISTEMA_IMPORTA): "Sistema" só alerta quando muda o rumo.
const SISTEMA_IMPORTA = /^motivo:|negocia|data limite|prazo|suspen|reabert|retomad|convoca|recurso|aceit|habilit|desclassific|inabilit|anex|adjudic|cancelad|revogad|fracassad|desert/i;

// Link da aba -> forma comparável (origem + caminho + busca, sem fragmento) se for de host oficial da plataforma.
function linkNormal(plataforma, link) {
  let u;
  try { u = new URL(String(link || "")); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || !HOSTS[plataforma]?.includes(u.hostname)) return null;
  return `${u.origin}${u.pathname}${u.search}`.slice(0, 500);
}

// Compras.gov: só https no host oficial, com compra=<17 dígitos>. Devolve o id da compra ou null.
function compraDoLink(link) {
  let u;
  try { u = new URL(String(link || "")); } catch { return null; }
  const c = u.searchParams.getAll("compra");
  return u.protocol === "https:" && !u.username && !u.password && u.hostname === HOST_COMPRASGOV && c.length === 1 && /^\d{17}$/.test(c[0]) ? c[0] : null;
}

function validar(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return { erro: "Pedido inválido." };
  const comprasgov = d.plataforma === "comprasgov";
  if (!comprasgov && !Object.hasOwn(HOSTS, d.plataforma)) return { erro: "Plataforma não suportada." };
  const idCompra = comprasgov ? compraDoLink(d.link) : null;
  const link = comprasgov ? idCompra && ACOMPANHAR + idCompra : linkNormal(d.plataforma, d.link);
  if (!link) return { erro: "O link não é de um site oficial da plataforma." };
  if (!Array.isArray(d.mensagens) || !d.mensagens.length || d.mensagens.length > MAX_MENSAGENS) return { erro: `Envie de 1 a ${MAX_MENSAGENS} mensagens.` };
  const mensagens = [];
  for (const m of d.mensagens) {
    const autor = typeof m?.autor === "string" ? m.autor.replace(/\s+/g, " ").trim().slice(0, 40) : "";
    const texto = typeof m?.texto === "string" ? semCpf(m.texto.replace(/\s+/g, " ").trim()).slice(0, 4000) : "";
    const dataHora = typeof m?.data_hora === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(m.data_hora) && !Number.isNaN(Date.parse(`${m.data_hora}-03:00`)) ? m.data_hora : null;
    if (!texto || !dataHora) return { erro: "Mensagem sem texto ou com data/hora inválida." };
    if (!PAPEL.test(autor)) continue; // licitante (ou desconhecido) não é guardado: não é do órgão
    mensagens.push({ autor, data_hora: dataHora, texto });
  }
  return { dados: { plataforma: d.plataforma, link, mensagens, ...(idCompra ? { idCompra } : {}) } };
}

// Mensagens -> linhas de operacao_monitor_mudancas para um processo. Chave estável = sem aviso repetido.
// naHora (Compras.gov): marca a linha para os robôs que leem o mesmo chat por outro caminho não avisarem de novo
// (semAvisoRepetido em scripts/monitor_processos.js).
function mudancas(mensagens, { processo, link, agora = Date.now(), naHora = false }) {
  const cnpj = String(processo.operacao_empresas?.cnpj || "").replace(/\D/g, "");
  return mensagens.map((m) => {
    const quando = Date.parse(`${m.data_hora}-03:00`);
    const citaCnpj = cnpj.length === 14 && m.texto.replace(/[.\-/]/g, "").includes(cnpj);
    const importa = !/^sistema$/i.test(m.autor) || SISTEMA_IMPORTA.test(m.texto) || citaCnpj;
    return { organizacao_id: processo.organizacao_id, empresa_id: processo.empresa_id, processo_id: processo.id,
      chave: crypto.createHash("md5").update(`${link}|${m.data_hora}|${m.autor}|${m.texto}`).digest("hex"), tipo: "chat",
      resumo: `${m.autor} no chat: "${m.texto.slice(0, 500)}"`.slice(0, 600),
      detalhe: { autor: m.autor, link, ...(citaCnpj ? { cita_cnpj: true } : {}), ...(naHora ? { na_hora: true } : {}) }, fonte: "extensao",
      ocorrido_em: new Date(quando).toISOString(), alerta: importa && agora - quando <= JANELA_MS };
  });
}

async function rest(caminho, opcoes = {}) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...opcoes, signal: globalThis.AbortSignal.timeout(15000),
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...(opcoes.headers || {}) } });
  if (!r.ok) throw new Error(`Supabase ${caminho.split("?")[0]} HTTP ${r.status}`);
  const texto = await r.text(); // DELETE e PATCH com return=minimal voltam sem corpo
  return texto ? JSON.parse(texto) : null;
}

// Processos do usuário com esse link: só nas organizações em que ele é membro (e na empresa dele, se o papel for
// restrito a uma empresa). Papel "leitura" não grava nem dispara aviso: o filtro vai na consulta e é repetido aqui. shortcut: casa o link exato (origem+caminho+busca); link com parâmetro de sessão diferente
// não casa — se acontecer nas plataformas, normalizar por plataforma.
async function processosDoUsuario(userId, link, ler = rest) {
  const membros = (await ler(`operacao_membros?usuario_id=eq.${encodeURIComponent(userId)}&papel=neq.leitura&select=organizacao_id,empresa_id,papel`))
    .filter((m) => m.papel !== "leitura");
  if (!membros.length) return [];
  const orgs = [...new Set(membros.map((m) => m.organizacao_id))];
  const prefixo = link.split("?")[0];
  const procs = await ler(`operacao_processos?organizacao_id=in.(${orgs.join(",")})&status=not.in.(${STATUS_FORA})` +
    `&url_origem=like.${encodeURIComponent(`${prefixo}*`)}&select=id,organizacao_id,empresa_id,url_origem,operacao_empresas!operacao_processos_empresa_id_fkey(cnpj)&limit=50`);
  return procs.filter((p) => {
    let u;
    try { u = new URL(String(p.url_origem || "").trim()); } catch { return false; }
    return `${u.origin}${u.pathname}${u.search}` === link
      && membros.some((m) => m.organizacao_id === p.organizacao_id && (!m.empresa_id || m.empresa_id === p.empresa_id));
  });
}

// Link do CRM é desta compra? compra=<id> exato (sem dígito a mais) em página https do governo. Não exige o host da
// sala: o cliente cola o link de qualquer página do Compras.gov (mesma leitura de idCompraDoLink nos robôs).
function linkDaCompra(link, idCompra) {
  let u;
  try { u = new URL(String(link || "").trim()); } catch { return false; }
  return u.protocol === "https:" && /(^|\.)gov\.br$/.test(u.hostname) && u.searchParams.get("compra") === idCompra;
}

// Compras.gov: processos do usuário ligados a esta compra, pelo monitor (id_compra) ou pelo link colado no CRM.
// Mesmas travas de processosDoUsuario: só organizações do usuário, empresa do papel e nunca papel "leitura".
async function processosDaCompra(userId, idCompra, ler = rest) {
  const membros = (await ler(`operacao_membros?usuario_id=eq.${encodeURIComponent(userId)}&papel=neq.leitura&select=organizacao_id,empresa_id,papel`))
    .filter((m) => m.papel !== "leitura");
  if (!membros.length) return [];
  const orgs = [...new Set(membros.map((m) => m.organizacao_id))].join(",");
  const ids = (await ler(`operacao_monitor_processos?id_compra=eq.${idCompra}&organizacao_id=in.(${orgs})&select=processo_id&limit=50`)).map((l) => l.processo_id);
  const procs = await ler(`operacao_processos?organizacao_id=in.(${orgs})&status=not.in.(${STATUS_FORA})` +
    `&or=(${ids.length ? `id.in.(${ids.join(",")}),` : ""}url_origem.like.*compra%3D${idCompra}*)` +
    "&select=id,organizacao_id,empresa_id,url_origem,operacao_empresas!operacao_processos_empresa_id_fkey(cnpj)&limit=50");
  return procs.filter((p) => (ids.includes(p.id) || linkDaCompra(p.url_origem, idCompra)) && membros.some((m) => m.organizacao_id === p.organizacao_id && (!m.empresa_id || m.empresa_id === p.empresa_id)));
}

// Compras.gov: mensagem que o robô do Serpro ou o monitor já gravou para o processo não entra de novo: 1 mensagem =
// 1 aviso. É a mesma quando o horário bate (até 2 min) e o texto é igual: inteiro se tem até 120 caracteres, senão os
// 120 primeiros. Linha do robô sem horário não segura nada (repetir é melhor que perder).
// Não é atômico: se o robô e a extensão gravarem a mesma mensagem no mesmo instante, as duas consultas passam e saem
// dois avisos. shortcut: aceito porque o robô roda a cada 3 min e a extensão em segundos; para fechar de vez, a chave
// das duas fontes teria de ser a mesma (mudança de formato nos robôs).
async function semRepetidas(mensagens, processoId, ler = rest, agora = Date.now()) {
  const desde = new Date(agora - REPETIDA_HORAS * 3600000).toISOString();
  const ja = await ler(`operacao_monitor_mudancas?processo_id=eq.${processoId}&tipo=eq.chat&detectado_em=gte.${desde}&select=resumo,chave,ocorrido_em&limit=500`);
  // Só linhas dos robôs (chave "sp:" do Serpro ou "chat|" do monitor); as desta função o banco já barra pela chave.
  const dosRobos = (ja || []).filter((j) => /^(sp:|chat\|)/.test(j.chave || ""));
  return mensagens.filter((m) => {
    const trecho = m.texto.length <= 120 ? `"${m.texto}"` : `"${m.texto.slice(0, 120)}`;
    const quando = Date.parse(`${m.data_hora}-03:00`);
    return !dosRobos.some((j) => Math.abs(Date.parse(j.ocorrido_em) - quando) <= MESMA_HORA_MS && String(j.resumo || "").includes(trecho));
  });
}

exports.handler = async (event, contexto) => {
  const headers = { ...cabecalhosPadrao(event), "Cache-Control": "no-store" };
  const responder = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
  if (event.httpMethod === "OPTIONS") return responder(204, {});
  if (event.httpMethod !== "POST") return responder(405, { erro: "Método não permitido." });
  const auth = await exigirUsuarioAprovado(event);
  if (!auth.ok) return responder(auth.status, { erro: auth.erro });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return responder(503, { erro: "Não foi possível concluir agora. Tente de novo em instantes." });
  if (String(event.body || "").length > MAX_CORPO) return responder(413, { erro: "Pedido grande demais." });
  let corpo;
  try { corpo = JSON.parse(event.body || ""); } catch { return responder(400, { erro: "JSON inválido." }); }
  const v = validar(corpo);
  if (v.erro) return responder(400, { erro: v.erro });
  try {
    // Cada chamada pode virar e-mail e push para outra pessoa (quem cadastrou o processo): teto por minuto além do diário.
    const ritmo = await limitarContaPorMinuto(auth.userId, "chat-extensao");
    if (!ritmo.ok) return responder(ritmo.status, { erro: ritmo.erro });
    const cota = await verificarLimiteDiario(auth.userId, "chat-extensao", LIMITE_DIARIO);
    if (!cota.ok) return responder(cota.status, { erro: cota.erro });
    const { idCompra, link, mensagens } = v.dados;
    const procs = idCompra ? await processosDaCompra(auth.userId, idCompra) : await processosDoUsuario(auth.userId, link);
    const linhas = [];
    for (const p of procs.slice(0, 5)) {
      linhas.push(...mudancas(idCompra ? await semRepetidas(mensagens, p.id) : mensagens, { processo: p, link, naHora: Boolean(idCompra) }));
    }
    if (!linhas.length) return responder(200, { ok: true, processos: procs.length, novas: 0 });
    // Representação = só as linhas realmente novas: mensagem reenviada pela extensão não volta e não avisa de novo.
    const novas = (await rest("operacao_monitor_mudancas?on_conflict=processo_id,chave&select=id,processo_id,resumo,detalhe,alerta", { method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(linhas) })).filter((m) => m.alerta);
    // Aviso na hora; se falhar, a mensagem já está gravada e o robô avisa na próxima volta.
    const aviso = novas.length ? avisarNaHora(novas, { rest }).catch((e) => { console.error("chat-extensao aviso:", e.message); return { push: 0, email: 0 }; }) : null;
    // Cloudflare: responde já e o aviso termina ao fundo (waitUntil). Esperar na resposta deixava o aviso morrer entre a
    // reserva e o envio quando a extensão ou a rede cortava a requisição. Sem waitUntil (Netlify, teste), espera como antes.
    if (aviso && typeof contexto?.waitUntil === "function") {
      contexto.waitUntil(aviso);
      return responder(200, { ok: true, processos: procs.length, novas: novas.length });
    }
    return responder(200, { ok: true, processos: procs.length, novas: novas.length, avisos: aviso ? await aviso : { push: 0, email: 0 } });
  } catch (e) {
    console.error("chat-extensao:", e.message);
    return responder(502, { erro: "Não foi possível gravar o chat agora. Tente novamente." });
  }
};

exports.validar = validar;
exports.mudancas = mudancas;
exports.processosDoUsuario = processosDoUsuario;
exports.processosDaCompra = processosDaCompra;
exports.semRepetidas = semRepetidas;
exports.HOSTS = HOSTS;
