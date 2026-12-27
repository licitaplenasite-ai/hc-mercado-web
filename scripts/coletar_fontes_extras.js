// Robô das "fontes fora do PNCP": roda cada adaptador de scripts/fontes/ (contrato em scripts/fontes/README.md)
// e grava as oportunidades na mesma tabela que o painel ("Encontrar licitações", edições do boletim) e o
// boletim por e-mail já leem: oportunidades_abertas, com chave própria "fonte:<id>:<processo>" e o selo
// "Portal do órgão, fora do PNCP". Roda pelo .github/workflows/coletar-fontes-extras.yml (a cada 6 h).
//
// Incremental: só relê o PDF de um processo quando sai publicação nova dele (dado.versao); o resto vem do banco.
// Processo que ganhou resultado/homologação no portal sai da tabela; o que aparecer no PNCP (mesmo CNPJ,
// modalidade, número e ano) também sai daqui, para não duplicar no painel. Retenção: RETENCAO_DIAS pela publicação.
//
// Uso: node scripts/coletar_fontes_extras.js
//      SIMULAR=1 node scripts/coletar_fontes_extras.js   (consulta os portais e só imprime; não lê nem grava o banco)
// Variáveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória fora do SIMULAR
//   FONTES=aadc                adaptadores a rodar, separados por vírgula (padrão: todos de ADAPTADORES)
//   FONTES_PULAR=caixa_imoveis adaptadores a pular (ex.: os que só respondem de IP no Brasil, fora de runner brasileiro)
//   SIMULAR=0                  1 = sem banco, imprime o que encontrou
//   LIMITE_MINUTOS=8           orçamento de tempo do robô inteiro
//   LIMITE_POR_FONTE_MINUTOS=3 teto de cada fonte (listagem + PDFs), para uma fonte lenta não comer o tempo das outras
//   RETENCAO_DIAS=120          janela de publicação lida no portal e mantida na tabela (mesma das oportunidades do PNCP)
//   INTERVALO_MS=1000          intervalo mínimo entre pedidos ao mesmo portal (nunca abaixo de 1000)
//   MAX_PAGINAS=5              páginas (de 100 publicações) por modalidade
//   MAX_DETALHES=40            PDFs lidos por fonte em cada rodada (o resto fica para a próxima)
//   JANELA_SEM_PRAZO_DIAS=30   processo sem data de encerramento só fica aberto até N dias depois da publicação
const { criarCliente, textoDoPdf, chaveFonte, paraLinha } = require("./fontes/comum");

const ADAPTADORES = {
  aadc: require("./fontes/aadc"),
  faepi: require("./fontes/faepi"),
  faepi_cotacoes: require("./fontes/faepi_cotacoes"),
  bll: require("./fontes/bll"),
  sebrae: require("./fontes/sebrae"),
  senac_am: require("./fontes/senac_am"),
  senar_am: require("./fontes/senar_am"),
  sest_senat: require("./fontes/sest_senat"),
  fieam: require("./fontes/fieam"),
  fiepi: require("./fontes/fieam").fiepi,
  senar: require("./fontes/senar"),
  fiemg: require("./fontes/paradigma_wbc").fiemg,
  firjan: require("./fontes/paradigma_wbc").firjan,
  fiesc: require("./fontes/paradigma_wbc").fiesc,
  fieb: require("./fontes/paradigma_wbc").fieb,
  sfiec: require("./fontes/paradigma_wbc").sfiec,
  fiems: require("./fontes/paradigma_wbc").fiems,
  findes: require("./fontes/paradigma_wbc").findes,
  cetiqt: require("./fontes/paradigma_wbc").cetiqt,
  petrobras: require("./fontes/petrobras"),
  cemig: require("./fontes/cemig"),
  itaipu: require("./fontes/itaipu"),
  banrisul: require("./fontes/banrisul"),
  correios: require("./fontes/correios"),
  tce_ce: require("./fontes/tce_ce"),
  tce_se: require("./fontes/tce_se"),
  // TCE-RN pulado no workflow desde 26/12/2026 (FONTES_PULAR): o tribunal bloqueia IP fora do Brasil. Religar lá.
  tce_rn: require("./fontes/tce_rn"),
  caixa_imoveis: require("./fontes/caixa_imoveis"),
  detran_am: require("./fontes/detran_am"),
  pcp: require("./fontes/pcp"),
  csc_am: require("./fontes/csc_am"),
  contrata_mais_brasil: require("./fontes/contrata_mais_brasil"),
};

const SIMULAR = process.env.SIMULAR === "1";
const LIMITE_MINUTOS = Number(process.env.LIMITE_MINUTOS || 8);
const LIMITE_POR_FONTE_MINUTOS = Number(process.env.LIMITE_POR_FONTE_MINUTOS || 3);
const RETENCAO_DIAS = Number(process.env.RETENCAO_DIAS || 120);
const INTERVALO_MS = Math.max(1000, Number(process.env.INTERVALO_MS || 1000));
const MAX_PAGINAS = Number(process.env.MAX_PAGINAS || 5);
const MAX_DETALHES = Number(process.env.MAX_DETALHES || 40);
const JANELA_SEM_PRAZO_DIAS = Number(process.env.JANELA_SEM_PRAZO_DIAS || 30);
const TABELA = "oportunidades_abertas";

const inicioExecucao = Date.now();
const tempoRestanteMs = () => LIMITE_MINUTOS * 60000 - (Date.now() - inicioExecucao);

// "Pregão - Presencial" e "PP" caem na mesma família: é o que compara o processo daqui com o do PNCP.
function familia(modalidade) {
  const n = String(modalidade || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return ["pregao", "concorrencia", "credenciamento", "dispensa", "convite", "chamamento", "tomada"].find((f) => n.includes(f)) || n;
}
// Aberto e com prazo não vencido (o prazo pode chegar só pelo PDF, em completarDetalhes). Dia em Brasília (UTC-3).
// Sem prazo conhecido, só vale até JANELA_SEM_PRAZO_DIAS da publicação (ou do 1º dia visto): nada fica aberto para
// sempre. semDataVale: antes do detalhe, item sem prazo nem publicação passa (o detalhe é quem traz as datas).
const hojeBrasilia = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
// item.janelaSemPrazoDias: a fonte conhece o prazo mínimo de propostas da modalidade (CSC/AM, técnica e preço ~50 dias).
const corteSemPrazo = (hoje, dias = JANELA_SEM_PRAZO_DIAS) => new Date(Date.parse(hoje) - dias * 86400000).toISOString().slice(0, 10);
function vigente(item, hoje, semDataVale = true) {
  if (!item.aberto) return false;
  if (item.encerramento) return String(item.encerramento).slice(0, 10) >= hoje;
  return item.publicacao ? String(item.publicacao).slice(0, 10) >= corteSemPrazo(hoje, item.janelaSemPrazoDias) : semDataVale;
}
const chaveComparacao = (modalidade, numero, ano) => (numero && ano ? `${familia(modalidade)}|${Number(String(numero).split("/")[0])}|${Number(ano)}` : null);

// Linhas que esta fonte já gravou: { chave -> dado }.
async function linhasAnteriores(banco, fonteId) {
  const linhas = await (await banco.restFetch(`${TABELA}?select=chave,dado&chave=like.${encodeURIComponent(chaveFonte(fonteId, "*"))}`)).json();
  return new Map(linhas.map((l) => [l.chave, l.dado]));
}

// Processos do mesmo órgão já publicados no PNCP (o robô do PNCP grava numero_controle_pncp "<cnpj>-...").
// uf=eq.XX usa o índice por UF; só o like varria a tabela e estourava o tempo (30/11).
async function processosNoPncp(banco, cnpj, uf) {
  if (!cnpj) return new Set();
  const porUf = uf ? `&uf=eq.${encodeURIComponent(uf)}` : "";
  // A chave (primária) das linhas do PNCP é o próprio número de controle: a faixa [cnpj, cnpj+1) usa o índice
  // primário. Só uf + like ainda varria o PR inteiro e dava statement timeout na Itaipu (10/12).
  const faixa = /^\d{14}$/.test(cnpj) ? `&chave=gte.${cnpj}&chave=lt.${(BigInt(cnpj) + 1n).toString().padStart(14, "0")}` : "";
  const linhas = await (await banco.restFetch(`${TABELA}?select=dado${faixa}&numero_controle_pncp=like.${cnpj}-*${porUf}`)).json();
  return new Set(linhas.map(({ dado }) => chaveComparacao(dado && dado.modalidadeNome, dado && dado.numeroCompra, dado && dado.anoCompra)).filter(Boolean));
}

async function apagarChaves(banco, chaves) {
  for (let i = 0; i < chaves.length; i += 50) {
    const lista = chaves.slice(i, i + 50).map((c) => `"${c.replace(/"/g, "")}"`).join(",");
    await banco.restFetch(`${TABELA}?chave=in.(${encodeURIComponent(lista)})`, { method: "DELETE" });
  }
}

// Lê os PDFs só do que mudou desde a última rodada, dentro do orçamento; falha num PDF não derruba a fonte.
async function completarDetalhes(adaptador, itens, anteriores, ctx) {
  let lidos = 0;
  // Fonte com cota própria (TCE-CE) lê menos por rodada; pararDetalhes no erro encerra os detalhes da rodada.
  let maximo = Math.min(MAX_DETALHES, adaptador.MAX_DETALHES ?? Infinity);
  const saida = [];
  for (const item of itens) {
    const antes = anteriores.get(chaveFonte(adaptador.FONTE.id, item.idExterno));
    // Publicação e anexos que só o detalhe acha (SENAC/AM, SENAR/AM) ficam os da primeira leitura.
    const comoAntes = () => ({ ...item, publicacao: item.publicacao || antes.publicacao, anexos: item.anexos || antes.anexos, encerramento: antes.encerramento, modalidade: antes.modalidadeNome || item.modalidade, pdfSemTexto: antes.pdfSemTexto });
    if (antes && antes.versao === item.versao) { saida.push(comoAntes()); continue; }
    // Sem vez de detalhe nesta rodada: o que já estava gravado segura as datas até a releitura (não some da tabela).
    if (lidos >= maximo || ctx.tempoRestanteMs() < 30000) { saida.push(antes ? { ...comoAntes(), encerramento: item.encerramento || antes.encerramento } : item); continue; }
    lidos += 1;
    try {
      saida.push(await adaptador.detalhe(item, ctx));
    } catch (e) {
      console.log(`[${adaptador.FONTE.id}] Detalhe de ${item.idExterno} falhou (${e.message}); fica só com a listagem.`);
      saida.push(antes ? comoAntes() : item);
      if (e.pararDetalhes) maximo = lidos;
    }
  }
  return { itens: saida, lidos };
}

async function coletarFonte(adaptador, { banco, simular, desdeIso, cliente }) {
  const fonte = adaptador.FONTE;
  // O que não couber no teto da fonte fica para a próxima rodada (incremental), sem atrasar as fontes seguintes.
  const fimDaFonte = Date.now() + LIMITE_POR_FONTE_MINUTOS * 60000;
  const ctx = { cliente, textoDoPdf, desdeIso, tempoRestanteMs: () => Math.min(tempoRestanteMs(), fimDaFonte - Date.now()), maxPaginas: MAX_PAGINAS };
  const todos = await adaptador.listar(ctx);
  const hoje = hojeBrasilia();
  const abertos = todos.filter((i) => vigente(i, hoje));
  const anteriores = simular ? new Map() : await linhasAnteriores(banco, fonte.id);
  const noPncp = simular ? new Set() : await processosNoPncp(banco, adaptador.ORGAO && adaptador.ORGAO.cnpj, adaptador.ORGAO && adaptador.ORGAO.uf);
  const { itens, lidos } = await completarDetalhes(adaptador, abertos, anteriores, ctx);

  const linhas = [];
  const sair = [];
  let semData = 0;
  for (const item of itens) {
    const linha = paraLinha(fonte, item);
    if (!item.encerramento && !item.publicacao) semData += 1;
    if (!vigente(item, hoje, false)) sair.push(linha.chave);
    else if (noPncp.has(chaveComparacao(item.modalidade, item.numero, item.ano))) sair.push(linha.chave);
    else linhas.push(linha);
  }
  for (const item of todos.filter((i) => !vigente(i, hoje))) {
    const chave = chaveFonte(fonte.id, item.idExterno);
    if (anteriores.has(chave)) sair.push(chave);
  }
  // semDataAinda: sem prazo nem publicação (detalhe ainda não lido); entra quando o detalhe trouxer as datas.
  const resumo = { fonte: fonte.id, publicadas: todos.length, abertas: linhas.length, encerradasOuNoPncp: sair.length - semData, semDataAinda: semData, pdfsLidos: lidos };
  if (simular) return { ...resumo, linhas };

  if (linhas.length) await banco.upsertEmLotes(TABELA, linhas, "chave", 100);
  if (sair.length) await apagarChaves(banco, sair.filter((c) => anteriores.has(c)));
  // Retenção só das linhas desta fonte (o robô do PNCP poda por encerramento e preserva os nulos).
  await banco.restFetch(`${TABELA}?chave=like.${encodeURIComponent(chaveFonte(fonte.id, "*"))}&publicacao=lt.${desdeIso.slice(0, 10)}`, { method: "DELETE" });
  // Prazo vencido sai mesmo sem a fonte publicar resultado (mesmo padrão dos robôs de diário).
  await banco.restFetch(`${TABELA}?chave=like.${encodeURIComponent(chaveFonte(fonte.id, "*"))}&encerramento=lt.${hoje}`, { method: "DELETE" });
  // Sem prazo e publicada há mais de JANELA_SEM_PRAZO_DIAS: sai mesmo que o portal tenha tirado da lista.
  await banco.restFetch(`${TABELA}?chave=like.${encodeURIComponent(chaveFonte(fonte.id, "*"))}&encerramento=is.null&publicacao=lt.${corteSemPrazo(hoje, Math.max(JANELA_SEM_PRAZO_DIAS, ...todos.map((i) => i.janelaSemPrazoDias || 0)))}`, { method: "DELETE" });
  return resumo;
}

// Portal que cai numa rodada (500, 403, rede) volta na seguinte: só reprova a rodada quando a MESMA fonte falha
// FALHAS_SEGUIDAS_ALERTA rodadas seguidas (3 = cerca de um dia). Antes, uma queda pontual deixava o robô vermelho todo dia.
const { contarFalha } = require("./tolerancia_fontes");

function imprimir(linhas) {
  for (const { dado } of linhas.sort((a, b) => String(b.dado.publicacao).localeCompare(String(a.dado.publicacao)))) {
    const prazo = dado.encerramento ? dado.encerramento.replace("T", " ").slice(0, 16) : (dado.pdfSemTexto ? "no PDF escaneado" : "não informado");
    console.log(`- ${String(dado.publicacao).slice(0, 10)} | ${dado.processo || dado.modalidadeNome} | sessão/prazo: ${prazo}\n  ${dado.objeto.slice(0, 160)}\n  ${dado.link}`);
  }
}

// Fontes puladas por falta de tempo na rodada passada vão primeiro (rodízio): assim nenhuma fica sempre de fora.
function ordemDaRodada(pedidas, anterior) {
  const pulada = (id) => Boolean(anterior?.fontes?.[id]?.pulada);
  return [...pedidas.filter(pulada), ...pedidas.filter((id) => !pulada(id))];
}

// Roda as fontes em ordem; com menos de 30 s no orçamento não chama a fonte (ela devolveria 0 e contaria falha):
// anota "pulada: sem tempo" mantendo o registro anterior (falhasSeguidas inclusive). Devolve { fontes, falhas }.
async function rodarFontes(pedidas, { anterior, coletar, restanteMs = tempoRestanteMs }) {
  const fontes = {};
  let falhas = 0;
  for (const id of ordemDaRodada(pedidas, anterior)) {
    const adaptador = ADAPTADORES[id];
    if (!adaptador) { console.log(`[${id}] Adaptador desconhecido.`); falhas += 1; continue; }
    if (restanteMs() < 30000) {
      console.log(`[${id}] Pulada nesta rodada: sem tempo no orçamento (vai primeiro na próxima).`);
      fontes[id] = { ...(anterior?.fontes?.[id] || {}), pulada: "sem tempo", falhasSeguidas: Number(anterior?.fontes?.[id]?.falhasSeguidas) || 0 };
      continue;
    }
    try {
      const r = await coletar(adaptador);
      console.log(`[${id}] ${JSON.stringify({ ...r, linhas: undefined })}`);
      if (r.linhas) imprimir(r.linhas);
      // Portal que respondeu mas não trouxe nenhuma publicação na janela é sinal de estrutura mudada.
      if (r.publicadas === 0 && !adaptador.FONTE?.vazioNormal) {
        const f = contarFalha(anterior?.fontes?.[id]);
        if (f.alerta) falhas += 1;
        console.log(`[${id}] AVISO: nenhuma publicação na janela (${f.seguidas}ª rodada seguida); conferir se o portal mudou.`);
        fontes[id] = { ok: false, abertas: r.abertas, publicadas: 0, falhasSeguidas: f.seguidas };
      } else fontes[id] = { ok: true, abertas: r.abertas, publicadas: r.publicadas, falhasSeguidas: 0 };
    } catch (e) {
      const f = contarFalha(anterior?.fontes?.[id]);
      if (f.alerta) falhas += 1;
      console.error(`[${id}] ERRO (${f.seguidas}ª rodada seguida${f.alerta ? "" : "; ainda não reprova"}): ${e.message}`);
      fontes[id] = { ok: false, erro: String(e.message).slice(0, 300), falhasSeguidas: f.seguidas };
    }
  }
  return { fontes, falhas };
}

async function main() {
  const banco = SIMULAR ? null : require("./supabase_dados");
  if (banco) banco.chaveServico(); // falha cedo, com a instrução de configuração
  const desdeIso = new Date(Date.now() - RETENCAO_DIAS * 86400000).toISOString().slice(0, 10);
  const pular = new Set((process.env.FONTES_PULAR || "").split(",").map((s) => s.trim()).filter(Boolean));
  const pedidas = (process.env.FONTES || Object.keys(ADAPTADORES).join(",")).split(",").map((s) => s.trim()).filter((s) => s && !pular.has(s));
  const anterior = banco ? await banco.buscarBlob("dados_robo", "fontes_extras_status").catch(() => null) : null;
  console.log(`Fontes fora do PNCP: ${pedidas.join(", ")}. Publicações desde ${desdeIso}. ${SIMULAR ? "SIMULAR=1 (nada é gravado)." : ""}`);

  // Cliente próprio por fonte: cada portal tem sua sessão e seu ritmo de 1 pedido por segundo.
  const { fontes, falhas } = await rodarFontes(pedidas, {
    anterior,
    coletar: (adaptador) => coletarFonte(adaptador, { banco, simular: SIMULAR, desdeIso, cliente: criarCliente({ intervaloMs: INTERVALO_MS }) }),
  });
  if (!SIMULAR) await banco.salvarBlob("dados_robo", "fontes_extras_status", { em: new Date().toISOString(), fontes });
  // Saída com erro faz o GitHub avisar por e-mail que a fonte parou (o que já foi gravado fica).
  if (falhas) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((e) => { console.error("Erro fatal no robô de fontes fora do PNCP:", e); process.exit(1); });
}

module.exports = { coletarFonte, familia, chaveComparacao, ordemDaRodada, rodarFontes };
