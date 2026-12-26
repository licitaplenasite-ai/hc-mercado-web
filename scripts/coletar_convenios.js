// Robo de coleta de CONVENIOS e REPASSES federais (Portal da Transparencia) para o
// HC Licitacoes. Roda no GitHub Actions (cron diario) e grava data/convenios.json.
//
// Por que isso e diferente da lista de "licitacoes federais" que a aba Portal da
// Transparencia mostrava antes: convenio/repasse e dinheiro que um orgao federal
// libera pra um municipio/entidade executar uma obra ou servico. Quando um municipio
// recebe um convenio novo, e um sinal forte de que uma licitacao pra executar aquilo
// tende a aparecer NO PNCP dali a algumas semanas/meses. Ou seja: e um radar de
// demanda futura, dado que nenhuma outra aba do site cobre hoje (o PNCP so mostra a
// licitacao quando ela ja foi publicada, nao o repasse que a origina).
//
// Endpoint: GET /api-de-dados/convenios (aceita uf, dataInicial/dataFinal, direto -
// nao exige codigoOrgao como o endpoint de licitacoes exigia).
//
// Uso: node scripts/coletar_convenios.js
// Variavel de ambiente obrigatoria:
//   TRANSPARENCIA_TOKEN  -> mesma chave ja usada em coletar_transparencia.js
// Variaveis opcionais:
//   RETENCAO_DIAS=730        -> quanto historico manter acumulado (padrao 24 meses)
//   LIMITE_MINUTOS=13        -> orcamento de tempo total do robo (padrao 13 min)
//   DIAS_JANELA=45           -> quantos dias para tras varrer em TODA execucao (padrao 45)

const TOKEN = process.env.TRANSPARENCIA_TOKEN;
const RETENCAO_DIAS = parseInt(process.env.RETENCAO_DIAS || "730", 10);
const LIMITE_MINUTOS = parseFloat(process.env.LIMITE_MINUTOS || "13");
const LIMITE_MS = LIMITE_MINUTOS * 60 * 1000;
// A base de convenios do Portal chega com semanas de atraso (em 26/12/2026 o download mais novo era de 11/12).
// A janela antiga (ultima dataFinal - 3 dias) so olhava dias ainda vazios e deu 0 de 30/09 a 26/12 sem erro.
const DIAS_JANELA = parseInt(process.env.DIAS_JANELA || "45", 10);
const PAUSA_MS = 700; // ~85 req/min, abaixo do limite de ~90/min do Portal (token compartilhado)
const TETO_PAGINAS = 100; // por dia (ou por dia+UF); dia que bate no teto e refeito por UF
const TAMANHO_PAGINA = 15; // a API devolve 15 por pagina: menos que isso e a ultima
const RETENTAR_NUMERO_DIAS = 7;
const UFS = ["AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO", "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR", "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO"];
const BASE_URL = "https://api.portaldatransparencia.gov.br/api-de-dados";

const inicioExecucao = Date.now();
function tempoRestanteMs() {
  return LIMITE_MS - (Date.now() - inicioExecucao);
}

function fmtDataBR(d) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function paraIso(dataBr) {
  if (!dataBr) return null;
  const iso = String(dataBr).match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const m = String(dataBr).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function diasUteis(inicio, fim) {
  let n = 0;
  for (const d = new Date(inicio); d <= fim; d.setDate(d.getDate() + 1)) if (d.getDay() % 6 !== 0) n += 1;
  return n;
}

// Zero calado nunca mais: nenhuma pagina numa janela com mais de 1 dia util, ou nenhuma resposta ok, deixa o job vermelho.
function deveFalhar({ paginas, diasUteisJanela, respostasOk, respostasFalha }) {
  if (respostasOk === 0 && respostasFalha > 0) return "todas as respostas da API vieram com erro";
  if (paginas === 0 && diasUteisJanela > 1) return `0 pagina(s) lida(s) em ${diasUteisJanela} dia(s) util(eis)`;
  return null;
}

const NAO_ENCONTRADO = Symbol("nao-encontrado");
const respostas = { ok: 0, falha: 0 };

// `avisar404`: devolve NAO_ENCONTRADO em vez de null quando o Portal responde 404 (id que sumiu), pra quem precisa distinguir de falha de rede.
async function fetchApi(caminho, tentativas = 3, avisar404 = false) {
  const url = `${BASE_URL}${caminho}`;
  for (let i = 0; i < tentativas; i++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      const resp = await fetch(url, {
        headers: { Accept: "application/json", "chave-api-dados": TOKEN },
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (resp.status === 429) {
        console.warn(`[convenios] HTTP 429 (limite) em ${caminho}, tentativa ${i + 1}/${tentativas}.`);
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
        continue;
      }
      if (!resp.ok) {
        if (avisar404 && resp.status === 404) { respostas.ok += 1; return NAO_ENCONTRADO; }
        respostas.falha += 1;
        // Loga so status e caminho: o token vai no cabecalho e nunca aparece aqui.
        console.error(`[convenios] HTTP ${resp.status} em ${caminho}` + (resp.status === 401 ? " (token TRANSPARENCIA_TOKEN invalido)." : "."));
        return null;
      }
      const texto = await resp.text();
      // /convenios/id responde 200 sem corpo para id que o Portal não detalha: com avisar404, conta como "não encontrado", não falha.
      if (!texto && avisar404) { respostas.ok += 1; return NAO_ENCONTRADO; }
      if (!texto) { respostas.falha += 1; console.error(`[convenios] HTTP ${resp.status} sem corpo em ${caminho}.`); return null; }
      const json = JSON.parse(texto);
      respostas.ok += 1;
      return json;
    } catch (e) {
      if (i === tentativas - 1) {
        respostas.falha += 1;
        console.error(`[convenios] Falha em ${caminho}: ${e.name} ${e.message}`.slice(0, 300));
        return null;
      }
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  respostas.falha += 1;
  console.error(`[convenios] Desisti de ${caminho} apos ${tentativas} tentativas com 429.`);
  return null;
}

const { buscarBlob, salvarBlob } = require("./supabase_dados");

function chaveConvenio(r) {
  return r.id || `${r.numeroProcesso}|${r.convenente}|${r.dataPublicacao}`;
}

// Registro gravado antes de 23/11 nao tem `numero` (o link direto do Portal e /convenios/<numero>) e a
// coleta so revisita os ultimos DIAS_JANELA: sem isso o link desses caia na tela de pesquisa.
// Completa pelo id (/convenios/id), aos poucos, dentro do orcamento de tempo; o que faltar fica pra proxima rodada.
// Pausa entre chamadas: o Portal limita ~90 req/min de dia (700 ms ≈ 85/min) e o token é o mesmo do pagômetro.
// So `null` (rede/429/erro HTTP) conta falha; resposta sem número marca `numeroTentadoEm` pra fila não travar nele.
// A marca vence em RETENTAR_NUMERO_DIAS: uma instabilidade do Portal não condena o registro para sempre.
async function completarNumeros(registros, pausaMs = 700, agora = Date.now()) {
  let completados = 0;
  let falhasSeguidas = 0;
  const validadeMs = RETENTAR_NUMERO_DIAS * 24 * 60 * 60 * 1000;
  for (const r of registros) {
    if (r.numero || !r.id) continue;
    if (r.numeroTentadoEm && agora - Date.parse(r.numeroTentadoEm) < validadeMs) continue;
    if (tempoRestanteMs() < 15000) break;
    if (falhasSeguidas >= 3) {
      console.warn("[convenios] Completar número parou: 3 falhas seguidas da API (rede ou limite 429).");
      break;
    }
    if (pausaMs) await new Promise((res) => setTimeout(res, pausaMs));
    const item = await fetchApi(`/convenios/id?id=${encodeURIComponent(r.id)}`, 3, true);
    if (!item) { falhasSeguidas += 1; continue; }
    falhasSeguidas = 0;
    const numero = item !== NAO_ENCONTRADO && item.dimConvenio && item.dimConvenio.numero;
    delete r.numeroTentado; // marca antiga, permanente
    if (!numero) { r.numeroTentadoEm = new Date(agora).toISOString(); continue; }
    delete r.numeroTentadoEm;
    r.numero = String(numero);
    completados += 1;
  }
  return completados;
}

function paraRegistro(item) {
  const localidade = item.localidadePessoa || {};
  const municipioConv = item.municipioConvenente || {};
  // A API devolve "convenente" e "tipoInstrumento" como OBJETOS (nao strings) -
  // precisa extrair o campo textual de dentro deles.
  const tipoInstrumentoDesc = (item.tipoInstrumento && item.tipoInstrumento.descricao) || "";
  const convenenteNome = (item.convenente && (item.convenente.nome || item.convenente.razaoSocialReceita)) || "";
  return {
    id: item.id || null,
    // Numero SIAFI do convenio: e ele que a pagina publica do Portal usa (/convenios/<numero>); o id da API da 404 la.
    numero: (item.dimConvenio && item.dimConvenio.numero) || "",
    numeroProcesso: item.numeroProcesso || "",
    objeto: (item.dimConvenio && item.dimConvenio.objeto) || tipoInstrumentoDesc || "",
    situacao: item.situacao || "",
    tipoInstrumento: tipoInstrumentoDesc,
    convenente: convenenteNome,
    orgao: (item.orgao && item.orgao.nome) || "",
    unidadeGestora: (item.unidadeGestora && item.unidadeGestora.nome) || "",
    municipio: municipioConv.nomeIBGE || localidade.municipio || "",
    uf: (municipioConv.uf && municipioConv.uf.sigla) || localidade.uf || "",
    valor: Number(item.valor || 0),
    valorLiberado: Number(item.valorLiberado || 0),
    valorContrapartida: Number(item.valorContrapartida || 0),
    dataPublicacao: paraIso(item.dataPublicacao),
    dataInicioVigencia: paraIso(item.dataInicioVigencia),
    dataFinalVigencia: paraIso(item.dataFinalVigencia),
    dataUltimaLiberacao: paraIso(item.dataUltimaLiberacao),
  };
}

// Pagina um dia (opcionalmente so uma UF) ate a pagina curta ou o teto.
// IMPORTANTE: a API /convenios exige "Periodo de no maximo 1 dia" (limite documentado
// no proprio Swagger). Uma janela maior nao da erro - devolve lista vazia.
async function varrerDia(diaBr, uf, pausaMs) {
  const res = { itens: [], paginas: 0, noTeto: false, falhou: false, semTempo: false };
  for (let pagina = 1; ; pagina++) {
    if (pagina > TETO_PAGINAS) { res.noTeto = true; break; }
    if (tempoRestanteMs() < 15000) { res.semTempo = true; break; }
    if (pausaMs) await new Promise((r) => setTimeout(r, pausaMs));
    const dados = await fetchApi(`/convenios?dataInicial=${diaBr}&dataFinal=${diaBr}${uf ? `&uf=${uf}` : ""}&pagina=${pagina}`);
    if (dados === null) { res.falhou = true; break; }
    if (!Array.isArray(dados)) {
      console.error(`[convenios] Resposta fora do formato (nao e lista) em ${diaBr}${uf ? ` ${uf}` : ""} pagina ${pagina}: ${JSON.stringify(dados).slice(0, 200)}`);
      break;
    }
    if (dados.length === 0) break;
    res.paginas += 1;
    for (const item of dados) res.itens.push(paraRegistro(item));
    if (dados.length < TAMANHO_PAGINA) break;
  }
  return res;
}

// Dia que bate no teto (o Portal joga a carga inteira na mesma data de referencia) e refeito UF por UF, cada uma com seu teto.
async function coletarDia(diaBr, pausaMs = PAUSA_MS) {
  const geral = await varrerDia(diaBr, null, pausaMs);
  if (!geral.noTeto) return { ...geral, ufsNoTeto: [] };
  console.warn(`[convenios] ${diaBr} bateu no teto de ${TETO_PAGINAS} paginas; refazendo por UF.`);
  const res = { itens: geral.itens, paginas: geral.paginas, noTeto: true, falhou: false, semTempo: false, ufsNoTeto: [] };
  for (const uf of UFS) {
    const r = await varrerDia(diaBr, uf, pausaMs);
    res.itens.push(...r.itens);
    res.paginas += r.paginas;
    if (r.noTeto) { res.ufsNoTeto.push(uf); console.warn(`[convenios] ${diaBr} ${uf} tambem bateu no teto de ${TETO_PAGINAS} paginas.`); }
    if (r.falhou) res.falhou = true;
    if (r.semTempo) { res.semTempo = true; break; }
  }
  return res;
}

// De hoje para tras: o mais recente primeiro. Falha (null) pula so aquele dia; sem tempo, para a janela.
async function varrerJanela(hoje, dias, pausaMs = PAUSA_MS) {
  const out = { novos: [], paginas: 0, diasVarridos: 0, parcial: false, diasNoTeto: [], diasComFalha: [] };
  for (let i = 0; i <= dias; i++) {
    const cursor = new Date(hoje);
    cursor.setDate(cursor.getDate() - i);
    const diaBr = fmtDataBR(cursor);
    const r = await coletarDia(diaBr, pausaMs);
    out.novos.push(...r.itens);
    out.paginas += r.paginas;
    if (r.paginas) console.log(`[convenios] ${diaBr}: ${r.paginas} pagina(s), ${r.itens.length} registro(s).`);
    if (r.noTeto) out.diasNoTeto.push(r.ufsNoTeto.length ? `${diaBr} (UFs no teto: ${r.ufsNoTeto.join(",")})` : diaBr);
    if (r.falhou) { out.parcial = true; out.diasComFalha.push(diaBr); }
    if (r.semTempo) { out.parcial = true; break; }
    out.diasVarridos += 1;
  }
  if (out.diasNoTeto.length) console.warn(`[convenios] Dias que bateram no teto: ${out.diasNoTeto.join("; ")}.`);
  if (out.diasComFalha.length) console.warn(`[convenios] Dias pulados por falha da API: ${out.diasComFalha.join(", ")}.`);
  return out;
}

// Varre /convenios pra TODO o Brasil (sem restringir UF) dentro da janela de datas,
// pra caber no proposito nacional do site (nao so Manaus/AM).
async function coletarConvenios() {
  const existentes = await buscarBlob("dados_robo", "convenios");
  const hoje = new Date();

  const inicio = new Date(hoje.getTime() - DIAS_JANELA * 24 * 60 * 60 * 1000);
  const dataInicial = fmtDataBR(inicio);
  const dataFinal = fmtDataBR(hoje);

  const { novos, paginas: paginasVarridas, diasVarridos, parcial } = await varrerJanela(hoje, DIAS_JANELA);

  const mapa = new Map();
  if (existentes && Array.isArray(existentes.registros)) {
    for (const r of existentes.registros) mapa.set(chaveConvenio(r), r);
  }
  for (const r of novos) mapa.set(chaveConvenio(r), r);

  const limiteRetencao = new Date(hoje.getTime() - RETENCAO_DIAS * 24 * 60 * 60 * 1000);
  const registros = Array.from(mapa.values()).filter((r) => {
    if (!r.dataPublicacao) return true;
    const d = new Date(r.dataPublicacao);
    return isNaN(d) || d >= limiteRetencao;
  });

  const completados = await completarNumeros(registros);
  console.log(`[convenios] Numero do convenio completado em ${completados} registro(s) antigo(s).`);

  console.log(
    `[convenios] Concluido: ${novos.length} vistos nesta execucao (${diasVarridos} dia(s), ${paginasVarridas} pagina(s), parcial=${parcial}). ` +
    `Total acumulado apos fundir/podar (retencao ${RETENCAO_DIAS}d): ${registros.length} registros.`
  );

  const motivoFalha = deveFalhar({ paginas: paginasVarridas, diasUteisJanela: diasUteis(inicio, hoje), respostasOk: respostas.ok, respostasFalha: respostas.falha });
  return { motivoFalha, blob: {
    atualizadoEm: new Date().toISOString(),
    dataInicial,
    dataFinal,
    retencaoDias: RETENCAO_DIAS,
    parcial,
    totalRegistros: registros.length,
    registros,
  } };
}

async function main() {
  if (!TOKEN) {
    console.error("ERRO FATAL: variavel TRANSPARENCIA_TOKEN nao configurada.");
    process.exit(1);
  }

  console.log(`Iniciando coleta de convenios/repasses. Retencao: ${RETENCAO_DIAS} dias. Orcamento: ${LIMITE_MINUTOS} min.`);

  const { blob, motivoFalha } = await coletarConvenios();
  // Grava mesmo com falha: o blob ja vem fundido com os registros anteriores, nada se perde.
  await salvarBlob("dados_robo", "convenios", blob);
  console.log("Gravado no Supabase (dados_robo / convenios).");
  if (motivoFalha) {
    console.error(`ERRO: coleta de convenios sem dado novo - ${motivoFalha}. Respostas ok=${respostas.ok}, com erro=${respostas.falha}.`);
    process.exit(1);
  }
  console.log("Coleta finalizada com sucesso.");
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Erro fatal no robo de coleta:", e);
    process.exit(1);
  });
}

module.exports = { completarNumeros, deveFalhar, diasUteis, paraIso, coletarDia, varrerJanela };
