// Robô "alarme do vigia do chat": confere, de fora, se o vigia do chat do pregoeiro (chat_portais.js e
// chat_comprasgov_serpro.js, workflow chat-portais.yml) está mesmo lendo. O aviso "parei de vigiar" só sai quando um
// vigia que estava rodando cai; de 03/12 a 07/12/2026 o YAML do workflow ficou inválido, nenhum disparo rodou e
// ninguém foi avisado. Este robô roda em workflow separado (vigia-chat-alarme.yml) para não cair junto.
//
// Regra: em dia útil das 7h às 20h de Brasília, se há processo que o vigia deveria ler (a mesma seleção dos dois
// robôs) e o sinal de vida mais recente deles em operacao_monitor_processos (chat_lido_em; sem leitura nenhuma, o
// criado_em da linha) tem mais de VIGIA_ALARME_MINUTOS, então:
//   - tenta religar o chat-portais.yml pela API do GitHub (só se não houver outro disparo dele ainda não terminado);
//   - avisa a equipe por e-mail pelo mesmo caminho do "parei" (avisarQueParou), no máximo 1 aviso por hora
//     (estado em dados_robo, chave "vigia_chat_alarme"). O resultado da tentativa de religar vai no texto.
// Só entra processo que já estava na janela há VIGIA_ALARME_MINUTOS, e os primeiros minutos depois das 7h não contam:
// o vigia do Compras.gov dorme fora do horário de pregão e precisa de uma volta para ler.
// shortcut: olha a leitura mais recente de TODOS os processos juntos; se só o vigia do PCP ou só o do Compras.gov
// parar e o outro seguir lendo, não alarma. Separar por fonte se isso acontecer.
// shortcut: o vigia do Compras RJ (chat_portais_rj.js) não grava chat_lido_em (o processo RJ pode nem estar no monitor), então
// a queda só dele não alarma aqui; cobre o aviso "parei" do próprio job. Gravar um sinal de vida se aparecer cliente RJ.
// Repositório público: o log só tem contagens e status HTTP, nunca link, CNPJ ou texto de mensagem.
//
// Uso: node scripts/vigia_chat_alarme.js
// Env: SUPABASE_SERVICE_ROLE_KEY (obrigatória). Opcionais: VIGIA_ALARME_MINUTOS (20, mínimo 5); GITHUB_TOKEN (com
//   actions: write) e GITHUB_REPOSITORY para religar (sem eles só avisa); SERPRO_INTEGRA_COMPRAS_KEY e
//   SERPRO_INTEGRA_COMPRAS_SECRET (só a presença: sem elas o Compras.gov não é lido e não entra na conta); as de
//   e-mail do lembretes_licitacoes.py (ZEPTOMAIL_TOKEN ou EMAIL_REMETENTE + EMAIL_SENHA_APP).
const { selecionar, linkLegivel, avisarQueParou, vigiaSubstituido } = require("./chat_portais");
const { horarioDePregao, selecionarJanela, credenciais, CHAVE_ESTADO } = require("./chat_comprasgov_serpro");

const LIMITE_MIN = Math.max(5, Number(process.env.VIGIA_ALARME_MINUTOS || 20));
const ENTRE_AVISOS_MS = 3600000;
const CHAVE = "vigia_chat_alarme";
const WORKFLOW = "chat-portais.yml";
const LOG = "[vigia-alarme]";

// Horário em que o vigia já deveria ter lido: dentro do horário de pregão agora e também limiteMin atrás.
const emHorario = (agora, limiteMin) => horarioDePregao(agora) && horarioDePregao(agora - limiteMin * 60000);

// Regra pura. sinais = último sinal de vida de cada processo esperado (ms); avisadoEm = ISO do último aviso.
function decidir({ agora, sinais, limiteMin = LIMITE_MIN, avisadoEm = null }) {
  if (!emHorario(agora, limiteMin) || !sinais.length) return { alarma: false, avisa: false, minutos: null };
  const minutos = Math.floor((agora - Math.max(...sinais)) / 60000);
  const alarma = minutos > limiteMin;
  return { alarma, avisa: alarma && !(agora - Date.parse(avisadoEm || "") < ENTRE_AVISOS_MS), minutos };
}

// Processos que o vigia deveria estar lendo desde "corte": PCP com link legível + Compras.gov já liberado no mês.
async function processosEsperados(rest, corte, { env, lerEstadoSerpro }) {
  const { monitor, procs } = await selecionar(rest, corte, true);
  const porId = new Map(procs.map((p) => [p.id, p]));
  const ids = monitor.filter((l) => porId.has(l.processo_id) && (linkLegivel(l.link_portal) || linkLegivel(porId.get(l.processo_id).url_origem)))
    .map((l) => l.processo_id);
  if (credenciais(env)) {
    const estado = (await lerEstadoSerpro()) || {};
    const { janela } = await selecionarJanela(rest, estado.cursores || {}, corte);
    // Compra barrada pelo teto do mês não é lida de propósito: não conta.
    ids.push(...janela.filter((l) => estado.compras?.[l.id_compra]).map((l) => l.processo_id));
  }
  return [...new Set(ids)];
}

// Dispara o chat-portais.yml. Devolve o trecho do aviso e o status para o log.
async function religar({ env, buscar }) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) return { status: "sem token", texto: "Não tentei religar (sem GITHUB_TOKEN)" };
  if (await vigiaSubstituido({ env: { ...env, GITHUB_RUN_ID: env.GITHUB_RUN_ID || "0" }, buscar })) {
    return { status: "outro ativo", texto: "Há um vigia ligado ou na fila no GitHub que não está lendo, então não disparei outro" };
  }
  try {
    const r = await buscar(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST",
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { minutos: "350" } }), signal: globalThis.AbortSignal.timeout(20000) });
    return { status: `HTTP ${r.status}`, texto: r.ok ? "Religuei o vigia pelo GitHub; se este aviso se repetir, ele não voltou a ler"
      : `Tentei religar e o GitHub recusou (HTTP ${r.status}): confira o workflow ${WORKFLOW} em GitHub > Actions` };
  } catch (erro) {
    return { status: "falhou", texto: `Tentei religar e falhou (${String(erro?.message || erro).slice(0, 80)}): religue em GitHub > Actions` };
  }
}

// Aviso do chat gravado (alerta) e sem e-mail há mais de 15 min (até 72 h, quando o lembretes fecha sem enviar): o envio
// falhou (ZeptoMail fora, token vencido) ou o lembretes não está rodando. Antes isso só ficava no log, sem alarme.
// Sem destino (quem cadastrou sem e-mail ou fora da equipe) o lembretes_licitacoes.py fecha a mudança na hora, e processo
// sem criado_por não entra aqui: o que sobra é falha real de envio.
const PRESO_MIN = 15;
async function chatSemEmail(rest, agora) {
  const ate = encodeURIComponent(new Date(agora - PRESO_MIN * 60000).toISOString());
  const desde = encodeURIComponent(new Date(agora - 72 * 3600000).toISOString());
  return (await (await rest(`operacao_monitor_mudancas?tipo=eq.chat&alerta=eq.true&avisado_em=is.null&detectado_em=lt.${ate}` +
    `&detectado_em=gt.${desde}&operacao_processos.criado_por=not.is.null&select=id,operacao_processos!inner(criado_por)&limit=100`)).json()).length;
}

async function rodar({ rest = require("./supabase_dados").restFetch, agora = Date.now(), env = process.env, buscar = globalThis.fetch,
  limiteMin = LIMITE_MIN, avisar = avisarQueParou,
  lerEstado = () => require("./supabase_dados").buscarBlob("dados_robo", CHAVE),
  salvarEstado = (e) => require("./supabase_dados").salvarBlob("dados_robo", CHAVE, e),
  lerEstadoSerpro = () => require("./supabase_dados").buscarBlob("dados_robo", CHAVE_ESTADO) } = {}) {
  const c = { processos: 0, minutos: null, alarma: false, avisou: false, religar: null, sem_email: 0 };
  let estado = null;
  // Uma chave por tipo de aviso (avisado_em = vigia parado, sem_email_em = e-mail preso): um não silencia o outro.
  const jaAvisou = async () => { estado ??= (await lerEstado()) || {}; return agora - Date.parse(estado.sem_email_em || "") < ENTRE_AVISOS_MS; };
  if (emHorario(agora, limiteMin)) {
    const ids = await processosEsperados(rest, agora - limiteMin * 60000, { env, lerEstadoSerpro });
    c.processos = ids.length;
    if (ids.length) {
      const linhas = await (await rest(`operacao_monitor_processos?processo_id=in.(${ids.join(",")})&select=chat_lido_em,criado_em&limit=2000`)).json();
      const sinais = linhas.map((l) => Date.parse(l.chat_lido_em || l.criado_em || "") || 0);
      estado ??= (await lerEstado()) || {};
      const d = decidir({ agora, sinais, limiteMin, avisadoEm: estado.avisado_em });
      Object.assign(c, { minutos: d.minutos, alarma: d.alarma });
      if (d.alarma) {
        const r = await religar({ env, buscar });
        c.religar = r.status;
        if (d.avisa) {
          // Sem GITHUB_RUN_ID o avisarQueParou não procura "outro vigia ativo": aqui o aviso sai mesmo com vigia na fila.
          await avisar(`o vigia do chat não lê há ${d.minutos} min (${ids.length} pregão(ões) esperando leitura). ${r.texto}`, [],
            { env: { ...env, GITHUB_RUN_ID: "" }, buscar });
          estado = { ...estado, avisado_em: new Date(agora).toISOString() };
          await salvarEstado(estado);
          c.avisou = true;
        }
      }
    }
    c.sem_email = await chatSemEmail(rest, agora);
    if (c.sem_email && !(await jaAvisou())) {
      await avisar(`${c.sem_email} aviso(s) do chat do pregoeiro esperam e-mail há mais de ${PRESO_MIN} min: o envio está falhando ` +
        "(confira o ZEPTOMAIL_TOKEN e o log do vigia) ou o pregão não tem e-mail de quem cadastrou", [], { env: { ...env, GITHUB_RUN_ID: "" }, buscar });
      estado = { ...estado, sem_email_em: new Date(agora).toISOString() };
      await salvarEstado(estado);
      c.avisou = true;
    }
  }
  console.log(`${LOG} ${JSON.stringify(c)}`);
  return c;
}

if (require.main === module) {
  // Aviso preso também deixa o run vermelho no GitHub: se o e-mail está quebrado, o aviso acima pode não sair.
  rodar().then((c) => { if (c.sem_email) process.exitCode = 1; }).catch((e) => { console.error(`${LOG} ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { decidir, processosEsperados, religar, rodar, chatSemEmail };
