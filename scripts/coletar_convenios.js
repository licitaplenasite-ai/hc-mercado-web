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
//   DIAS_HISTORICO_INICIAL=60 -> na 1a execucao, quantos dias varrer (padrao 60)

const TOKEN = process.env.TRANSPARENCIA_TOKEN;
const RETENCAO_DIAS = parseInt(process.env.RETENCAO_DIAS || "730", 10);
const LIMITE_MINUTOS = parseFloat(process.env.LIMITE_MINUTOS || "13");
const LIMITE_MS = LIMITE_MINUTOS * 60 * 1000;
const DIAS_HISTORICO_INICIAL = parseInt(process.env.DIAS_HISTORICO_INICIAL || "60", 10);
const FOLGA_DIAS = 3;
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
  const m = String(dataBr).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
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
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
        continue;
      }
      if (!resp.ok) {
        if (avisar404 && resp.status === 404) return NAO_ENCONTRADO;
        if (resp.status === 401) console.error("ERRO 401: token invalido (TRANSPARENCIA_TOKEN).");
        return null;
      }
      const texto = await resp.text();
      if (!texto) return null;
      return JSON.parse(texto);
    } catch (e) {
      if (i === tentativas - 1) return null;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  return null;
}

const { buscarBlob, salvarBlob } = require("./supabase_dados");

function chaveConvenio(r) {
  return r.id || `${r.numeroProcesso}|${r.convenente}|${r.dataPublicacao}`;
}

// Registro gravado antes de 23/11 nao tem `numero` (o link direto do Portal e /convenios/<numero>) e a
// coleta incremental so revisita os ultimos FOLGA_DIAS: sem isso o link desses caia na tela de pesquisa.
// Completa pelo id (/convenios/id), aos poucos, dentro do orcamento de tempo; o que faltar fica pra proxima rodada.
// Pausa entre chamadas: o Portal limita ~90 req/min de dia (700 ms ≈ 85/min) e o token é o mesmo do pagômetro.
// So `null` (rede/429/erro HTTP) conta falha; resposta sem número marca `numeroTentado` pra fila não travar nele.
async function completarNumeros(registros, pausaMs = 700) {
  let completados = 0;
  let falhasSeguidas = 0;
  for (const r of registros) {
    if (r.numero || !r.id || r.numeroTentado) continue;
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
    if (!numero) { r.numeroTentado = true; continue; }
    r.numero = String(numero);
    completados += 1;
  }
  return completados;
}

// Varre /convenios pra TODO o Brasil (sem restringir UF) dentro da janela de datas,
// pra caber no proposito nacional do site (nao so Manaus/AM). Pagina ate estourar o
// orcamento de tempo ou acabar os resultados.
async function coletarConvenios() {
  const existentes = await buscarBlob("dados_robo", "convenios");
  const hoje = new Date();

  let inicio;
  const primeiraExecucao = !existentes || !Array.isArray(existentes.registros);
  if (!primeiraExecucao && existentes.dataFinal) {
    const [dd, mm, yyyy] = existentes.dataFinal.split("/");
    const dataFinalAnterior = new Date(`${yyyy}-${mm}-${dd}`);
    inicio = new Date(dataFinalAnterior.getTime() - FOLGA_DIAS * 24 * 60 * 60 * 1000);
  } else {
    inicio = new Date(hoje.getTime() - DIAS_HISTORICO_INICIAL * 24 * 60 * 60 * 1000);
  }
  const dataInicial = fmtDataBR(inicio);
  const dataFinal = fmtDataBR(hoje);

  const novos = [];
  let paginasVarridas = 0;
  let diasVarridos = 0;
  let parcial = false;

  // IMPORTANTE: a API /convenios exige "Periodo de no maximo 1 dia" (limite documentado
  // no proprio Swagger). Um dataInicial/dataFinal com uma janela maior nao da erro -
  // simplesmente devolve uma lista vazia, o que mascarava o problema antes. Por isso
  // varremos dia a dia dentro da janela desejada, paginando dentro de cada dia.
  diaLoop:
  for (let cursor = new Date(inicio); cursor <= hoje; cursor.setDate(cursor.getDate() + 1)) {
    const diaBr = fmtDataBR(cursor);
    let pagina = 1;
    while (true) {
      if (tempoRestanteMs() < 15000) { parcial = true; break diaLoop; }
      const dados = await fetchApi(`/convenios?dataInicial=${diaBr}&dataFinal=${diaBr}&pagina=${pagina}`);
      if (dados === null) { parcial = true; break diaLoop; }
      if (!Array.isArray(dados) || dados.length === 0) break;
      paginasVarridas += 1;

      for (const item of dados) {
        const localidade = item.localidadePessoa || {};
        const municipioConv = item.municipioConvenente || {};
        // A API devolve "convenente" e "tipoInstrumento" como OBJETOS (nao strings) -
        // precisa extrair o campo textual de dentro deles.
        const tipoInstrumentoDesc = (item.tipoInstrumento && item.tipoInstrumento.descricao) || "";
        const convenenteNome = (item.convenente && (item.convenente.nome || item.convenente.razaoSocialReceita)) || "";
        novos.push({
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
        });
      }

      if (dados.length < 10) break; // provavelmente ultima pagina desse dia
      pagina += 1;
      if (pagina > 100) break; // trava de seguranca por dia
    }
    diasVarridos += 1;
  }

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

  return {
    atualizadoEm: new Date().toISOString(),
    dataInicial,
    dataFinal,
    retencaoDias: RETENCAO_DIAS,
    parcial,
    totalRegistros: registros.length,
    registros,
  };
}

async function main() {
  if (!TOKEN) {
    console.error("ERRO FATAL: variavel TRANSPARENCIA_TOKEN nao configurada.");
    process.exit(1);
  }

  console.log(`Iniciando coleta de convenios/repasses. Retencao: ${RETENCAO_DIAS} dias. Orcamento: ${LIMITE_MINUTOS} min.`);

  const resultado = await coletarConvenios();
  await salvarBlob("dados_robo", "convenios", resultado);
  console.log("Gravado no Supabase (dados_robo / convenios).");
  console.log("Coleta finalizada com sucesso.");
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Erro fatal no robo de coleta:", e);
    process.exit(1);
  });
}

module.exports = { completarNumeros };
