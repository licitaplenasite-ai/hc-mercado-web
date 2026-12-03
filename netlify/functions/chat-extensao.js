// Chat do pregoeiro lido pela EXTENSÃO nas outras plataformas (extensao-leitura/chat-plataformas.mjs): BLL, BNC,
// Licitações-e, Licitanet, Licitar Digital, BBMNET, Compras RJ/MG, BEC SP, e-Compras AM, Petronect. A extensão lê a
// aba que o próprio usuário abriu e manda só as mensagens novas do órgão; aqui elas viram linhas de
// operacao_monitor_mudancas (tipo "chat", fonte "extensao") dos processos DO USUÁRIO que têm esse link colado no CRM.
// Dali o aviso já existente leva ao celular (scripts/avisos_celular.js) e ao e-mail (scripts/lembretes_licitacoes.py).
//   POST {plataforma, link, mensagens:[{autor, data_hora, texto}]} -> {ok, processos, novas}
// Por que não /api/pregao-gravado: aquela base é a compartilhada do Compras.gov (id de 17 dígitos); esta mensagem é
// do processo do cliente e fica só na organização dele (RLS de operacao_monitor_mudancas).
// Rota registrada em functions/api/[nome].js ("chat-extensao").
const crypto = require("node:crypto");
const { cabecalhosPadrao, exigirUsuarioAprovado, verificarLimiteDiario } = require("./_auth");
const { semCpf } = require("./_cpf");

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

function validar(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return { erro: "Pedido inválido." };
  if (!Object.hasOwn(HOSTS, d.plataforma)) return { erro: "Plataforma não suportada." };
  const link = linkNormal(d.plataforma, d.link);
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
  return { dados: { plataforma: d.plataforma, link, mensagens } };
}

// Mensagens -> linhas de operacao_monitor_mudancas para um processo. Chave estável = sem aviso repetido.
function mudancas(mensagens, { processo, link, agora = Date.now() }) {
  const cnpj = String(processo.operacao_empresas?.cnpj || "").replace(/\D/g, "");
  return mensagens.map((m) => {
    const quando = Date.parse(`${m.data_hora}-03:00`);
    const citaCnpj = cnpj.length === 14 && m.texto.replace(/[.\-/]/g, "").includes(cnpj);
    const importa = !/^sistema$/i.test(m.autor) || SISTEMA_IMPORTA.test(m.texto) || citaCnpj;
    return { organizacao_id: processo.organizacao_id, empresa_id: processo.empresa_id, processo_id: processo.id,
      chave: crypto.createHash("md5").update(`${link}|${m.data_hora}|${m.autor}|${m.texto}`).digest("hex"), tipo: "chat",
      resumo: `${m.autor} no chat: "${m.texto.slice(0, 500)}"`.slice(0, 600),
      detalhe: { autor: m.autor, link, ...(citaCnpj ? { cita_cnpj: true } : {}) }, fonte: "extensao",
      ocorrido_em: new Date(quando).toISOString(), alerta: importa && agora - quando <= JANELA_MS };
  });
}

async function rest(caminho, opcoes = {}) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, { ...opcoes, signal: globalThis.AbortSignal.timeout(15000),
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json", ...(opcoes.headers || {}) } });
  if (!r.ok) throw new Error(`Supabase ${caminho.split("?")[0]} HTTP ${r.status}`);
  return r.json();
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

exports.handler = async (event) => {
  const headers = { ...cabecalhosPadrao(event), "Cache-Control": "no-store" };
  const responder = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
  if (event.httpMethod === "OPTIONS") return responder(204, {});
  if (event.httpMethod !== "POST") return responder(405, { erro: "Método não permitido." });
  const auth = await exigirUsuarioAprovado(event);
  if (!auth.ok) return responder(auth.status, { erro: auth.erro });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return responder(503, { erro: "Gravação do chat indisponível neste ambiente." });
  if (String(event.body || "").length > MAX_CORPO) return responder(413, { erro: "Pedido grande demais." });
  let corpo;
  try { corpo = JSON.parse(event.body || ""); } catch { return responder(400, { erro: "JSON inválido." }); }
  const v = validar(corpo);
  if (v.erro) return responder(400, { erro: v.erro });
  try {
    const cota = await verificarLimiteDiario(auth.userId, "chat-extensao", LIMITE_DIARIO);
    if (!cota.ok) return responder(cota.status, { erro: cota.erro });
    const procs = await processosDoUsuario(auth.userId, v.dados.link);
    const linhas = procs.flatMap((p) => mudancas(v.dados.mensagens, { processo: p, link: v.dados.link }));
    if (!linhas.length) return responder(200, { ok: true, processos: procs.length, novas: 0 });
    const novas = await rest("operacao_monitor_mudancas?on_conflict=processo_id,chave&select=alerta", { method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(linhas) });
    return responder(200, { ok: true, processos: procs.length, novas: novas.filter((m) => m.alerta).length });
  } catch (e) {
    console.error("chat-extensao:", e.message);
    return responder(502, { erro: "Não foi possível gravar o chat agora. Tente novamente." });
  }
};

exports.validar = validar;
exports.mudancas = mudancas;
exports.processosDoUsuario = processosDoUsuario;
exports.HOSTS = HOSTS;
