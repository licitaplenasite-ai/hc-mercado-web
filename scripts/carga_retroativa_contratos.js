// Carga retroativa de 12 meses da tabela "contratos" (espelho de /v1/contratos do PNCP).
// O robô diário (atualizar_dados.js) começou com só 30 dias e nunca preencheu o passado:
// em 02/12 só 11 de 103 contratos reais da lista de 12 meses de um cliente estavam no banco.
// Este robô anda para trás em janelas semanais (dataInicial/dataFinal), página a página,
// com o mesmo mapeamento e o mesmo upsert por numero_controle_pncp do robô diário.
//
// Uso: node scripts/carga_retroativa_contratos.js
// Variáveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY      -> obrigatória (ver scripts/supabase_dados.js)
//   LIMITE_MINUTOS=40              -> orçamento de tempo por execução; para limpo e salva o checkpoint
//   TETO_DB_GB=14                  -> para antes de uma janela se o tamanho ESTIMADO da tabela contratos passar disso
//                                     (linhas pelo count=estimated do planejador x BYTES_POR_LINHA_CONTRATOS)
//   BYTES_POR_LINHA_CONTRATOS=1510 -> estimativa por linha (medido 02/12: 374 MB / 247.716 linhas)
//   DIAS_CARGA=365                 -> quanto voltar a partir da 1ª execução (fixado no checkpoint)
//   INTERVALO_MS_CONTRATOS=1500    -> intervalo mínimo entre chamadas ao PNCP. 1,5 s e não 1 s: a prospecção
//                                     (prospeccao.yml, "20 */3", até 150 min) usa o mesmo PNCP quase o dia todo,
//                                     e reduzir o ritmo é mais simples que encaixar horários entre as duas.
//
// Checkpoint: dados_robo, chave "contratos_carga_retroativa" (janela e página atuais, histórico
// por janela e a marca "concluida"). Com "concluida" o robô sai na hora. Página que desiste após as
// retentativas salva o checkpoint e encerra com código 1 (job vermelho no Actions).

const { fetchComRetentativa, esperaAposRateLimitMs, contratoDoPncp, linhaContratoSupabase } = require("./atualizar_dados");
const { restFetch, upsertEmLotes, contarLinhasEstimado, buscarBlob, salvarBlob } = require("./supabase_dados");

const CHAVE_CHECKPOINT = "contratos_carga_retroativa";
const DIA_MS = 24 * 60 * 60 * 1000;
const DIAS_POR_JANELA = 7;
// /v1/contratos aceita até 500 por página (mesmo TAMANHO_PAGINA do robô diário).
const TAMANHO_PAGINA = 500;
const TENTATIVAS_PAGINA = 5;
const MARGEM_MS = 60000;

function opcoesDoAmbiente(env = process.env) {
  return {
    limiteMinutos: parseFloat(env.LIMITE_MINUTOS || "40"),
    tetoGb: parseFloat(env.TETO_DB_GB || "14"),
    bytesPorLinha: parseInt(env.BYTES_POR_LINHA_CONTRATOS || "1510", 10),
    diasCarga: parseInt(env.DIAS_CARGA || "365", 10),
    intervaloMs: parseInt(env.INTERVALO_MS_CONTRATOS || "1500", 10),
  };
}

function fmtData(ms) {
  return new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
}

function dataMs(yyyymmdd) {
  return Date.UTC(Number(yyyymmdd.slice(0, 4)), Number(yyyymmdd.slice(4, 6)) - 1, Number(yyyymmdd.slice(6, 8)));
}

function novaJanela(fimMs, alvo) {
  const inicioMs = Math.max(fimMs - (DIAS_POR_JANELA - 1) * DIA_MS, dataMs(alvo));
  return { inicio: fmtData(inicioMs), fim: fmtData(fimMs), proximaPagina: 1, paginas: 0, lidos: 0, novos: 0, totalRegistros: null, totalPaginas: null };
}

// Semana imediatamente anterior, sem passar do alvo; null quando os 12 meses estão cobertos.
function janelaAnterior(janela, alvo) {
  const fimMs = dataMs(janela.inicio) - DIA_MS;
  return fimMs < dataMs(alvo) ? null : novaJanela(fimMs, alvo);
}

function estadoInicial(agoraMs, opcoes) {
  const alvo = fmtData(agoraMs - opcoes.diasCarga * DIA_MS);
  return { iniciadaEm: new Date(agoraMs).toISOString(), alvo, concluida: false, janela: novaJanela(dataMs(fmtData(agoraMs)), alvo), historico: [] };
}

function urlPagina(janela) {
  return `https://pncp.gov.br/api/consulta/v1/contratos?dataInicial=${janela.inicio}&dataFinal=${janela.fim}&pagina=${janela.proximaPagina}&tamanhoPagina=${TAMANHO_PAGINA}`;
}

function paginaValida(dados) {
  return Boolean(dados) && Array.isArray(dados.data) && Number.isSafeInteger(dados.totalPaginas) && dados.totalPaginas >= 0;
}

// Uma chamada por intervaloMs; um 429 adia a próxima (Retry-After ou backoff), como criarCadencia do robô diário.
function criarCadencia(intervaloMs, deps) {
  let proximaEm = 0;
  return {
    async antes() {
      const agora = deps.agora();
      const espera = Math.max(0, proximaEm - agora);
      proximaEm = Math.max(agora, proximaEm) + intervaloMs;
      if (espera > 0) await deps.esperar(espera);
    },
    pausar(retryAfter, tentativa) {
      proximaEm = Math.max(proximaEm, deps.agora() + esperaAposRateLimitMs(retryAfter, tentativa, 5000));
    },
  };
}

// fetchComRetentativa já repete o 429; aqui o 5xx (que ela devolve como null) ganha backoff próprio.
async function buscarPagina(url, cadencia, deps) {
  for (let i = 0; i < TENTATIVAS_PAGINA; i++) {
    const dados = await fetchComRetentativa(url, 4, 30000, "carga-retroativa", () => cadencia.antes(), (ra, t) => cadencia.pausar(ra, t));
    if (paginaValida(dados)) return dados;
    if (i < TENTATIVAS_PAGINA - 1) await deps.esperar(Math.min(60000, 5000 * 2 ** i));
  }
  return null;
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1);
}

// false = statement timeout (banco ocupado); outro erro sobe.
async function gravouPagina(deps, porId, atualizadoEm) {
  try {
    if (porId.size) await deps.upsert([...porId.values()].map((r) => linhaContratoSupabase(r, atualizadoEm)));
    return true;
  } catch (e) {
    if (!/57014|statement timeout/.test(String(e && e.message))) throw e;
    return false;
  }
}

async function executarCarga(deps, opcoes = opcoesDoAmbiente()) {
  const { agora, log } = deps;
  const inicioMs = agora();
  const limiteMs = opcoes.limiteMinutos * 60000;
  const tetoBytes = opcoes.tetoGb * 1024 ** 3;
  const estado = (await deps.lerCheckpoint()) || estadoInicial(inicioMs, opcoes);
  if (estado.concluida) {
    log("[carga-retroativa] Checkpoint marcado como concluída; nada a fazer.");
    return { motivo: "concluida", estado };
  }
  let linhasNoBanco = await deps.contarLinhas();
  const cadencia = criarCadencia(opcoes.intervaloMs, deps);
  let paginasNestaExecucao = 0;
  const parar = async (motivo) => {
    await deps.salvarCheckpoint(estado);
    return { motivo, estado, paginasNestaExecucao };
  };

  while (true) {
    const janela = estado.janela;
    // shortcut: estima só a tabela contratos (linhas x bytesPorLinha), não há helper de tamanho do banco; trocar por RPC se o teto ficar perto.
    if (janela.paginas === 0 || paginasNestaExecucao === 0) {
      const estimado = linhasNoBanco * opcoes.bytesPorLinha;
      if (estimado > tetoBytes) {
        log(`[carga-retroativa] PARADA: tabela contratos estimada em ${mb(estimado)} MB (${linhasNoBanco} linhas) passou do teto de ${opcoes.tetoGb} GB.`);
        return parar("teto");
      }
    }
    if (agora() - inicioMs > limiteMs - MARGEM_MS) {
      log(`[carga-retroativa] Orçamento de ${opcoes.limiteMinutos} min esgotado; retoma em ${janela.inicio}-${janela.fim}, página ${janela.proximaPagina}.`);
      return parar("tempo");
    }
    const dados = await buscarPagina(urlPagina(janela), cadencia, deps);
    if (!dados) {
      log(`[carga-retroativa] Página ${janela.proximaPagina} de ${janela.inicio}-${janela.fim} falhou após ${TENTATIVAS_PAGINA} tentativas; retoma na próxima execução.`);
      return parar("falha");
    }
    const porId = new Map();
    for (const item of dados.data) {
      const r = contratoDoPncp(item);
      if (r.numeroControlePNCP) porId.set(r.numeroControlePNCP, r);
    }
    const ids = [...porId.keys()];
    const existentes = ids.length ? await deps.idsExistentes(ids) : new Set();
    const novos = ids.filter((id) => !existentes.has(id)).length;
    const atualizadoEm = new Date(agora()).toISOString();
    // 12-14/12: com o banco saturado, até lotes de 16 linhas estouravam o statement timeout por minutos e a carga
    // ficava vermelha em toda execução, piorando a fila dos outros robôs. Carga retroativa é opcional: cede o banco,
    // guarda o checkpoint (a página não avança; o upsert é idempotente) e retoma na próxima execução.
    if (!(await gravouPagina(deps, porId, atualizadoEm))) {
      log(`[carga-retroativa] Banco ocupado (statement timeout) na página ${janela.proximaPagina} de ${janela.inicio}-${janela.fim}; retoma na próxima execução.`);
      return parar("banco_ocupado");
    }
    linhasNoBanco += novos;
    paginasNestaExecucao += 1;
    Object.assign(janela, {
      paginas: janela.paginas + 1, lidos: janela.lidos + dados.data.length, novos: janela.novos + novos,
      totalRegistros: dados.totalRegistros ?? janela.totalRegistros, totalPaginas: dados.totalPaginas, proximaPagina: janela.proximaPagina + 1,
    });
    if (janela.proximaPagina > dados.totalPaginas || dados.data.length === 0) {
      const { proximaPagina: _p, ...resumo } = janela;
      estado.historico.push({ ...resumo, concluidaEm: atualizadoEm });
      log(`[carga-retroativa] Janela ${janela.inicio}-${janela.fim}: ${janela.paginas} página(s), ${janela.lidos} lido(s), ` +
        `${janela.novos} novo(s), totalRegistros PNCP=${janela.totalRegistros ?? "?"}; crescimento +${janela.novos} linhas ` +
        `(~${mb(janela.novos * opcoes.bytesPorLinha)} MB), tabela estimada em ${mb(linhasNoBanco * opcoes.bytesPorLinha)} MB.`);
      const proxima = janelaAnterior(janela, estado.alvo);
      if (!proxima) {
        estado.concluida = true;
        estado.concluidaEm = atualizadoEm;
        log(`[carga-retroativa] Concluída: 12 meses cobertos até ${estado.alvo}.`);
        return parar("concluida");
      }
      estado.janela = proxima;
    }
    await deps.salvarCheckpoint(estado);
  }
}

async function idsJaNoBanco(ids) {
  const existentes = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const lista = ids.slice(i, i + 100).map((id) => encodeURIComponent(`"${id}"`)).join(",");
    const resp = await restFetch(`contratos?select=numero_controle_pncp&numero_controle_pncp=in.(${lista})`);
    for (const l of await resp.json()) existentes.add(l.numero_controle_pncp);
  }
  return existentes;
}

async function main() {
  const resultado = await executarCarga({
    agora: Date.now,
    esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (m) => console.log(m),
    lerCheckpoint: () => buscarBlob("dados_robo", CHAVE_CHECKPOINT),
    salvarCheckpoint: (estado) => salvarBlob("dados_robo", CHAVE_CHECKPOINT, estado),
    contarLinhas: () => contarLinhasEstimado("contratos"),
    idsExistentes: idsJaNoBanco,
    upsert: (linhas) => upsertEmLotes("contratos", linhas, "numero_controle_pncp"),
  });
  if (resultado.motivo === "teto") console.log("::warning::Carga retroativa de contratos parou no teto do banco; ver log.");
  if (resultado.motivo === "banco_ocupado") console.log("::warning::Carga retroativa de contratos cedeu o banco (statement timeout); checkpoint salvo, retoma na próxima execução.");
  if (resultado.motivo === "falha") {
    console.log("::error::Carga retroativa de contratos desistiu de uma página após as retentativas; checkpoint salvo.");
    process.exitCode = 1;
  }
}

module.exports = { executarCarga, janelaAnterior, estadoInicial, CHAVE_CHECKPOINT };

if (require.main === module) {
  main().catch((e) => {
    console.error("Erro fatal na carga retroativa de contratos:", e);
    process.exit(1);
  });
}
