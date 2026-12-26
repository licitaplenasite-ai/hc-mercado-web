// Adaptador do Anexo 38 do TCE-RN (editais enviados pelos jurisdicionados do RN), contrato em scripts/fontes/README.md.
// É a mesma API pública que o portal Licita Fácil do TCE-RN (https://licitafacil.tce.rn.gov.br/) chama no navegador.
//
// De onde vêm os dados (conferido em 26/12/2026):
//   siaiconsultas.tce.rn.gov.br não tem robots.txt (devolve a página do app) nem pede login/captcha nesta rota.
//   Responde de fora do Brasil (check-host.net, EUA/Alemanha: 200).
//   Mas o runner do GitHub Actions não conecta (26/12/2026, 2 rodadas; ver erroTodasAsListas e o README).
//   1. GET .../api/v1/Anexo38Edital?IdTipoProcedimentoLicitatorio=1&IdModalidadeLicitacaoPublica=<m>
//      Lista TODOS os editais da modalidade desde 2016 (sem paginação nem filtro de data): jurisdicionado, objeto,
//      número/ano, valor orçado, dataPublicacao, idEditalInserido. Sem modalidade, a lista inteira passa de 40 s e
//      13 MB comprimidos; por isso só as modalidades com edital publicado nas últimas semanas (MODALIDADES), ~8 MB
//      comprimidos por rodada. dataPublicacao tem erro de digitação (2027, 2102...): só entra a janela abaixo.
//   2. GET .../api/v1/Anexo38Edital/1/<idEditalInserido>: modalidade exata, situação, data/hora de abertura das
//      propostas (processamentoView.dataAberturaRecebimento) e anexos (edital, TR...) com link https de download.
//      O detalhe traz nome/e-mail de quem enviou e responsáveis: o adaptador não lê esses campos.
//      Lido dentro de listar(), do mais novo para o mais velho, até MAX_DETALHES_RODADA por rodada; o resumo (prazo,
//      link do edital, situação) fica em dados_robo para não reler o que já encerrou. Sem resumo, o edital não entra.
// Deduplicação: sem CNPJ; listar() cruza com o PNCP do RN já gravado (tc_pncp.js) antes de ler o detalhe.
// A API de dados abertos (apidadosabertos.tce.rn.gov.br) respondeu 503 em 26/12/2026.
const { agoraBrasilia } = require("./html_texto");
const { criarCliente } = require("./comum");
const { linhasPncpDaUf, marcarDuplicadosPncp } = require("./tc_pncp");

const API = "https://siaiconsultas.tce.rn.gov.br/api/v1/Anexo38Edital";
// id -> nome no TCE-RN. Em 26/12/2026 só estas tiveram edital publicado desde 20/11 (presencial 8/31: nenhum).
const MODALIDADES = { 9: "Pregão Eletrônico", 32: "SRP - Pregão Eletrônico", 43: "Concorrência Eletrônica", 60: "SRP - Concorrência Eletrônica", 64: "Credenciamento", 3: "Concorrência Presencial" };
const URL_LISTA = (m) => `${API}?IdTipoProcedimentoLicitatorio=1&IdModalidadeLicitacaoPublica=${m}`;
const JANELA_DIAS = 45;
const FOLGA_FUTURO_DIAS = 15;
const PAUSA_MS = 1000; // + 1 s do cliente do robô = 1 pedido a cada 2 s
const FONTE = {
  id: "tce_rn",
  nome: "TCE-RN — Editais dos jurisdicionados do RN (Anexo 38 / Licita Fácil)",
  portal: "Licita Fácil do TCE-RN",
  paginaOficial: "https://licitafacil.tce.rn.gov.br/",
};
const ORGAO = { nome: "Jurisdicionados do Rio Grande do Norte (TCE-RN)", cnpj: null, uf: "RN", municipio: "" };

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);

function itemDaLista(r, modalidade) {
  const [num, ano] = String(r.numeroAnoProcedimento || "").split("/");
  return {
    idExterno: String(r.idEditalInserido),
    aberto: true,
    objeto: r.descricaoObjeto,
    modalidade,
    processo: r.numeroAnoProcessoDespesa ? `${r.numeroAnoProcedimento} (processo ${r.numeroAnoProcessoDespesa})` : r.numeroAnoProcedimento,
    numero: num ? String(Number(num) || num) : null,
    ano: Number(ano) || null,
    publicacao: r.dataPublicacao,
    encerramento: null,
    valorEstimado: typeof r.valorOrcado === "number" && r.valorOrcado > 0 ? r.valorOrcado : null,
    srp: /SRP/.test(modalidade),
    orgao: { nome: r.jurisdicionado, cnpj: null, uf: "RN", municipio: "" },
    procedimento: r.idProcedimentoLicitatorio,
    linkOficial: FONTE.paginaOficial,
    linkEdital: null,
    versao: `${r.dataPublicacao}|${r.valorOrcado}`,
  };
}

// Lista de uma modalidade -> itens publicados entre hoje - JANELA_DIAS e hoje + FOLGA_FUTURO_DIAS.
function filtrarLista(lista, modalidade, hojeIso) {
  if (!Array.isArray(lista)) throw new Error("TCE-RN: a lista de editais não veio como JSON de lista (a API mudou?)");
  const de = somarDias(hojeIso, -JANELA_DIAS);
  const ate = somarDias(hojeIso, FOLGA_FUTURO_DIAS);
  return lista.filter((r) => r.idEditalInserido && String(r.dataPublicacao).slice(0, 10) >= de && String(r.dataPublicacao).slice(0, 10) <= ate).map((r) => itemDaLista(r, modalidade));
}

// Lista grande e lenta (até ~15 s): cliente próprio com prazo maior e 1 tentativa só, para não repetir 5 MB à toa
// (a modalidade que falhar volta na próxima rodada).
const clientePadrao = () => criarCliente({ intervaloMs: 2000, tempoLimiteMs: 90000, tentativas: 1 });

// "10/12/2026" + "09:00" -> "2026-12-10T09:00:00"; sem hora -> "2026-12-10" (só data: o painel e o boletim valem
// até o fim do dia, ver instantePrazo do painel.html); inválida -> null.
function dataHora(data, hora) {
  const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(data || "").trim());
  if (!d) return null;
  const h = /^(\d{1,2}):(\d{2})/.exec(String(hora || ""));
  return h ? `${d[3]}-${d[2]}-${d[1]}T${h[1].padStart(2, "0")}:${h[2]}:00` : `${d[3]}-${d[2]}-${d[1]}`;
}

// Link https do arquivo (o caminho vem com espaço e acento); "%" solto no caminho (decodeURI falha) -> null.
function urlArquivo(url) {
  if (!/^https:\/\//i.test(String(url || ""))) return null;
  try {
    return encodeURI(decodeURI(url));
  } catch {
    return null;
  }
}

// Detalhe da API -> o que fica guardado na memória (sem anexos) + anexos da leitura.
function resumoDoDetalhe(d) {
  const pv = d.processamentoView || {};
  const anexosLidos = (d.anexos || []).filter((a) => a.ativo !== false && urlArquivo(a.caminhoArquivo)).map((a) => ({ nome: (a.tipoDocumentacao && a.tipoDocumentacao.descricaoTipoDocumentacao) || a.nomeArquivoAnexo, url: urlArquivo(a.caminhoArquivo), publicadoEm: null }));
  const edital = anexosLidos.find((a) => /edital|aviso/i.test(a.nome)) || anexosLidos[0];
  const modalidade = d.descricaoModalidadeLicitacao || null;
  return {
    resumo: {
      encerramento: dataHora(pv.dataAberturaRecebimento, pv.horaAberturaRecebimento),
      linkEdital: edital ? edital.url : null,
      modalidade,
      srp: Boolean(d.isSRP) || /SRP/.test(modalidade || ""),
      local: pv.localRecebimento || null,
      fechado: /revog|anul|suspen|cancel|desert|fracass/i.test(d.descricaoSituacaoDivulgacao || ""),
    },
    anexos: anexosLidos,
  };
}

function aplicarResumo(item, r, hojeIso = agoraBrasilia().slice(0, 10)) {
  return {
    ...item,
    modalidade: r.modalidade || item.modalidade,
    srp: r.srp || item.srp,
    encerramento: r.encerramento,
    objeto: r.local ? `${item.objeto} — Local da disputa: ${r.local}` : item.objeto,
    linkEdital: r.linkEdital,
    aberto: item.aberto && !r.fechado && Boolean(r.encerramento) && r.encerramento.slice(0, 10) >= hojeIso,
  };
}

// A lista não tem a data da sessão e a maioria dos editais da janela já abriu: sem memória, o robô releria todo
// detalhe encerrado em toda rodada. A memória (dados_robo, chave CHAVE_MEMORIA) guarda o resumo de cada edital lido.
const CHAVE_MEMORIA = "fontes_tce_rn_editais";
const MAX_DETALHES_RODADA = 60;
async function lerMemoria() {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return (await require("../supabase_dados").buscarBlob("dados_robo", CHAVE_MEMORIA)) || {};
}
async function salvarMemoria(memoria) {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  await require("../supabase_dados").salvarBlob("dados_robo", CHAVE_MEMORIA, memoria);
}

// Edital sem resumo e sem vez de leitura nesta rodada fica fora (aberto=false) até a próxima: nada vai ao painel sem prazo.
// Resumo sem data de abertura não entra na memória (relê na próxima). 10 ou mais detalhes lidos e nenhum com data:
// o campo mudou de nome na API -> erro (a rodada conta falha em vez de esvaziar a fonte calada).
const MINIMO_LIDOS_PARA_ALARME = 10;
async function completarComDetalhes(itens, { cliente, memoria, tempoRestanteMs, pausaMs, hojeIso }) {
  const nova = {};
  let lidos = 0;
  let lidosOk = 0;
  let comData = 0;
  let falhasSeguidas = 0; // 3 seguidas: a API caiu; para de pedir nesta rodada
  const saida = [];
  const [ontem, depois] = [somarDias(hojeIso, -1), somarDias(hojeIso, 2)];
  for (const item of [...itens].sort((a, b) => String(b.publicacao).localeCompare(String(a.publicacao)))) {
    // Publicação nova do edital (versao mudou) relê o detalhe.
    const guardado = memoria[item.idExterno] && memoria[item.idExterno].versao === item.versao ? memoria[item.idExterno] : undefined;
    // Sessão entre ontem e depois de amanhã: relê (remarcação de última hora nem sempre muda a lista).
    const perto = guardado && guardado.encerramento && guardado.encerramento.slice(0, 10) >= ontem && guardado.encerramento.slice(0, 10) <= depois;
    let r = perto ? undefined : guardado;
    let anexosLidos;
    if (!r && item.aberto && lidos < MAX_DETALHES_RODADA && falhasSeguidas < 3 && tempoRestanteMs() > 30000) {
      lidos += 1;
      try {
        await esperar(pausaMs);
        const d = await cliente.json(`${API}/${item.procedimento || 1}/${item.idExterno}`);
        if (!d || typeof d !== "object" || !("descricaoObjeto" in d)) throw new Error("detalhe sem objeto (a API mudou?)");
        ({ resumo: r, anexos: anexosLidos } = resumoDoDetalhe(d));
        r = { ...r, versao: item.versao, publicacao: item.publicacao };
        lidosOk += 1;
        if (r.encerramento) comData += 1;
        falhasSeguidas = 0;
      } catch (e) {
        falhasSeguidas += 1;
        console.log(`[tce_rn] Detalhe de ${item.idExterno} falhou (${e.message}); fica para a próxima rodada.`);
      }
    }
    // Releitura que falhou ou ficou sem vez: vale o que estava guardado.
    r = r || guardado;
    if (r && r.encerramento) nova[item.idExterno] = r;
    saida.push(r ? { ...aplicarResumo(item, r, hojeIso), ...(anexosLidos ? { anexos: anexosLidos } : {}) } : { ...item, aberto: false });
  }
  if (lidosOk >= MINIMO_LIDOS_PARA_ALARME && !comData) throw new Error(`TCE-RN: ${lidosOk} detalhes lidos e nenhum com data de abertura (a API mudou?)`);
  return { itens: saida, memoria: nova };
}

// Memória da rodada = a antiga ainda na janela de publicação + o que foi lido agora. Rodada parcial (sem tempo para
// todas as modalidades) não apaga o que já se sabia das outras.
function juntarMemoria(antiga, nova, hojeIso) {
  const [de, ate] = [somarDias(hojeIso, -JANELA_DIAS), somarDias(hojeIso, FOLGA_FUTURO_DIAS)];
  const naJanela = Object.entries(antiga || {}).filter(([, r]) => r && String(r.publicacao).slice(0, 10) >= de && String(r.publicacao).slice(0, 10) <= ate);
  return { ...Object.fromEntries(naJanela), ...nova };
}

// Nenhuma lista respondeu. Rede sem resposta HTTP é o que o runner do GitHub recebeu em 26/12/2026 (conexão esgotada
// em ~10 s, 2 rodadas seguidas) enquanto um IP no Brasil lia as 6 listas normalmente: o motivo vai escrito no erro
// para a rodada ficar vermelha com a causa. Não contornamos bloqueio de IP (sem proxy); só com runner no Brasil.
function erroTodasAsListas(falhas) {
  const causa = falhas[0].message;
  if (!falhas.every((e) => e.rede)) return new Error(`TCE-RN: nenhuma lista de editais respondeu (${causa})`);
  return new Error(`TCE-RN: o servidor do tribunal não respondeu ao robô (${causa}). De IP no Brasil responde normal: provável bloqueio de IP de datacenter fora do Brasil; não contornamos, só com runner no Brasil (scripts/fontes/README.md)`);
}

async function listar({ cliente, hojeIso = agoraBrasilia().slice(0, 10), linhasPncp, clienteLista = clientePadrao(), tempoRestanteMs = () => Infinity, memoria, pausaMs = PAUSA_MS }) {
  const porId = new Map();
  const falhas = [];
  let tentadas = 0;
  for (const [id, nome] of Object.entries(MODALIDADES)) {
    if (tempoRestanteMs() < 30000) break;
    tentadas += 1;
    let lista;
    try {
      lista = await clienteLista.json(URL_LISTA(id));
    } catch (e) {
      // A modalidade que falhar volta na próxima rodada; o que ela já tinha gravado fica (não entra em "todos").
      console.log(`[tce_rn] Lista de ${nome} falhou (${e.message}); segue com as outras.`);
      falhas.push(e);
      continue;
    }
    for (const item of filtrarLista(lista, nome, hojeIso)) porId.set(item.idExterno, item);
  }
  if (tentadas && falhas.length === tentadas) throw erroTodasAsListas(falhas);
  const itens = marcarDuplicadosPncp([...porId.values()], linhasPncp === undefined ? await linhasPncpDaUf("RN") : linhasPncp);
  const lida = memoria === undefined ? await lerMemoria() : memoria;
  const r = await completarComDetalhes(itens, { cliente, memoria: lida || {}, tempoRestanteMs, pausaMs, hojeIso });
  // Só o que ainda está na janela fica na memória (poda sozinha).
  if (memoria === undefined && lida) await salvarMemoria(juntarMemoria(lida, r.memoria, hojeIso));
  return r.itens;
}

// O detalhe já é lido em listar() (com memória); aqui não há nada a completar.
const detalhe = async (item) => item;
const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, MODALIDADES, CHAVE_MEMORIA, listar, detalhe, anexos, filtrarLista, resumoDoDetalhe, aplicarResumo, dataHora, juntarMemoria, completarComDetalhes, urlArquivo, URL_LISTA };
