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
// Fonte (26/12/2026): ZIP diario do download em lote da CGU (dadosabertos-download.cgu.gov.br, publico, sem chave),
// o mesmo caminho de scripts/coletar_sancoes_cgu.js. Por que nao a API /convenios: o filtro dataInicial/dataFinal
// e a "data de referencia" = data de CARGA da base. Em 11/12 o Portal recarregou o cadastro inteiro nessa data
// (run 52007160492: AC, AL e AM com 100+ paginas num dia so) e em qualquer outro dia a resposta e vazia, por isso
// o robo deu 0 de 30/09 a 26/12. A API nao filtra por data de publicacao; o CSV traz "DATA PUBLICACAO" e o numero.
// Fica do ZIP so o convenio publicado nos DIAS_JANELA dias anteriores a data do arquivo.
// A API (token) so serve para completar o numero de registro antigo (completarNumeros), se o token existir.
//
// Uso: node scripts/coletar_convenios.js
// Variaveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY -> obrigatoria (grava dados_robo / convenios)
//   TRANSPARENCIA_TOKEN       -> opcional, so para completarNumeros
//   RETENCAO_DIAS=730         -> quanto historico manter acumulado, pela data de publicacao (padrao 24 meses)
//   LIMITE_MINUTOS=13         -> orcamento de tempo total do robo (padrao 13 min)
//   DIAS_JANELA=45            -> convenios publicados ate quantos dias antes da data do arquivo
//   DIAS_PROCURA_ARQUIVO=30   -> quantos dias para tras procurar o ZIP mais recente (so o ultimo fica no ar)

const TOKEN = process.env.TRANSPARENCIA_TOKEN;
const RETENCAO_DIAS = parseInt(process.env.RETENCAO_DIAS || "730", 10);
const LIMITE_MINUTOS = parseFloat(process.env.LIMITE_MINUTOS || "13");
const LIMITE_MS = LIMITE_MINUTOS * 60 * 1000;
// A base chega com semanas de atraso (em 26/12/2026 o ZIP mais novo era de 11/12): a janela conta da data do arquivo.
const DIAS_JANELA = parseInt(process.env.DIAS_JANELA || "45", 10);
const DIAS_PROCURA_ARQUIVO = parseInt(process.env.DIAS_PROCURA_ARQUIVO || "30", 10);
const RETENTAR_NUMERO_DIAS = 7;
const BASE_URL = "https://api.portaldatransparencia.gov.br/api-de-dados";

const inicioExecucao = Date.now();
function tempoRestanteMs() {
  return LIMITE_MS - (Date.now() - inicioExecucao);
}

function paraIso(dataBr) {
  if (!dataBr) return null;
  const iso = String(dataBr).match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const m = String(dataBr).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

// Zero calado nunca mais: sem arquivo, CSV vazio ou nenhum convenio na janela deixa o job vermelho.
function deveFalhar({ dataArquivo, linhasLidas, naJanela }) {
  if (!dataArquivo) return `nenhum ZIP de convenios publicado nos ultimos ${DIAS_PROCURA_ARQUIVO} dias`;
  if (!linhasLidas) return `ZIP de ${dataArquivo} sem nenhuma linha de convenio`;
  if (!naJanela) return `nenhum convenio publicado nos ${DIAS_JANELA} dias anteriores a ${dataArquivo}`;
  return null;
}

const NAO_ENCONTRADO = Symbol("nao-encontrado");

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
        if (avisar404 && resp.status === 404) return NAO_ENCONTRADO;
        // Loga so status e caminho: o token vai no cabecalho e nunca aparece aqui.
        console.error(`[convenios] HTTP ${resp.status} em ${caminho}` + (resp.status === 401 ? " (token TRANSPARENCIA_TOKEN invalido)." : "."));
        return null;
      }
      const texto = await resp.text();
      // /convenios/id responde 200 sem corpo para id que o Portal não detalha: com avisar404, conta como "não encontrado", não falha.
      if (!texto && avisar404) return NAO_ENCONTRADO;
      if (!texto) { console.error(`[convenios] HTTP ${resp.status} sem corpo em ${caminho}.`); return null; }
      return JSON.parse(texto);
    } catch (e) {
      if (i === tentativas - 1) {
        console.error(`[convenios] Falha em ${caminho}: ${e.name} ${e.message}`.slice(0, 300));
        return null;
      }
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  console.error(`[convenios] Desisti de ${caminho} apos ${tentativas} tentativas com 429.`);
  return null;
}

const { buscarBlob, salvarBlob } = require("./supabase_dados");

// Numero do convenio e a chave do Portal e vem no ZIP e na API: o mesmo convenio das duas fontes vira um registro so.
function chaveConvenio(r) {
  if (r.numero) return `n:${r.numero}`;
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

const { baixarZip, inflarComTeto, lerCsv, valorBr } = require("./coletar_sancoes_cgu");
const AdmZip = require("adm-zip");

const MAX_BYTES_CSV = 600 * 1024 * 1024; // 20261211_Convenios.csv tem 349 MB

// ZIP traz Convenios.csv e Convenios_OrdensBancarias.csv: so o primeiro interessa.
function csvConveniosDoZip(buf) {
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error("resposta nao e ZIP");
  const entrada = new AdmZip(buf).getEntries().find((e) => /_Convenios\.csv$/i.test(e.entryName));
  if (!entrada) throw new Error("ZIP sem *_Convenios.csv (layout da CGU mudou?)");
  if (entrada.header.size > MAX_BYTES_CSV) throw new Error("CSV grande demais");
  return inflarComTeto(entrada, MAX_BYTES_CSV);
}

// O CSV inteiro decodificado de uma vez passa de 300 milhoes de caracteres: le em blocos cortados no fim de linha.
// shortcut: corta em "\n" fora de aspas assumindo que nenhum campo tem quebra de linha (conferido em 20261211: 0 de 625.724
// linhas); campo com quebra vira linha invalida e aparece no log.
function* blocosDeLinhas(buf, tamanho = 8 * 1024 * 1024) {
  for (let i = 0; i < buf.length;) {
    let fim = Math.min(i + tamanho, buf.length);
    if (fim < buf.length) { const nl = buf.indexOf(0x0a, fim); fim = nl < 0 ? buf.length : nl + 1; }
    yield buf.subarray(i, fim);
    i = fim;
  }
}

// Bytes do CSV (Windows-1252) -> convenios publicados de `desdeIso` em diante, no formato do blob.
function lerConvenios(bytes, desdeIso) {
  const decoder = new TextDecoder("windows-1252");
  let col = null, total = 0, invalidas = 0;
  const registros = [];
  for (const bloco of blocosDeLinhas(bytes)) {
    const linhas = lerCsv(decoder.decode(bloco));
    if (!col) {
      const cab = linhas.shift();
      const idx = (nome) => { const i = cab.indexOf(nome); if (i < 0) throw new Error(`coluna "${nome}" ausente (layout da CGU mudou?)`); return i; };
      col = {
        n: cab.length, numero: idx("NÚMERO CONVÊNIO"), uf: idx("UF"), municipio: idx("NOME MUNICÍPIO"), situacao: idx("SITUAÇÃO CONVÊNIO"),
        processo: idx("NÚMERO PROCESSO DO CONVÊNIO"), objeto: idx("OBJETO DO CONVÊNIO"), orgao: idx("NOME ÓRGÃO CONCEDENTE"),
        ug: idx("NOME UG CONCEDENTE"), convenente: idx("NOME CONVENENTE"), tipo: idx("TIPO INSTRUMENTO"), valor: idx("VALOR CONVÊNIO"),
        liberado: idx("VALOR LIBERADO"), publicacao: idx("DATA PUBLICAÇÃO"), inicio: idx("DATA INÍCIO VIGÊNCIA"),
        fimVig: idx("DATA FINAL VIGÊNCIA"), contrapartida: idx("VALOR CONTRAPARTIDA"), ultimaLib: idx("DATA ÚLTIMA LIBERAÇÃO"),
      };
    }
    for (const l of linhas) {
      if (l.length !== col.n) { invalidas += 1; continue; }
      total += 1;
      const dataPublicacao = paraIso(l[col.publicacao]);
      if (!dataPublicacao || dataPublicacao < desdeIso) continue;
      const t = (i) => (l[i] || "").trim();
      registros.push({
        id: null,
        numero: t(col.numero),
        numeroProcesso: t(col.processo),
        objeto: t(col.objeto),
        situacao: t(col.situacao),
        tipoInstrumento: t(col.tipo),
        convenente: t(col.convenente),
        orgao: t(col.orgao),
        unidadeGestora: t(col.ug),
        municipio: t(col.municipio),
        uf: t(col.uf),
        valor: valorBr(l[col.valor]) || 0,
        valorLiberado: valorBr(l[col.liberado]) || 0,
        valorContrapartida: valorBr(l[col.contrapartida]) || 0,
        dataPublicacao,
        dataInicioVigencia: paraIso(l[col.inicio]),
        dataFinalVigencia: paraIso(l[col.fimVig]),
        dataUltimaLiberacao: paraIso(l[col.ultimaLib]),
      });
    }
  }
  return { registros, total, invalidas };
}

// Funde com o que ja havia e poda pela DATA DE PUBLICACAO (nunca pela de referencia/carga).
// Sem data de publicacao valida nao da pra provar que esta na retencao: sai (eram os registros da carga de 11/12 via API).
function fundirEPodar(existentes, novos, hoje, retencaoDias = RETENCAO_DIAS) {
  const mapa = new Map();
  for (const r of existentes || []) mapa.set(chaveConvenio(r), r);
  for (const r of novos) {
    const antigo = mapa.get(chaveConvenio(r));
    mapa.set(chaveConvenio(r), { ...antigo, ...r, id: r.id || antigo?.id || null }); // ZIP nao tem o id da API: preserva
  }
  const limite = new Date(hoje.getTime() - retencaoDias * 864e5).toISOString().slice(0, 10);
  const registros = [];
  let podados = 0;
  for (const r of mapa.values()) {
    const d = paraIso(r.dataPublicacao);
    if (d && d >= limite) registros.push(r); else podados += 1;
  }
  return { registros, podados };
}

const isoDe = (aaaammdd) => `${aaaammdd.slice(0, 4)}-${aaaammdd.slice(4, 6)}-${aaaammdd.slice(6)}`;

// Procura do dia de hoje (Brasilia) para tras o ZIP mais recente; so ele fica no ar (os outros dao 403).
async function baixarUltimoZip(hoje, dias = DIAS_PROCURA_ARQUIVO, opcoes = {}) {
  for (let i = 0; i < dias; i++) {
    const dia = new Date(hoje.getTime() - 3 * 36e5 - i * 864e5).toISOString().slice(0, 10).replaceAll("-", "");
    const zip = await baixarZip("Convenios", dia, opcoes);
    if (zip) return { dia, zip };
  }
  return { dia: null, zip: null };
}

async function coletarConvenios(hoje = new Date()) {
  const existentes = await buscarBlob("dados_robo", "convenios");
  const anteriores = existentes && Array.isArray(existentes.registros) ? existentes.registros : [];

  const { dia, zip } = await baixarUltimoZip(hoje);
  let novos = [], total = 0, invalidas = 0, desde = null;
  if (zip) {
    desde = new Date(Date.parse(isoDe(dia)) - DIAS_JANELA * 864e5).toISOString().slice(0, 10);
    ({ registros: novos, total, invalidas } = lerConvenios(csvConveniosDoZip(zip), desde));
    console.log(`[convenios] ZIP ${dia}: ${total} linha(s) no cadastro, ${novos.length} publicada(s) desde ${desde}, ${invalidas} invalida(s).`);
    if (invalidas) console.warn(`[convenios] ${invalidas} linha(s) invalida(s) no CSV (campo com quebra de linha ou layout mudou).`);
  }

  const { registros, podados } = fundirEPodar(anteriores, novos, hoje);
  if (TOKEN) {
    const completados = await completarNumeros(registros);
    console.log(`[convenios] Numero do convenio completado em ${completados} registro(s) antigo(s).`);
  }

  console.log(
    `[convenios] Concluido: ${novos.length} na janela do ZIP ${dia || "(nenhum)"}. ` +
    `Total apos fundir/podar (retencao ${RETENCAO_DIAS}d pela data de publicacao): ${registros.length} registros, ${podados} podado(s).`
  );

  const motivoFalha = deveFalhar({ dataArquivo: dia, linhasLidas: total, naJanela: novos.length });
  return { motivoFalha, blob: {
    // Sem ZIP novo: mantém a data anterior, para o painel não dizer "atualizada hoje" com dado parado.
    atualizadoEm: zip ? new Date().toISOString() : existentes?.atualizadoEm || null,
    // Mesmo formato DD/MM/AAAA de antes: dataInicial/dataFinal = janela de publicacao coberta pelo ZIP.
    dataInicial: desde ? desde.split("-").reverse().join("/") : existentes?.dataInicial || null,
    dataFinal: dia ? isoDe(dia).split("-").reverse().join("/") : existentes?.dataFinal || null,
    dataArquivo: dia || existentes?.dataArquivo || null,
    retencaoDias: RETENCAO_DIAS,
    parcial: !zip,
    totalRegistros: registros.length,
    registros,
  } };
}

async function main() {
  if (!TOKEN) console.warn("[convenios] TRANSPARENCIA_TOKEN ausente: coleta segue pelo ZIP, sem completar numeros antigos.");
  console.log(`Iniciando coleta de convenios/repasses. Janela: ${DIAS_JANELA} dias. Retencao: ${RETENCAO_DIAS} dias.`);

  const { blob, motivoFalha } = await coletarConvenios();
  // Grava mesmo com falha: o blob ja vem fundido com os registros anteriores.
  await salvarBlob("dados_robo", "convenios", blob);
  console.log("Gravado no Supabase (dados_robo / convenios).");
  if (motivoFalha) {
    console.error(`ERRO: coleta de convenios sem dado novo - ${motivoFalha}.`);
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

module.exports = { completarNumeros, deveFalhar, paraIso, lerConvenios, csvConveniosDoZip, blocosDeLinhas, fundirEPodar, baixarUltimoZip, chaveConvenio };
