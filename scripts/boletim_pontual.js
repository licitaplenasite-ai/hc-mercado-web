// Reserva da agenda do boletim: o vigia do chat (chat_portais.js --vigia) passa aqui a cada volta de 3 min e dispara o
// boletim-editais.yml quando a rodada das 7h, 13h, 18h ou 22h20 (Brasília, seg-sex) não aconteceu.
// Por quê: o cron do GitHub atrasa horas. Em 17 e 18/12/2026 a rodada das 7h07 UTC chegou de madrugada, foi pulada e
// não houve boletim de manhã. O vigia está sempre ligado e o GITHUB_TOKEN dele já pode disparar workflow.
// Quem decide se envia é o próprio boletim (motivo_para_pular): fim de semana, feriado e rodada repetida são pulados lá.
// Env: SUPABASE_SERVICE_ROLE_KEY, GITHUB_TOKEN (actions: write) e GITHUB_REPOSITORY; sem os dois últimos não faz nada.
const JANELAS = [[7, 0], [13, 0], [18, 0], [22, 20]]; // = supabase/boletim_agenda.sql + 22h20 do cron do GitHub
const INTERVALO_MINIMO_MS = 150 * 60000; // INTERVALO_MINIMO_RODADAS do boletim_editais.py: antes disso ele pularia
const FOLGA_MS = 30 * 60000; // rodada que saiu até 30 min antes do horário já vale por ele
const ENTRE_TENTATIVAS_MS = 20 * 60000;
const MAX_TENTATIVAS = 2; // por janela: feriado não grava rodada e seria disparado o dia todo

// Regra pura: horário (ms) da janela que está sem rodada, ou null. Brasília é UTC-3 fixo.
function janelaEmAberto(agora, ultima) {
  const br = new Date(agora - 3 * 3600000);
  if ([0, 6].includes(br.getUTCDay())) return null;
  const inicios = JANELAS.map(([h, m]) => Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate(), h + 3, m));
  const janela = inicios.filter((t) => t <= agora).at(-1);
  if (!janela) return null;
  if (ultima && (ultima >= janela - FOLGA_MS || agora - ultima < INTERVALO_MINIMO_MS)) return null;
  return janela;
}

const tentativas = new Map(); // janela -> { vezes, em }; vale enquanto este vigia estiver vivo

async function garantirBoletim({ agora = Date.now(), env = process.env, buscar = globalThis.fetch, memoria = tentativas,
  lerUltima = () => require("./supabase_dados").buscarBlob("dados_robo", "boletim_ultima_rodada") } = {}) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY || janelaEmAberto(agora, null) === null) return null;
  const janela = janelaEmAberto(agora, Date.parse((await lerUltima())?.em || "") || null);
  if (janela === null) return null;
  const t = memoria.get(janela) || { vezes: 0, em: 0 };
  if (t.vezes >= MAX_TENTATIVAS || agora - t.em < ENTRE_TENTATIVAS_MS) return null;
  memoria.set(janela, { ...t, em: agora });
  const r = await buscar(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/boletim-editais.yml/dispatches`, { method: "POST",
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { origem: "agenda" } }), signal: globalThis.AbortSignal.timeout(20000) });
  if (r.ok) memoria.set(janela, { vezes: t.vezes + 1, em: agora }); // recusa do GitHub não gasta tentativa
  console.log(`[boletim-pontual] rodada das ${new Date(janela - 3 * 3600000).toISOString().slice(11, 16)} sem registro: disparo HTTP ${r.status}`);
  return r.status;
}

module.exports = { janelaEmAberto, garantirBoletim };
