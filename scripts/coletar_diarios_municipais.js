// Robô dos diários das associações de municípios hospedados em diariomunicipal.com.br (plataforma SIGPub, a mesma
// do Diário AAM): lê os avisos de licitação/dispensa/chamamento de cada associação ativa e grava em
// oportunidades_abertas, chave "fonte:diario-mun-<slug>:<matéria>", no mesmo formato do robô do AM.
// Reaproveita tudo do scripts/coletar_diarios_am.js (extração por regras + IA, filtro de fomento/OSC, máscara de CPF,
// dedup contra o PNCP e contra outras fontes, fila de revisão); aqui só muda a lista de diários e a UF de cada um.
// A AAM fica no robô do AM (não entra aqui).
//
// Lista conferida em 30/11/2026 na página inicial do site (robots.txt libera tudo, sem login nem captcha). Sem edição
// com "aviso" no título desde 2024, logo fora: amm-mt (MT), appm (PI), ms (MS), sergipe (SE), bahia e amurc (BA);
// amunes (ES) também sem matéria em 12/2026 (conferido em 26/12/2026).
// Fora do SIGPub, com adaptador próprio (DIARIOS_PROPRIOS): DOM/SC (CIGA), AMM-MT (DexaTec, que substituiu o SIGPub
// em MT) e FAMEM (MA). UFs ainda sem fonte viável e o porquê: scripts/fontes/README.md, "Diários municipais".
//
// Uso: node scripts/coletar_diarios_municipais.js
//      SIMULAR=1 node scripts/coletar_diarios_municipais.js   (consulta e só imprime; não grava nada)
// Variáveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória fora do SIMULAR (no SIMULAR, se existir, só é usada para LER o PNCP no dedup)
//   GEMINI_API_KEY             opcional; sem ela só as regras extraem
//   DIARIOS_MUNICIPAIS=amupe,famep  slugs a rodar (padrão: todos os ativos abaixo + "sc", o DOM/SC do CIGA)
//   DIAS_DIARIO=2              janela de leitura em dias
//   LIMITE_MINUTOS=50          orçamento de tempo do robô inteiro (lido pelo robô do AM, que faz a leitura)
//   INTERVALO_MS=1000          intervalo mínimo entre pedidos (nunca abaixo de 1000; um diário por vez; o workflow usa 2000)
//   MAX_IA=60                  chamadas de IA por rodada (cada uma lê um lote de LOTE_IA avisos; ver coletar_diarios_am.js)
//   RETENCAO_DIAS=90           aviso SEM data de abertura mais velho que isso sai (o workflow usa 30); com data, sai
//                              3 dias depois da abertura
//   MAX_PNCP_VINCULO=80        avisos novos procurados no PNCP por UF (lido pelo robô do AM)
process.env.DIAS_DIARIO = process.env.DIAS_DIARIO || "2";
process.env.LIMITE_MINUTOS = process.env.LIMITE_MINUTOS || "50";
const am = require("./coletar_diarios_am");
const { criar, TERMOS_ABERTURA } = require("./fontes/diario_aam");
const DIARIO_SC = require("./fontes/diario_sc");
const DIARIO_AMM_MT = require("./fontes/diario_amm_mt");
const DIARIO_FAMEM = require("./fontes/diario_famem");
const { salvarSemLink } = require("./fontes/disputa");
const { mascararCpf } = require("./fontes/comum");

const ASSOCIACOES = [
  ["aemerj", "RJ", "Associação Estadual de Municípios do Rio de Janeiro (AEMERJ)"],
  ["agm", "GO", "Associação Goiana de Municípios (AGM)"],
  ["fgm", "GO", "Federação Goiana de Municípios (FGM)"],
  ["ama", "AL", "Associação dos Municípios Alagoanos (AMA)"],
  ["maceio", "AL", "Diário Oficial de Maceió"],
  ["amm-mg", "MG", "Associação Mineira de Municípios (AMM)"],
  ["amp", "PR", "Associação dos Municípios do Paraná (AMP)"],
  ["amr", "RR", "Associação dos Municípios de Roraima (AMR)"],
  ["amupe", "PE", "Associação Municipalista de Pernambuco (AMUPE)"],
  ["apm", "SP", "Associação Paulista de Municípios (APM)"],
  ["aprece", "CE", "Associação dos Municípios do Estado do Ceará (APRECE)"],
  ["arom", "RO", "Associação Rondoniense de Municípios (AROM)"],
  ["famep", "PA", "Federação das Associações de Municípios do Pará (FAMEP)"],
  ["famup", "PB", "Federação das Associações de Municípios da Paraíba (FAMUP)"],
  ["famurs", "RS", "Federação das Associações de Municípios do RS (FAMURS)"],
  ["femurn", "RN", "Federação dos Municípios do Rio Grande do Norte (FEMURN)"],
];

const SIMULAR = process.env.SIMULAR === "1";
const MAX_IA = Number(process.env.MAX_IA || 60);
const RETENCAO_DIAS = Number(process.env.RETENCAO_DIAS || 90);
const TABELA = "oportunidades_abertas";
const PREFIXO = "fonte:diario-mun-";
const BLOB_LIDOS = "diarios_mun_lidos";
const BLOB_REVISAO = "diarios_mun_revisao";
const BLOB_STATUS = "diarios_mun_status";
// Avisos que precisavam da IA e ficaram sem ela (cota/pausa/tempo): voltam na rodada seguinte em vez de se perder.
const BLOB_PENDENTES = "diarios_mun_pendentes";
const DIAS_PENDENTE = 7;
const MAX_PENDENTES = 300;
// Teto absoluto: linha de diário com mais de 120 dias sai mesmo com abertura futura (data lida errada não fica para sempre).
const IDADE_MAXIMA_DIAS = 120;
// Diários fora do SIGPub: slug -> módulo com listar(ctx) no formato do diario_aam.js.
const DIARIOS_PROPRIOS = { sc: DIARIO_SC, "amm-mt": DIARIO_AMM_MT, famem: DIARIO_FAMEM };
const DIAS_GUARDAR_LIDOS = 20;
const MAX_REVISAO = 300;
const MIN_POR_UF_MS = 3 * 60000;

// slugs pedidos -> { UF: { "diario-mun-<slug>": cfg } }. Uma reconciliação por UF: o dedup compara por município.
function diariosPorUf(slugs) {
  const porUf = {};
  for (const [slug, uf, nome] of ASSOCIACOES) {
    if (!slugs.includes(slug)) continue;
    const modulo = criar({ slug, uf, nome, termos: TERMOS_ABERTURA });
    (porUf[uf] = porUf[uf] || {})[modulo.FONTE.id] = { modulo, dias: 2, semPublicacaoEhFalha: false };
  }
  // Adaptadores próprios (o DOM/SC já respeita o Crawl-Delay de 10 s do CIGA).
  for (const [slug, modulo] of Object.entries(DIARIOS_PROPRIOS)) {
    if (slugs.includes(slug)) (porUf[modulo.FONTE.uf] = porUf[modulo.FONTE.uf] || {})[modulo.FONTE.id] = { modulo, dias: 2, semPublicacaoEhFalha: false };
  }
  return porUf;
}

// Retenção sempre com uf=eq.XX: só o like varre a tabela inteira e estoura o tempo (visto no robô do AM em 25/11).
function urlsRetencao(uf) {
  const prefixo = encodeURIComponent(`${PREFIXO}*`);
  return [
    `${TABELA}?uf=eq.${uf}&chave=like.${prefixo}&encerramento=lt.${am.diasAtras(3)}`,
    // Pela publicação só sai o aviso SEM data de abertura: concorrência de obra abre 35 dias depois ou mais (R3, 26/12).
    `${TABELA}?uf=eq.${uf}&chave=like.${prefixo}&publicacao=lt.${am.diasAtras(RETENCAO_DIAS)}&encerramento=is.null`,
    `${TABELA}?uf=eq.${uf}&chave=like.${prefixo}&publicacao=lt.${am.diasAtras(IDADE_MAXIMA_DIAS)}`,
  ];
}

async function umaUf(uf, diarios, { banco, lidos, ia, pendentes, proximos }) {
  const lidas = await am.lerDiarios(Object.keys(diarios), lidos, ia, diarios, pendentes);
  Object.assign(proximos, lidas.adiados);
  const pncp = banco ? await am.lerPncpAm(banco, uf) : [];
  const fontes = banco ? await am.lerFontesAm(banco, uf) : [];
  const decisao = am.reconciliar({
    novas: lidas.novas, resultados: lidas.resultados, pncp,
    gravadas: SIMULAR ? [] : fontes.filter((l) => l.chave.startsWith(PREFIXO)),
    outras: fontes.filter((l) => !l.chave.startsWith(PREFIXO)),
  });
  // Aviso com abertura já passada não interessa a ninguém: nem entra (a retenção apaga os antigos).
  decisao.gravar = decisao.gravar.filter((l) => !l.encerramento || l.encerramento >= am.hojeIso());
  // Mesma compra no PNCP: o aviso ganha itens, arquivos e o link do processo no portal (scripts/fontes/disputa.js).
  decisao.gravar = await am.vincularAoPncp(decisao.gravar);
  console.log(`[${uf}] entrariam: ${decisao.gravar.length}; já no PNCP: ${decisao.jaNoPncp}; repetidas: ${decisao.repetidas}; saem: ${decisao.apagar.length}.`);
  if (!SIMULAR) {
    if (decisao.gravar.length) await banco.upsertEmLotes(TABELA, decisao.gravar, "chave", 100);
    // Eletrônico sem portal no aviso: lista de revisão (dados_robo/diarios_sem_link) para medir e melhorar a regra.
    await salvarSemLink(banco, decisao.gravar, "municipais");
    if (decisao.apagar.length) await am.apagarChaves(banco, decisao.apagar);
    try {
      for (const url of urlsRetencao(uf)) await banco.restFetch(url, { method: "DELETE" });
    } catch (e) {
      console.warn(`[${uf}] Retenção adiada: ${e.message}`);
    }
  }
  return { ...lidas, decisao };
}

// Erro de banco numa UF não derruba as outras e não marca as matérias dela como lidas (senão o aviso que não foi
// gravado nunca mais seria lido); os diários dela contam como falha no codigoSaida.
async function processarUf(uf, diarios, ctx) {
  const antes = Object.fromEntries(Object.keys(diarios).map((id) => [id, ctx.lidos[id]]));
  try {
    const r = await umaUf(uf, diarios, ctx);
    return { status: r.status, revisao: r.revisao, gravar: r.decisao.gravar };
  } catch (e) {
    console.error(`[${uf}] ERRO: ${e.message}`);
    for (const [id, anterior] of Object.entries(antes)) {
      if (anterior === undefined) delete ctx.lidos[id];
      else ctx.lidos[id] = anterior;
      manterPendentes(ctx, id);
    }
    return { status: Object.fromEntries(Object.keys(diarios).map((id) => [id, { ok: false, erro: String(e.message).slice(0, 300) }])), revisao: [], gravar: [] };
  }
}

// Diário que não rodou (erro ou falta de tempo) volta à fila da rodada anterior, nem mais nem menos: o que a rodada
// com erro adiou sai (a matéria não ficou lida e é relida).
function manterPendentes(ctx, id) {
  if (ctx.pendentes[id]?.length) ctx.proximos[id] = ctx.pendentes[id];
  else delete ctx.proximos[id];
}

// { id: [aviso] } -> { manter: o que volta na próxima rodada, sobra: o que não coube }. Mantém os mais recentes dos
// últimos DIAS_PENDENTE dias, sem repetir, texto cortado e com CPF mascarado, até MAX_PENDENTES.
function podarPendentes(porDiario, corte = am.diasAtras(DIAS_PENDENTE)) {
  const todos = [];
  for (const [id, avisos] of Object.entries(porDiario)) {
    const vistos = new Set();
    for (const p of avisos) {
      if (vistos.has(p.idExterno)) continue;
      vistos.add(p.idExterno);
      todos.push({ id, p });
    }
  }
  todos.sort((a, b) => String(b.p.publicacao || "").localeCompare(String(a.p.publicacao || "")));
  const manter = {};
  const sobra = [];
  for (const { id, p } of todos) {
    if (!p.publicacao || p.publicacao < corte || Object.values(manter).reduce((n, l) => n + l.length, 0) >= MAX_PENDENTES) { sobra.push({ id, p }); continue; }
    (manter[id] = manter[id] || []).push({ ...p, texto: mascararCpf(String(p.texto || "").slice(0, 6000)), contexto: p.contexto ? mascararCpf(String(p.contexto).slice(0, 3000)) : p.contexto });
  }
  return { manter, sobra };
}

// Aviso que saiu da fila sem IA não some calado: vai para a revisão.
const revisaoDaSobra = (sobra) => sobra.map(({ id, p }) => ({ fonte: id, titulo: p.titulo, orgao: p.orgao?.nome, link: p.linkOficial, publicacao: p.publicacao, motivo: "IA sem cota", inserido: false, campos: {} }));

const fatiaIa = (restantes, ufsQueFaltam) => Math.ceil(restantes / Math.max(1, ufsQueFaltam));

// A cada hora a fila começa numa UF diferente: se o tempo acabar, não são sempre as mesmas que ficam de fora.
function emRodizio(lista, agora = Date.now()) {
  const k = lista.length ? Math.floor(agora / 3600000) % lista.length : 0;
  return [...lista.slice(k), ...lista.slice(0, k)];
}

function contarPorFonte(linhas) {
  const n = {};
  for (const l of linhas) n[l.dado.fonteId] = (n[l.dado.fonteId] || 0) + 1;
  return n;
}

// Ordem de propósito: fila e revisão antes, "já lido" por último. Se um blob falhar, o erro sobe antes de marcar as
// matérias como lidas; a próxima rodada as relê e o aviso repetido com a fila é ignorado (processarDiario).
async function salvarEstado(banco, { lidos, revisao: revisaoDaRodada, status, pendentes }) {
  const { manter, sobra } = podarPendentes(pendentes);
  await banco.salvarBlob("dados_robo", BLOB_PENDENTES, manter);
  const revisao = [...revisaoDaRodada, ...revisaoDaSobra(sobra)];
  const anterior = (await banco.buscarBlob("dados_robo", BLOB_REVISAO)) || [];
  const vistos = new Set(revisao.map((r) => r.link));
  await banco.salvarBlob("dados_robo", BLOB_REVISAO, [...revisao, ...anterior.filter((r) => !vistos.has(r.link) && r.publicacao >= am.diasAtras(30))].slice(0, MAX_REVISAO));
  await banco.salvarBlob("dados_robo", BLOB_STATUS, status);
  const corte = am.diasAtras(DIAS_GUARDAR_LIDOS);
  await banco.salvarBlob("dados_robo", BLOB_LIDOS, Object.fromEntries(Object.entries(lidos).map(([id, m]) => [id, Object.fromEntries(Object.entries(m).filter(([, d]) => d >= corte))])));
}

async function main() {
  const temChave = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!SIMULAR && !temChave) require("./supabase_dados").chaveServico();
  const banco = temChave ? require("./supabase_dados") : null;
  const slugs = (process.env.DIARIOS_MUNICIPAIS || [...ASSOCIACOES.map((a) => a[0]), ...Object.keys(DIARIOS_PROPRIOS)].join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const lidos = (!SIMULAR && banco && (await banco.buscarBlob("dados_robo", BLOB_LIDOS))) || {};
  const pendentes = (!SIMULAR && banco && (await banco.buscarBlob("dados_robo", BLOB_PENDENTES))) || {};
  const ia = { apiKey: process.env.GEMINI_API_KEY || "", restantes: MAX_IA, uso: { chamadas: 0, entrada: 0, saida: 0 } };
  console.log(`Diários municipais: ${slugs.join(", ")}. ${SIMULAR ? "SIMULAR=1 (nada é gravado)." : ""} IA: ${ia.apiKey ? `ligada (até ${MAX_IA})` : "desligada"}.`);

  const status = {};
  const revisao = [];
  const gravar = [];
  const fila = emRodizio(Object.entries(diariosPorUf(slugs)));
  // Rodada manual com só alguns diários não apaga a fila de retomada dos outros.
  const pedidos = new Set(fila.flatMap(([, d]) => Object.keys(d)));
  const proximos = Object.fromEntries(Object.entries(pendentes).filter(([id]) => !pedidos.has(id)));
  for (const [i, [uf, diarios]] of fila.entries()) {
    // Fatia da IA para esta UF: o que sobrou dividido pelas UFs que faltam (sobra de uma UF passa para as seguintes).
    ia.restantesUf = fatiaIa(ia.restantes, fila.length - i);
    if (am.tempoRestanteMs() < MIN_POR_UF_MS) {
      console.log(`::warning::Sem tempo para ${uf} (${Object.keys(diarios).join(", ")}); fica para a próxima rodada.`);
      for (const id of Object.keys(diarios)) {
        status[id] = { ok: true, pulado: "sem tempo" };
        manterPendentes({ pendentes, proximos }, id);
      }
      continue;
    }
    const r = await processarUf(uf, diarios, { banco, lidos, ia, pendentes, proximos });
    Object.assign(status, r.status);
    revisao.push(...r.revisao);
    gravar.push(...r.gravar);
  }
  const nPendentes = Object.values(proximos).reduce((n, l) => n + l.length, 0);
  console.log(`\nAvisos abertos que entrariam no painel: ${gravar.length} ${JSON.stringify(contarPorFonte(gravar))}. Revisão: ${revisao.length}. Para a próxima rodada (sem IA): ${nPendentes}. IA: ${JSON.stringify(ia.uso)}.`);
  // Modo seco: alguns de cada diário, com link, para conferir sem abrir o banco.
  if (SIMULAR) am.imprimirExemplos(Object.keys(contarPorFonte(gravar)).flatMap((f) => gravar.filter((l) => l.dado.fonteId === f).slice(0, 4)), 40);
  if (!SIMULAR) await salvarEstado(banco, { lidos, revisao, pendentes: proximos, status: { em: new Date().toISOString(), diarios: status, ia: ia.uso, gravados: gravar.length, pendentes: nPendentes } });
  process.exitCode = am.codigoSaida(status, Object.keys(status));
}

if (require.main === module) {
  main().catch((e) => { console.error("Erro fatal no robô dos diários municipais:", e); process.exit(1); });
}

module.exports = { ASSOCIACOES, DIARIOS_PROPRIOS, diariosPorUf, urlsRetencao, processarUf, emRodizio, fatiaIa, podarPendentes, salvarEstado };
