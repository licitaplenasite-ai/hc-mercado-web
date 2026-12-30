// Auditor dos robôs: a cada 30 min (auditoria-robos.yml) confere todos os workflows agendados de .github/workflows e o
// frescor dos dados, sem depender de alguém abrir o admin.
//   - Para cada workflow com "cron": ok / atrasado / falhando / desativado, pela API do GitHub.
//     atrasado = nenhuma rodada concluída (ou em andamento) desde o penúltimo horário do cron, e a última há mais de
//     2 h (a fila do GitHub atrasa e descarta horários); ou nenhuma desde o último horário, passada a folga de
//     2× o intervalo do cron (mínimo 2 h, máximo 3 h). Com cron "*/20" isso é ~2× o intervalo; com cron semanal
//     ou só em dia útil, conta os horários de verdade (fim de semana não vira atraso).
//     falhando = última rodada concluída (sem contar cancelada/pulada) terminou em failure/timed_out/startup_failure.
//   - Frescor no Supabase: o mesmo dado da aba "Saúde do sistema" do admin (robos_batimento + a última gravação em
//     oportunidades_abertas.atualizado_em), classificado pela mesma regra (admin-painel.js, classificarRobo).
//   - Ação: robô falhando/atrasado ganha UMA nova rodada (workflow_dispatch), se o workflow aceitar, se não houver
//     rodada em andamento e se o auditor não redisparou esse workflow nas últimas REDISPARO_HORAS.
//   - Resultado em dados_robo, chave "auditoria_robos" (o admin mostra). Se o robô de editais ou o boletim estava
//     vermelho na auditoria anterior e continua agora, manda e-mail só ao dono (lembretes_licitacoes.py,
//     AUDITORIA_ROBOS_ALERTA), no máximo 1 por ALERTA_HORAS.
// Repositório público: o log só tem nomes de workflow, contagens e status HTTP.
//
// Uso: node scripts/auditar_robos.js
// Env: SUPABASE_SERVICE_ROLE_KEY, GITHUB_TOKEN (actions: write), GITHUB_REPOSITORY (obrigatórias no Actions).
//   Opcionais: AUDITORIA_REF ("main"), REDISPARO_HORAS (6), ALERTA_HORAS (6), PYTHON ("python"); as de e-mail do
//   lembretes_licitacoes.py (ZEPTOMAIL_TOKEN ou EMAIL_REMETENTE + EMAIL_SENHA_APP).
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ROBOS: ROBOS_ADMIN, classificarRobo } = require("../admin-painel.js");

const PASTA = path.join(__dirname, "..", ".github", "workflows");
const CHAVE = "auditoria_robos";
const PROPRIO = "auditoria-robos.yml";
const REDISPARO_MS = Number(process.env.REDISPARO_HORAS || 6) * 3600000;
const ALERTA_MS = Number(process.env.ALERTA_HORAS || 6) * 3600000;
const FOLGA_MIN_MS = 2 * 3600000;
const COBRE_ANTES_MS = 30 * 60000;
const FOLGA_MAX_MS = 3 * 3600000;
const CONCLUSAO_FALHA = new Set(["failure", "timed_out", "startup_failure"]);
const IGNORAR = new Set(["cancelled", "skipped"]);
// Os 2 que não podem ficar vermelhos sem o dono saber: workflows e batimentos de cada um.
const CRITICOS = {
  editais: { nome: "Busca de editais (PNCP)", workflows: ["atualizar-dados.yml", "recuperar-oportunidades-pncp.yml"], batimentos: ["pncp"], oportunidades: true },
  boletim: { nome: "Boletim diário", workflows: ["boletim-editais.yml"], batimentos: ["boletim"] },
  // Aviso de prazo ao cliente: ficava 4-7 h sem rodar e ninguém sabia (o log mostrava "alertou": false sempre).
  lembretes: { nome: "Lembretes de prazo", workflows: ["lembretes-licitacoes.yml"], batimentos: ["lembretes"] },
};
const LOG = "[auditoria]";

// ---------- cron (UTC, 5 campos: *, */n, a-b, a-b/n, listas) ----------
function campo(texto, min, max) {
  const vals = new Set();
  for (const parte of texto.split(",")) {
    const [faixa, passoTxt] = parte.split("/");
    const passo = passoTxt ? Number(passoTxt) : 1;
    let [a, b] = faixa === "*" ? [min, max] : faixa.split("-").map(Number);
    if (b === undefined) b = passoTxt ? max : a;
    for (let v = a; v <= b; v += passo) vals.add(v);
  }
  return vals;
}

function lerCron(expr) {
  const [mi, h, dom, mes, dow] = expr.trim().split(/\s+/);
  const dias = campo(dow, 0, 7);
  if (dias.has(7)) dias.add(0);
  return { mi: campo(mi, 0, 59), h: campo(h, 0, 23), dom: campo(dom, 1, 31), mes: campo(mes, 1, 12), dow: dias, domLivre: dom === "*", dowLivre: dow === "*" };
}

function bate(c, d) {
  if (!c.mi.has(d.getUTCMinutes()) || !c.h.has(d.getUTCHours()) || !c.mes.has(d.getUTCMonth() + 1)) return false;
  const porDom = c.dom.has(d.getUTCDate()), porDow = c.dow.has(d.getUTCDay());
  // Regra do cron: com dia do mês e dia da semana restritos, basta um dos dois.
  if (!c.domLivre && !c.dowLivre) return porDom || porDow;
  return porDom && porDow;
}

// Os `quantos` horários mais recentes (<= agora) de qualquer um dos crons, do mais novo ao mais velho.
function ultimosHorarios(crons, agora, quantos = 2, diasMax = 40) {
  const lidos = crons.map(lerCron), achados = [];
  let t = Math.floor(agora / 60000) * 60000;
  for (const fim = t - diasMax * 86400000; t > fim && achados.length < quantos; t -= 60000) {
    const d = new Date(t);
    if (lidos.some((c) => bate(c, d))) achados.push(t);
  }
  return achados;
}

// Redisparo seguro mesmo mandando mensagem, porque cada envio é reservado no banco antes de sair (não repete):
//   - monitor-processos: push/WhatsApp reservam em avisos_celular_enviados;
//   - lembretes-licitacoes: lembrete (enviado=eq.false), mudança de edital (avisado_em=is.null) e push, todos com PATCH
//     condicional; o GitHub rodava o cron de hora em hora só a cada 4-7 h (dez/2026);
//   - vigia-chat-alarme: no máximo 1 e-mail por hora (dados_robo.vigia_chat_alarme) e só religa o chat sem disparo pendente.
const REDISPARO_SEGURO = new Set(["monitor-processos.yml", "lembretes-licitacoes.yml", "vigia-chat-alarme.yml"]);

// ---------- workflows locais ----------
function lerWorkflows(pasta = PASTA) {
  return fs.readdirSync(pasta).filter((a) => /\.ya?ml$/.test(a) && a !== PROPRIO).sort().map((arquivo) => {
    const texto = fs.readFileSync(path.join(pasta, arquivo), "utf8");
    const crons = [...texto.matchAll(/^\s*-\s*cron:\s*["']([^"']+)["']/gm)].map((m) => m[1]);
    // Robô que manda e-mail/push a cliente (boletim, lembretes, cobrança, chat) nunca é redisparado: rodar de novo
    // pode duplicar a mensagem. Para esses o auditor só registra e alerta o dono.
    // Exceção: o monitor só manda push/WhatsApp, que reservam cada aviso em avisos_celular_enviados antes de enviar
    // (não repete). O GitHub pula muitos horários do cron de hora em hora dele; sem redisparo ficava 6h atrasado.
    const enviaMensagem = /ZEPTOMAIL_TOKEN|EMAIL_SENHA_APP|VAPID|WHATSAPP/.test(texto) && !REDISPARO_SEGURO.has(arquivo);
    const nome = (texto.match(/^name:\s*["']?(.+?)["']?\s*$/m) || [])[1] || arquivo;
    return { arquivo, nome, crons, aceitaDispatch: /^\s*workflow_dispatch:/m.test(texto), enviaMensagem };
  }).filter((w) => w.crons.length);
}

// ---------- regras puras ----------
// runs = workflow_runs da API (mais novo primeiro). Devolve { estado, motivo, emAndamento, ultima, conclusao, link }.
// conclusao/link = da última rodada concluída (o admin mostra "deu certo/falhou" e "ver no GitHub").
function classificarWorkflow(entrada) {
  const r = classificarEstado(entrada);
  const ultima = (entrada.runs || []).find((x) => x.status === "completed" && !IGNORAR.has(x.conclusion));
  return { ...r, conclusao: ultima?.conclusion || null, link: ultima?.html_url || entrada.runs?.[0]?.html_url || null };
}

function classificarEstado({ crons, runs = [], agora, ativo = true }) {
  const emAndamento = runs.some((r) => r.status !== "completed");
  const concluidas = runs.filter((r) => r.status === "completed" && !IGNORAR.has(r.conclusion));
  const ultima = concluidas[0] || null;
  if (!ativo) return { estado: "desativado", motivo: "desligado no GitHub", emAndamento, ultima: ultima?.created_at || null };
  if (ultima && CONCLUSAO_FALHA.has(ultima.conclusion)) return { estado: "falhando", motivo: `última rodada: ${ultima.conclusion}`, emAndamento, ultima: ultima.created_at };
  const atividade = Math.max(0, ...runs.filter((r) => r.status !== "completed" || !IGNORAR.has(r.conclusion)).map((r) => Date.parse(r.created_at) || 0));
  const [ultimoHorario, penultimo] = ultimosHorarios(crons, agora);
  // Rodada em andamento = robô trabalhando (o vigia do chat roda horas seguidas): não é atraso.
  // shortcut: uma rodada presa na fila para sempre também conta como "andando"; olhar a idade dela se isso acontecer.
  const perdeuDois = !emAndamento && penultimo !== undefined && (!atividade || (atividade < penultimo && agora - atividade > FOLGA_MIN_MS));
  // 29/12: só "perdeu os 2 últimos" deixava um diário 8 h atrasado como ok. Agora o último horário sem rodada também
  // conta, passada a folga: 2× o intervalo do cron, entre 2 h (fila do GitHub) e 3 h (diários).
  const folga = penultimo === undefined ? 0 : Math.max(FOLGA_MIN_MS, Math.min(FOLGA_MAX_MS, 2 * (ultimoHorario - penultimo)));
  // Rodada até 30 min antes do horário (pg_cron do boletim sai :00, o GitHub :07+) cobre aquele horário.
  const perdeuUltimo = !emAndamento && penultimo !== undefined && atividade < ultimoHorario - COBRE_ANTES_MS && agora - ultimoHorario > folga;
  if (perdeuDois) return { estado: "atrasado", motivo: atividade ? "perdeu os 2 últimos horários" : "nunca rodou", emAndamento, ultima: ultima?.created_at || null };
  if (perdeuUltimo) return { estado: "atrasado", motivo: `sem rodada desde o horário de ${new Date(ultimoHorario).toISOString().slice(11, 16)} UTC`, emAndamento, ultima: ultima?.created_at || null };
  return { estado: "ok", motivo: "", emAndamento, ultima: ultima?.created_at || null };
}

// anterior = item do mesmo workflow na auditoria passada (pode ter redisparado_em).
// penultimo = penúltimo horário do cron: robô de hora em hora redisparado há 2 h e ainda atrasado ganha outra
// tentativa sem esperar REDISPARO_HORAS (senão ficava até 6 h parado).
function decidirRedisparo({ estado, aceitaDispatch, enviaMensagem, emAndamento, anterior, agora, penultimo }) {
  if (estado !== "falhando" && estado !== "atrasado") return { dispara: false, motivo: "" };
  if (enviaMensagem) return { dispara: false, motivo: "manda mensagem a cliente: não redispara" };
  if (!aceitaDispatch) return { dispara: false, motivo: "não aceita workflow_dispatch" };
  if (emAndamento) return { dispara: false, motivo: "já tem rodada em andamento" };
  const ultimo = Date.parse(anterior?.redisparado_em || "");
  if (agora - ultimo < REDISPARO_MS && !(ultimo < penultimo)) return { dispara: false, motivo: "já redisparado há pouco" };
  return { dispara: true, motivo: "" };
}

// Vermelho de um crítico: algum workflow falhando/atrasado/desativado ou dado parado no Supabase.
function vermelhosCriticos(workflows, dados) {
  const saida = {};
  for (const [id, c] of Object.entries(CRITICOS)) {
    const motivos = workflows.filter((w) => c.workflows.includes(w.arquivo) && w.estado !== "ok").map((w) => `${w.arquivo} ${w.estado}`);
    for (const b of c.batimentos) if (dados.batimento?.[b]?.nivel === "parado") motivos.push(`batimento "${b}" parado`);
    if (c.oportunidades && dados.oportunidades?.nivel === "parado") motivos.push("oportunidades_abertas sem gravação nova");
    if (motivos.length) saida[id] = motivos;
  }
  return saida;
}

// Alerta só para o crítico vermelho agora E na auditoria anterior, e no máximo 1 por ALERTA_MS.
function decidirAlerta({ vermelhos, anterior, agora }) {
  const repetidos = Object.keys(vermelhos).filter((id) => anterior?.vermelhos?.[id]);
  const avisado = Date.parse(anterior?.alertado_em || "");
  return { manda: repetidos.length > 0 && !(agora - avisado < ALERTA_MS), repetidos };
}

// ---------- E/S ----------
function github(env, buscar) {
  const base = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions`;
  const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" };
  return {
    async get(caminho) {
      const r = await buscar(`${base}/${caminho}`, { headers, signal: globalThis.AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`GitHub ${caminho.split("?")[0]} -> HTTP ${r.status}`);
      return r.json();
    },
    async dispatch(arquivo, ref) {
      const r = await buscar(`${base}/workflows/${arquivo}/dispatches`, { method: "POST", headers, body: JSON.stringify({ ref }), signal: globalThis.AbortSignal.timeout(20000) });
      return r.status;
    },
  };
}

async function frescor(rest, agora) {
  const prazo = Object.fromEntries(ROBOS_ADMIN.map((r) => [r.codigo, r.prazoHoras]));
  const batimento = {};
  for (const l of await (await rest("robos_batimento?select=robo,ultimo_sucesso")).json()) {
    batimento[l.robo] = { ultimo: l.ultimo_sucesso, nivel: classificarRobo(l.ultimo_sucesso, prazo[l.robo] || 24, agora).nivel };
  }
  // shortcut: sem índice em atualizado_em; se a tabela crescer e isso estourar o timeout, criar o índice.
  let oportunidades = null;
  try {
    const [l] = await (await rest("oportunidades_abertas?select=atualizado_em&order=atualizado_em.desc&limit=1")).json();
    oportunidades = { ultimo: l?.atualizado_em || null, nivel: classificarRobo(l?.atualizado_em, prazo.pncp, agora).nivel };
  } catch (e) {
    oportunidades = { ultimo: null, nivel: "erro", erro: String(e.message).slice(0, 120) };
  }
  return { batimento, oportunidades };
}

function mandarAlerta(texto, env) {
  execFileSync(env.PYTHON || "python", ["scripts/lembretes_licitacoes.py"], { stdio: "inherit", timeout: 120000, env: { ...env, AUDITORIA_ROBOS_ALERTA: texto } });
}

// Classifica um workflow e, se for o caso, dispara a nova rodada. Erro de API vira estado "erro", sem parar a auditoria.
async function auditarWorkflow({ w, gh, ativo, anterior, agora, ref }) {
  let item;
  try {
    const { workflow_runs: runs } = await gh.get(`workflows/${w.arquivo}/runs?per_page=20&exclude_pull_requests=true`);
    item = { arquivo: w.arquivo, nome: w.nome || w.arquivo, ...classificarWorkflow({ crons: w.crons, runs, agora, ativo }) };
  } catch (e) {
    return { arquivo: w.arquivo, nome: w.nome || w.arquivo, estado: "erro", motivo: String(e.message).slice(0, 120), emAndamento: false, ultima: null };
  }
  const d = decidirRedisparo({ ...item, aceitaDispatch: w.aceitaDispatch, enviaMensagem: w.enviaMensagem, anterior, agora, penultimo: ultimosHorarios(w.crons, agora)[1] });
  if (!d.dispara) {
    if (d.motivo) item.redisparo = d.motivo;
    if (anterior?.redisparado_em && item.estado !== "ok") item.redisparado_em = anterior.redisparado_em;
    return item;
  }
  const status = await gh.dispatch(w.arquivo, ref).catch((e) => `falhou: ${String(e.message).slice(0, 60)}`);
  item.redisparo = status === 204 ? "disparado" : `recusado (${status})`;
  if (status === 204) item.redisparado_em = new Date(agora).toISOString();
  return item;
}

async function rodar({ env = process.env, agora = Date.now(), buscar = globalThis.fetch, rest = require("./supabase_dados").restFetch,
  lerEstado = () => require("./supabase_dados").buscarBlob("dados_robo", CHAVE),
  salvarEstado = (e) => require("./supabase_dados").salvarBlob("dados_robo", CHAVE, e),
  alertar = mandarAlerta, workflowsLocais = lerWorkflows() } = {}) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) throw new Error("GITHUB_TOKEN e GITHUB_REPOSITORY são obrigatórios (rode pelo auditoria-robos.yml).");
  const gh = github(env, buscar);
  const anterior = (await lerEstado()) || {};
  const antes = Object.fromEntries((anterior.workflows || []).map((w) => [w.arquivo, w]));
  const estados = Object.fromEntries((await gh.get("workflows?per_page=100")).workflows.map((w) => [path.basename(w.path), w.state]));
  const workflows = [];
  for (const w of workflowsLocais) workflows.push(await auditarWorkflow({ w, gh, ativo: (estados[w.arquivo] || "active") === "active", anterior: antes[w.arquivo], agora, ref: env.AUDITORIA_REF || "main" }));
  const dados = await frescor(rest, agora).catch((e) => ({ erro: String(e.message).slice(0, 120) }));
  const vermelhos = vermelhosCriticos(workflows, dados);
  const alerta = decidirAlerta({ vermelhos, anterior, agora });
  const estado = { em: new Date(agora).toISOString(), workflows, dados, vermelhos, alertado_em: anterior.alertado_em || null };
  if (alerta.manda && avisarDono(alerta.repetidos, vermelhos, alertar, env)) estado.alertado_em = estado.em;
  await salvarEstado(estado);
  registrarNoLog(estado);
  return estado;
}

// Falha no e-mail não derruba a auditoria: fica no log e tenta de novo na próxima.
function avisarDono(repetidos, vermelhos, alertar, env) {
  const texto = repetidos.map((id) => `${CRITICOS[id].nome}: ${vermelhos[id].join("; ")}`).join(" | ");
  try { alertar(texto, env); return true; } catch (e) { console.error(`${LOG} e-mail ao dono falhou: ${String(e.message).slice(0, 120)}`); return false; }
}

function registrarNoLog({ workflows, vermelhos, alertado_em, em }) {
  const contagem = workflows.reduce((c, w) => ({ ...c, [w.estado]: (c[w.estado] || 0) + 1 }), {});
  console.log(`${LOG} ${JSON.stringify({ contagem, redisparados: workflows.filter((w) => w.redisparo === "disparado").map((w) => w.arquivo),
    problemas: workflows.filter((w) => w.estado !== "ok").map((w) => `${w.arquivo}: ${w.estado}`), vermelhos: Object.keys(vermelhos), alertou: alertado_em === em })}`);
}

if (require.main === module) {
  rodar().catch((e) => { console.error(`${LOG} ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { lerCron, ultimosHorarios, lerWorkflows, classificarWorkflow, decidirRedisparo, vermelhosCriticos, decidirAlerta, rodar, CRITICOS };
