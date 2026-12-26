// Robô dos diários oficiais do Amazonas: lê o Diário dos Municípios (AAM), o DOM Manaus e o DOE-AM, acha os avisos
// de licitação/dispensa/chamamento e grava na mesma tabela que o painel ("Encontrar licitações", edições do boletim)
// e o boletim por e-mail já leem: oportunidades_abertas, chave "fonte:diario-<diário>:<publicação>", no mesmo formato
// do robô de fontes fora do PNCP (scripts/fontes/comum.js#paraLinha), com o selo do diário em dado.fonte.
//
// Por que existe: município com até 20 mil habitantes pode publicar só em diário oficial até 01/04/2027
// (Lei 14.133, art. 176, parágrafo único), e todo edital ganha extrato em diário (art. 54, §1º).
//
// Como decide: o título classifica (scripts/fontes/diario_extracao.js); regras tiram objeto, número, abertura, valor e
// links; a IA (Gemini) só entra quando a regra não achou objeto, número ou data. Sem objeto mesmo depois da IA, a
// publicação vai para a fila de revisão (dados_robo "diarios_am_revisao") em vez do painel.
// Dedup: o que já está no PNCP (mesmo município + número/ano, ou mesmo objeto com abertura a até 2 dias) não entra;
// o que entrou e depois apareceu no PNCP sai daqui (o PNCP é mais completo). Tudo que fica tem
// dado.vistoPrimeiroNoDiario = true: o PNCP ainda não tinha o aviso quando o diário foi lido.
// Homologação/resultado publicado no diário tira o aviso correspondente do painel.
// Incremental: edição (DOE), caderno (DOM) e matéria (AAM) já lidos ficam em dados_robo "diarios_am_lidos".
//
// Uso: node scripts/coletar_diarios_am.js
//      SIMULAR=1 node scripts/coletar_diarios_am.js   (consulta os diários e só imprime; não grava nada)
// Variáveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória fora do SIMULAR (no SIMULAR, se existir, só é usada para LER o PNCP no dedup)
//   GEMINI_API_KEY             opcional; sem ela só as regras extraem (o resto vai para a fila de revisão)
//   GEMINI_MODELO=gemini-3.8-flash  modelo principal (reserva: gemini-3.7-flash, como em gerar_dossies_gemini.js)
//   DIARIOS=diario-aam,diario-dom-manaus,diario-doe-am  diários a rodar (padrão: todos)
//   DIARIOS_PULAR=diario-dom-manaus  diários a pular (o DOM Manaus recusa a conexão de IP dos EUA; ver README das fontes)
//   DIAS_DIARIO=               janela de leitura em dias (padrão por diário: AAM 3, DOM 7, DOE 7; o DOE publica atrasado)
//   LIMITE_MINUTOS=12          orçamento de tempo do robô inteiro
//   INTERVALO_MS=1000          intervalo mínimo entre pedidos ao mesmo diário (nunca abaixo de 1000)
//   MAX_IA=40                  chamadas de IA por rodada (cada chamada lê um lote de até LOTE_IA avisos)
//   LOTE_IA=5                  avisos por chamada de IA (a cota do Gemini conta chamadas, não avisos)
//   RETENCAO_DIAS=90           publicação mais velha que isso sai da tabela (aviso sem data de abertura)
//   MAX_PNCP_VINCULO=80        avisos novos procurados no PNCP por rodada (scripts/fontes/disputa.js#vincularLinhas)
const { criarCliente, paraLinha, chaveFonte, mascararCpf } = require("./fontes/comum");
const ext = require("./fontes/diario_extracao");
const { aplicarDisputa, vincularLinhas, vinculoAindaValido, casaComPncp, alvoDoDado, itemDaLinhaPncp, salvarSemLink } = require("./fontes/disputa");

const DIARIOS = {
  "diario-aam": { modulo: require("./fontes/diario_aam"), dias: 3, semPublicacaoEhFalha: true },
  // O servidor do DOM derruba a conexão com frequência (ECONNRESET, visto em 25/11/2026): mais tentativas.
  // Do GitHub Actions (EUA) toda tentativa dá tempo esgotado ao conectar desde 25/11 (bloqueio de IP de fora; TLS ok):
  // a falha dele não derruba a rodada (codigoSaida) e fica em dados_robo "diarios_am_status".
  "diario-dom-manaus": { modulo: require("./fontes/dom_manaus"), dias: 7, semPublicacaoEhFalha: false, tentativas: 6 },
  "diario-doe-am": { modulo: require("./fontes/doe_am"), dias: 7, semPublicacaoEhFalha: false },
};

const SIMULAR = process.env.SIMULAR === "1";
const LIMITE_MINUTOS = Number(process.env.LIMITE_MINUTOS || 12);
const INTERVALO_MS = Math.max(1000, Number(process.env.INTERVALO_MS || 1000));
const MAX_IA = Number(process.env.MAX_IA || 40);
const LOTE_IA = Math.max(1, Number(process.env.LOTE_IA || 5));
const MAX_PNCP_VINCULO = Number(process.env.MAX_PNCP_VINCULO || 80);
const RETENCAO_DIAS = Number(process.env.RETENCAO_DIAS || 90);
const MODELOS_IA = [...new Set([process.env.GEMINI_MODELO || "gemini-3.8-flash", "gemini-3.7-flash"])];
const TABELA = "oportunidades_abertas";
const BLOB_LIDOS = "diarios_am_lidos";
const BLOB_REVISAO = "diarios_am_revisao";
const BLOB_STATUS = "diarios_am_status";
const PREFIXO_DIARIOS = "fonte:diario-";
const DIAS_GUARDAR_LIDOS = 20;
const MAX_REVISAO = 300;

const inicioExecucao = Date.now();
const tempoRestanteMs = () => LIMITE_MINUTOS * 60000 - (Date.now() - inicioExecucao);
const hojeIso = () => new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10); // Manaus = UTC-4
const diasAtras = (n) => new Date(Date.parse(hojeIso()) - n * 86400000).toISOString().slice(0, 10);

// ---------- Publicação -> item ----------

// Regras e, se faltou campo essencial, a IA. ia: { apiKey, restantes, uso } (mutável de propósito: orçamento da rodada).
// ia.restantesUf (opcional, robô dos diários municipais): fatia do orçamento de uma UF, para uma UF cheia de avisos
// não gastar a cota da rodada toda. Disjuntor: depois de IA_FALHAS_SEGUIDAS chamadas sem resposta de nenhum provedor
// (cota/sobrecarga), a IA fica parada por IA_PAUSA_MS e as matérias seguem só com as regras (não trava a rodada).
const IA_FALHAS_SEGUIDAS = 3;
const IA_PAUSA_MS = 5 * 60000;
function iaDisponivel(ia, agora = Date.now()) {
  return Boolean(ia.apiKey) && ia.restantes > 0 && (ia.restantesUf ?? 1) > 0 && !(ia.pausadaAte > agora) && tempoRestanteMs() > 60000;
}

const gastarIa = (ia) => {
  ia.restantes -= 1;
  if (ia.restantesUf !== undefined) ia.restantesUf -= 1;
};

// Resposta (ou falta dela) -> disjuntor e custo.
function registrarResposta(ia, r) {
  ia.falhasSeguidas = r ? 0 : (ia.falhasSeguidas || 0) + 1;
  if (!r && ia.falhasSeguidas >= IA_FALHAS_SEGUIDAS) {
    ia.pausadaAte = Date.now() + IA_PAUSA_MS;
    ia.falhasSeguidas = 0;
    console.log(`[diarios] IA sem resposta ${IA_FALHAS_SEGUIDAS} vezes seguidas; parada por ${IA_PAUSA_MS / 60000} min (só regras).`);
  }
  somarUso(ia.uso, r && r.uso);
}

// Regras + saída da IA (ou null) -> campos finais. A regra vence onde achou; a IA só completa o que faltou.
// emLote: "não é oportunidade" vindo do lote não descarta (a IA pode ter confundido os avisos): vai para a revisão.
function combinar(regras, saida, pub, emLote = false) {
  const campos = { ...regras, extraidoPor: "regras" };
  const v = saida && ext.validarSaidaIa(saida, pub.texto, pub.publicacao);
  if (v && v.ehOportunidade === false && !regras.objeto) return emLote ? { ...campos, naoOportunidadeIa: true } : { ...campos, descartadoPelaIa: true };
  return v ? completarComIa(campos, v) : campos;
}

// Pré-filtro: a IA só vê o que a regra não resolveu E tem palavra de licitação no título ou no texto.
const pedeIa = (pub, regras) => regras.confianca !== "alta" && ext.temCaraDeLicitacao(`${pub.titulo || ""}\n${pub.texto || ""}`);

const opcoesIa = (ia) => ({ apiKey: ia.apiKey, modelos: MODELOS_IA, fetchImpl: ia.fetchImpl, ...(ia.reservas ? { reservas: ia.reservas } : {}) });

// Um aviso, uma chamada (usado fora do lote).
async function extrair(pub, ia) {
  const regras = ext.extrairPorRegras(pub);
  if (!pedeIa(pub, regras) || !iaDisponivel(ia)) return combinar(regras, null, pub);
  gastarIa(ia);
  try {
    const r = await ext.chamarIa({ texto: pub.texto, publicacao: pub.publicacao, ...opcoesIa(ia) });
    registrarResposta(ia, r);
    return combinar(regras, r && r.saida, pub);
  } catch (e) {
    console.log(`[diarios] IA falhou em ${pub.idExterno} (${e.message}); fica com as regras.`);
    return combinar(regras, null, pub);
  }
}

// Vários avisos -> [{ pub, campos, adiado }], com a IA em lotes de LOTE_IA (uma chamada por lote).
// Prioridade: primeiro os que a regra deixou sem objeto (sem a IA eles se perdem), depois os que só faltam data/número.
// adiado = precisava da IA para ter objeto e ela não respondeu (cota da rodada, pausa, tempo): volta na próxima rodada.
async function extrairEmLotes(pubs, ia) {
  const fichas = pubs.map((pub) => {
    const regras = ext.extrairPorRegras(pub);
    return { pub, regras, pede: pedeIa(pub, regras), saida: null, consultada: false };
  });
  const fila = fichas.filter((f) => f.pede).sort((a, b) => Number(Boolean(a.regras.objeto)) - Number(Boolean(b.regras.objeto)));
  for (let i = 0; i < fila.length && iaDisponivel(ia); i += LOTE_IA) {
    const lote = fila.slice(i, i + LOTE_IA);
    gastarIa(ia);
    try {
      const r = await ext.chamarIaLote({ itens: lote.map((f) => ({ texto: f.pub.texto, publicacao: f.pub.publicacao })), ...opcoesIa(ia) });
      registrarResposta(ia, r);
      if (r) lote.forEach((f, k) => Object.assign(f, { saida: r.saidas[k], consultada: Boolean(r.saidas[k]) }));
    } catch (e) {
      console.log(`[diarios] IA falhou num lote de ${lote.length} (${e.message}); ficam com as regras.`);
    }
  }
  return fichas.map((f) => ({ pub: f.pub, campos: combinar(f.regras, f.saida, f.pub, true), adiado: Boolean(ia.apiKey) && f.pede && !f.consultada && !f.regras.objeto }));
}

// Tokens de raciocínio contam como saída: o Google cobra os dois como saída.
function somarUso(uso, meta) {
  uso.chamadas += 1;
  if (!meta) return;
  uso.entrada += meta.promptTokenCount || 0;
  uso.saida += (meta.candidatesTokenCount || 0) + (meta.thoughtsTokenCount || 0);
}

// A regra vence onde achou; a IA só completa o que faltou.
function completarComIa(campos, v) {
  const completo = { ...campos };
  for (const k of ["objeto", "abertura", "numero", "ano", "modalidade", "valorEstimado", "linkEdital"]) if (!completo[k] && v[k]) completo[k] = v[k];
  if (!completo.urlDisputa && v.localDisputa && /\.(com|gov|org|net)\b/i.test(v.localDisputa)) completo.urlDisputa = v.localDisputa;
  return { ...completo, extraidoPor: "regras+ia", confianca: ext.avaliarConfianca(completo) };
}

function montarLinha(fonte, pub, campos) {
  const processo = campos.numero ? `${campos.modalidade || "Processo"} nº ${campos.numero}/${campos.ano}` : null;
  const item = {
    idExterno: pub.idExterno, objeto: campos.objeto, aberto: true,
    orgao: { nome: pub.orgao.nome, uf: pub.orgao.uf || "AM", municipio: pub.orgao.municipio || "", cnpj: null },
    encerramento: campos.abertura, publicacao: pub.publicacao ? `${pub.publicacao}T00:00:00` : null,
    modalidade: campos.modalidade || ({ dispensa: "Dispensa", cotacao: "Cotação eletrônica", chamamento: "Chamamento público", credenciamento: "Credenciamento" }[campos.tipo] || null),
    numero: campos.numero, ano: campos.ano, processo,
    srp: /\bSRP\b|registro\s+de\s+pre[cç]os/i.test(`${pub.titulo} ${campos.objeto}`),
    linkOficial: pub.linkOficial,
  };
  const linha = paraLinha(fonte, item);
  // O link principal é a publicação no diário (sempre existe e é oficial); o portal da disputa (link,
  // usuarioNome, linkSistemaOrigem) sai de aplicarDisputa. Antes o linkSistemaOrigem caía na página do diário e o
  // selo "Portal:" mostrava o nome do diário: "Acessar local da disputa" não levava ao portal (03/12/2026).
  const dado = aplicarDisputa({
    ...linha.dado,
    fonte: fonte.rotulo,
    esferaId: pub.orgao.esfera,
    situacaoCompraNome: "Publicada no Diário Oficial",
    link: pub.linkOficial,
    linkEdital: campos.linkEdital || null,
    urlDisputa: campos.urlDisputa || null,
    linkEdicao: pub.linkEdicao || null,
    edicaoDiario: pub.edicao || null,
    paginaDiario: pub.pagina || null,
    tituloPublicacao: pub.titulo,
    tipoAviso: campos.tipo,
    valorTotalEstimado: campos.valorEstimado || null,
    confiancaExtracao: campos.confianca,
    extraidoPor: campos.extraidoPor,
    vistoPrimeiroNoDiario: true,
    vistoNoDiarioEm: hojeIso(),
  }, pub.texto);
  return { ...linha, dado };
}

// ---------- Banco (leitura para dedup; escrita só fora do SIMULAR) ----------

async function lerPaginado(banco, caminho) {
  const linhas = [];
  for (let inicio = 0; ; inicio += 1000) {
    const pagina = await (await banco.restFetch(caminho, { headers: { Range: `${inicio}-${inicio + 999}` } })).json();
    linhas.push(...pagina);
    if (pagina.length < 1000) return linhas;
  }
}

// Oportunidades do PNCP na UF (padrão AM), só os campos da comparação.
async function lerPncpAm(banco, uf = "AM") {
  const sel = "chave,controle:numero_controle_pncp,uf,uasg:dado->>codigoUnidade,objeto,publicacao,encerramento,municipio:dado->>municipio,orgao:dado->>orgao,esfera:dado->>esferaId,modalidade:dado->>modalidadeNome,numero:dado->>numeroCompra,ano:dado->>anoCompra";
  const linhas = await lerPaginado(banco, `${TABELA}?select=${encodeURIComponent(sel)}&uf=eq.${uf}&numero_controle_pncp=not.is.null`);
  return linhas.map((l) => ({ ...l, abertura: l.encerramento }));
}

// Todas as linhas "fora do PNCP" do AM (diários daqui, Querido Diário, DOU, portais): as de outro robô só servem
// para não duplicar; apagar, só as dos diários daqui.
async function lerFontesAm(banco, uf = "AM") {
  return lerPaginado(banco, `${TABELA}?select=chave,publicacao,dado&uf=eq.${uf}&chave=like.${encodeURIComponent("fonte:*")}`);
}

async function apagarChaves(banco, chaves) {
  for (let i = 0; i < chaves.length; i += 50) {
    const lista = chaves.slice(i, i + 50).map((c) => `"${c.replace(/"/g, "")}"`).join(",");
    await banco.restFetch(`${TABELA}?chave=in.(${encodeURIComponent(lista)})`, { method: "DELETE" });
  }
}

// Registro mínimo de comparação a partir do dado gravado/montado.
const paraComparar = (dado) => ({ municipio: dado.municipio, orgao: dado.orgao, esfera: dado.esferaId, modalidade: dado.modalidadeNome, numero: dado.numeroCompra, ano: dado.anoCompra, objeto: dado.objeto, abertura: dado.encerramento });

// Índice de chaves forte/média -> registro, e busca fuzzy por município.
function indexar(registros) {
  const porChave = new Map();
  const porLocal = new Map();
  const indice = {
    incluir(r) {
      for (const k of ext.chavesDedup(r)) if (!porChave.has(k)) porChave.set(k, r);
      const grupo = ext.grupoDe(r);
      porLocal.set(grupo, [...(porLocal.get(grupo) || []), r]);
    },
    achar(alvo) {
      for (const k of ext.chavesDedup(alvo)) if (porChave.has(k)) return porChave.get(k);
      return (porLocal.get(ext.grupoDe(alvo)) || []).find((r) => ext.pareceMesmo(alvo, r)) || null;
    },
  };
  registros.forEach(indice.incluir);
  return indice;
}

// Decide o que entra, o que sai e o que fica de fora. Pura (testável): sem rede.
// novas: linhas montadas nesta rodada; resultados: publicações de homologação/resultado; gravadas: linhas de diário no banco.
// outras: linhas de outros robôs "fora do PNCP" (só para não duplicar).
function reconciliar({ novas, resultados, gravadas, pncp, outras = [] }) {
  const noPncp = indexar(pncp);
  let gravar = [];
  const apagar = new Set();
  const antecedencias = [];
  let jaNoPncp = 0;
  let repetidas = 0;

  // Linhas já gravadas que o PNCP passou a ter: saem (o PNCP traz itens, anexos e valor). O aviso já ligado a uma
  // compra do PNCP (dado.numeroControlePncpVinculado) sai quando essa compra entra na tabela, mas só se o vínculo
  // for da regra atual e ainda conferir com a linha do PNCP: vínculo errado apagaria o aviso verdadeiro.
  // Pelo município + número/ano (ou objeto parecido) também só sai com a conferência de casaComPncp (esfera, órgão,
  // modalidade, número e ano): "Prefeitura de Manaus, pregão 40/2026" não sai por causa do pregão 40/2026 de um fundo.
  const controles = new Map(pncp.filter((p) => p.controle).map((p) => [p.controle, p]));
  const comoDado = (p) => ({ orgao: p.orgao, municipio: p.municipio, uf: p.uf, esferaId: p.esfera, codigoUnidade: p.uasg, modalidadeNome: p.modalidade, numeroCompra: p.numero, anoCompra: p.ano });
  const pelaLigada = (dado) => {
    const p = controles.get(dado.numeroControlePncpVinculado);
    return p && vinculoAindaValido(dado, p.controle, comoDado(p)) ? p : null;
  };
  const pelaComparacao = (dado) => {
    const p = noPncp.achar(paraComparar(dado));
    return p && casaComPncp(alvoDoDado(dado), itemDaLinhaPncp(p.controle, comoDado(p))) ? p : null;
  };
  for (const g of gravadas) {
    const p = pelaLigada(g.dado) || pelaComparacao(g.dado);
    if (!p) continue;
    apagar.add(g.chave);
    if (p.publicacao && g.dado.publicacao) antecedencias.push(Math.round((Date.parse(p.publicacao) - Date.parse(String(g.dado.publicacao).slice(0, 10))) / 86400000));
  }
  const ficam = gravadas.filter((g) => !apagar.has(g.chave));
  // Mesmo aviso em dois diários (ex.: prefeitura que publica no AAM e no DOE): fica o primeiro visto.
  const jaNoDiario = indexar([...ficam, ...outras].map((g) => ({ ...paraComparar(g.dado), chave: g.chave })));
  const aceitas = [];
  for (const linha of novas) {
    const alvo = { ...paraComparar(linha.dado), chave: linha.chave };
    if (pelaComparacao(linha.dado)) { jaNoPncp += 1; continue; }
    const outro = jaNoDiario.achar(alvo);
    if (outro && outro.chave !== linha.chave) { repetidas += 1; continue; }
    jaNoDiario.incluir(alvo);
    aceitas.push(linha);
  }
  // Resultado/homologação publicado: o aviso sai (gravado ou recém-montado) só se o resultado for do mesmo órgão,
  // esfera, modalidade, número e ano (mesma conferência de casaComPncp). Sem modalidade no título, o aviso fica
  // até a retenção (abertura vencida) tirar.
  const itensResultado = resultados.filter((r) => r.numero && r.ano).map((r) => ({
    orgao_nome: r.orgao, municipio_nome: r.municipio, uf: r.uf, esfera_id: r.esfera, modalidade_licitacao_nome: r.modalidade, numero: r.numero, ano: r.ano,
  }));
  const encerrado = (dado) => itensResultado.some((item) => casaComPncp(alvoDoDado(dado), item));
  for (const g of ficam) if (encerrado(g.dado)) apagar.add(g.chave);
  for (const linha of aceitas) {
    if (encerrado(linha.dado)) { apagar.add(linha.chave); continue; }
    gravar.push(linha);
  }
  // Mesma chave duas vezes (aviso relistado): fica a última versão; upsert com chave repetida derruba o lote.
  gravar = [...new Map(gravar.map((l) => [l.chave, l])).values()];
  return { gravar, apagar: [...apagar].filter((c) => !gravar.some((l) => l.chave === c)), jaNoPncp, repetidas, antecedencias };
}

// ---------- Um diário ----------

// pendentes: avisos que ficaram sem IA na rodada anterior (já divididos); entram na frente da fila da IA.
async function processarDiario(id, cfg, { lidosDoDiario, ia, cliente, pendentes = [] }) {
  const fonte = cfg.modulo.FONTE;
  const dias = Number(process.env.DIAS_DIARIO || cfg.dias);
  const ctx = { cliente, desde: diasAtras(dias - 1), ate: hojeIso(), lidos: new Set(Object.keys(lidosDoDiario)), tempoRestanteMs };
  const { publicacoes, lidas } = await cfg.modulo.listar(ctx);
  const resultados = [];
  const contagem = {};
  const avisos = [...pendentes];
  // Matéria relistada (rodada anterior falhou antes de marcar como lida) cujo aviso já está na fila: não lê de novo,
  // senão a mesma chave vai duas vezes no upsert e o Postgres recusa o lote inteiro.
  const naFila = new Set(pendentes.map((p) => String(p.idExterno).replace(/-\d+$/, "")));
  for (const pub of publicacoes) {
    contagem[pub.tipo] = (contagem[pub.tipo] || 0) + 1;
    const municipio = pub.orgao.municipio;
    if (!ext.TIPOS_OPORTUNIDADE.has(pub.tipo)) {
      if (pub.tipo === "resultado") resultados.push({ ...ext.modalidadeNumero(pub.titulo, pub.texto || ""), municipio, orgao: pub.orgao.nome, esfera: pub.orgao.esfera, uf: pub.orgao.uf });
      continue;
    }
    if (pub.jaLida || !pub.texto || naFila.has(String(pub.idExterno))) continue;
    if (ext.ehFomento(pub.tipo, pub.texto)) { contagem.fomentoCultural = (contagem.fomentoCultural || 0) + 1; continue; }
    const partes = ext.dividirAvisos(pub.texto);
    for (const [k, parte] of partes.entries()) {
      avisos.push(partes.length === 1 ? pub : { ...pub, idExterno: `${pub.idExterno}-${k + 1}`, titulo: parte.titulo, texto: parte.texto, contexto: parte.contexto });
    }
  }
  const novas = [];
  const revisao = [];
  const adiados = [];
  for (const { pub, campos, adiado } of await extrairEmLotes(avisos, ia)) {
    if (adiado) adiados.push(pub);
    else registrarAviso(pub, campos, { id, fonte, novas, revisao });
  }
  if (adiados.length) console.log(`[${id}] ${adiados.length} aviso(s) sem IA nesta rodada; ficam para a próxima.`);
  return { novas, resultados, revisao, lidas, contagem, publicacoes: publicacoes.length, adiados };
}

// Um aviso já extraído -> linha pronta (novas) e/ou item da fila de revisão.
function registrarAviso(pub, campos, { id, fonte, novas, revisao }) {
  if (campos.descartadoPelaIa) return;
  // Sem objeto não há o que mostrar ao cliente: só a fila. Com objeto mas sem data nem número: entra e vai à fila.
  const motivo = campos.naoOportunidadeIa ? "IA diz que não é aviso de compra" : !campos.objeto ? "objeto não encontrado" : campos.confianca === "baixa" ? "sem data de abertura nem número" : null;
  if (motivo) revisao.push({ fonte: id, titulo: pub.titulo, orgao: pub.orgao.nome, link: pub.linkOficial, publicacao: pub.publicacao, motivo, inserido: Boolean(campos.objeto), campos: { objeto: mascararCpf(campos.objeto), abertura: campos.abertura, numero: campos.numero, ano: campos.ano, modalidade: campos.modalidade } });
  if (campos.objeto) novas.push(montarLinha(fonte, pub, campos));
}

function imprimirExemplos(linhas, max = 10) {
  for (const { dado } of linhas.slice(0, max)) {
    const abertura = dado.encerramento ? dado.encerramento.replace("T", " ").slice(0, 16) : "não informada";
    console.log(`- [${dado.fonte}] ${dado.orgao}${dado.municipio ? ` (${dado.municipio})` : ""} | ${dado.processo || dado.modalidadeNome || "-"} | abertura ${abertura} | ${dado.extraidoPor}/${dado.confiancaExtracao}\n  ${String(dado.objeto).slice(0, 180)}\n  ${dado.link}`);
  }
}


function relatarDiario(id, cfg, r) {
  console.log(`[${id}] publicações de compra: ${r.publicacoes} ${JSON.stringify(r.contagem)} | avisos prontos: ${r.novas.length} | revisão: ${r.revisao.length} | lidas agora: ${r.lidas.length}`);
  // AAM publica avisos todo dia útil: zero numa janela de 3 dias é estrutura mudada, não "sem licitação".
  const suspeito = r.publicacoes === 0 && cfg.semPublicacaoEhFalha;
  if (suspeito) console.log(`[${id}] AVISO: nenhuma publicação de compra na janela; conferir se o site mudou.`);
  return { ok: !suspeito, publicacoes: r.publicacoes, avisos: r.novas.length, revisao: r.revisao.length, tipos: r.contagem };
}

// Lê cada diário pedido; erro num diário não derruba os outros (vira status ok:false; ver codigoSaida).
// diarios: mapa id -> cfg (padrão: os do AM; scripts/coletar_diarios_municipais.js passa os de outra UF).
// pendentes: { id: [aviso] } da rodada anterior; juntos.adiados devolve os desta rodada no mesmo formato.
async function lerDiarios(pedidos, lidos, ia, diarios = DIARIOS, pendentes = {}) {
  const juntos = { novas: [], resultados: [], revisao: [], status: {}, adiados: {} };
  for (const id of pedidos) {
    const cfg = diarios[id];
    if (!cfg) { console.log(`[${id}] Diário desconhecido.`); continue; }
    try {
      const r = await processarDiario(id, cfg, { lidosDoDiario: lidos[id] || {}, ia, cliente: criarCliente({ intervaloMs: INTERVALO_MS, tentativas: cfg.tentativas || 3 }), pendentes: pendentes[id] || [] });
      lidos[id] = { ...(lidos[id] || {}), ...Object.fromEntries(r.lidas.map((k) => [k, hojeIso()])) };
      juntos.novas.push(...r.novas);
      juntos.resultados.push(...r.resultados);
      juntos.revisao.push(...r.revisao);
      if (r.adiados.length) juntos.adiados[id] = r.adiados;
      juntos.status[id] = relatarDiario(id, cfg, r);
    } catch (e) {
      console.error(`[${id}] ERRO: ${e.message}`);
      if (pendentes[id]?.length) juntos.adiados[id] = pendentes[id];
      juntos.status[id] = { ok: false, erro: String(e.message).slice(0, 300) };
    }
  }
  return juntos;
}

function imprimirSimulacao(decisao, revisao) {
  const porFonte = {};
  for (const l of decisao.gravar) (porFonte[l.dado.fonte] = porFonte[l.dado.fonte] || []).push(l);
  const contagem = Object.fromEntries(Object.entries(porFonte).map(([f, ls]) => [f, ls.length]));
  console.log(`\nAvisos que entrariam no painel: ${decisao.gravar.length} ${JSON.stringify(contagem)}. Exemplos:`);
  // Alguns de cada diário, para conferir os três de uma vez.
  imprimirExemplos(Object.values(porFonte).flatMap((ls) => ls.slice(0, 4)));
  if (revisao.length) console.log(`\nIriam para a fila de revisão: ${revisao.length} (ex.: ${revisao.slice(0, 3).map((r) => `${r.titulo} — ${r.motivo}`).join("; ")})`);
}

// Ordem de propósito: linhas primeiro, estado de "já lido" por último. Se a gravação falhar, a próxima rodada relê.
async function gravar(banco, { decisao, lidos, revisao, status }) {
  if (decisao.gravar.length) await banco.upsertEmLotes(TABELA, decisao.gravar, "chave", 100);
  // Eletrônico sem portal no aviso: lista de revisão (dados_robo/diarios_sem_link) para medir e melhorar a regra.
  await salvarSemLink(banco, decisao.gravar, "am");
  if (decisao.apagar.length) await apagarChaves(banco, decisao.apagar);
  // Retenção: aviso com abertura vencida há 3 dias ou publicação velha sai (só linhas de diário).
  const prefixo = encodeURIComponent(`${PREFIXO_DIARIOS}*`);
  // uf=eq.AM usa o índice por UF; só o like varria a tabela inteira e estourava o tempo (25/11).
  // Falha aqui não pode impedir salvar o estado abaixo: a próxima rodada tenta de novo.
  try {
    await banco.restFetch(`${TABELA}?uf=eq.AM&chave=like.${prefixo}&encerramento=lt.${diasAtras(3)}`, { method: "DELETE" });
    // Pela publicação só sai o aviso SEM data de abertura; com data, fica até ela passar (linha acima).
    await banco.restFetch(`${TABELA}?uf=eq.AM&chave=like.${prefixo}&publicacao=lt.${diasAtras(RETENCAO_DIAS)}&encerramento=is.null`, { method: "DELETE" });
  } catch (e) {
    console.warn(`Retenção dos diários adiada: ${e.message}`);
  }
  const anterior = (await banco.buscarBlob("dados_robo", BLOB_REVISAO)) || [];
  const vistos = new Set(revisao.map((r) => r.link));
  await banco.salvarBlob("dados_robo", BLOB_REVISAO, [...revisao, ...anterior.filter((r) => !vistos.has(r.link) && r.publicacao >= diasAtras(30))].slice(0, MAX_REVISAO));
  await banco.salvarBlob("dados_robo", BLOB_STATUS, { ...status, gravados: decisao.gravar.length });
  const corte = diasAtras(DIAS_GUARDAR_LIDOS);
  const podado = Object.fromEntries(Object.entries(lidos).map(([id, m]) => [id, Object.fromEntries(Object.entries(m).filter(([, d]) => d >= corte))]));
  await banco.salvarBlob("dados_robo", BLOB_LIDOS, podado);
  console.log(`Gravados: ${decisao.gravar.length}; removidos: ${decisao.apagar.length}; fila de revisão: +${revisao.length}.`);
}

// Rodada vermelha só se nenhum diário deu certo: o DOM Manaus fora do ar para o GitHub não pode esconder
// AAM e DOE gravando. A falha parcial vira aviso no resumo do Actions e continua no status em dados_robo.
function codigoSaida(status, pedidos) {
  const falharam = pedidos.filter((id) => !status[id] || !status[id].ok);
  if (falharam.length) console.log(`::warning::Diários com falha: ${falharam.join(", ")}`);
  return falharam.length === pedidos.length ? 1 : 0;
}

// Avisos que vão ser gravados -> mesmos avisos, ligados à compra do PNCP quando ela existe (busca pública, 1 pedido/s).
async function vincularAoPncp(linhas) {
  const r = await vincularLinhas(linhas, { cliente: criarCliente({ intervaloMs: INTERVALO_MS }), max: MAX_PNCP_VINCULO, tempoRestanteMs });
  console.log(`[pncp] avisos procurados no PNCP: ${r.buscas}; ligados a uma compra: ${r.ligadas}.`);
  return r.linhas;
}

const media = (ns) => (ns.length ? +(ns.reduce((a, b) => a + b, 0) / ns.length).toFixed(1) : null);

async function main() {
  const temChave = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!SIMULAR && !temChave) require("./supabase_dados").chaveServico(); // falha cedo, com a instrução de configuração
  const banco = temChave ? require("./supabase_dados") : null;
  const pular = new Set((process.env.DIARIOS_PULAR || "").split(",").map((s) => s.trim()));
  const pedidos = (process.env.DIARIOS || Object.keys(DIARIOS).join(",")).split(",").map((s) => s.trim()).filter((s) => s && !pular.has(s));
  const lidos = (!SIMULAR && banco && (await banco.buscarBlob("dados_robo", BLOB_LIDOS))) || {};
  const ia = { apiKey: process.env.GEMINI_API_KEY || "", restantes: MAX_IA, uso: { chamadas: 0, entrada: 0, saida: 0 } };
  console.log(`Diários do AM: ${pedidos.join(", ")}. ${SIMULAR ? "SIMULAR=1 (nada é gravado)." : ""} IA: ${ia.apiKey ? `ligada (até ${MAX_IA})` : "desligada (sem GEMINI_API_KEY)"}.`);

  const lidas = await lerDiarios(pedidos, lidos, ia);
  // shortcut: o robô do AM não guarda fila de retomada (só o dos municípios); o aviso sem IA vai à revisão, como antes.
  for (const [id, avisos] of Object.entries(lidas.adiados)) for (const pub of avisos) lidas.revisao.push({ fonte: id, titulo: pub.titulo, orgao: pub.orgao.nome, link: pub.linkOficial, publicacao: pub.publicacao, motivo: "IA sem cota nesta rodada", inserido: false, campos: {} });
  const pncp = banco ? await lerPncpAm(banco) : [];
  const fontesAm = banco ? await lerFontesAm(banco) : [];
  const decisao = reconciliar({
    novas: lidas.novas, resultados: lidas.resultados, pncp,
    gravadas: SIMULAR ? [] : fontesAm.filter((l) => l.chave.startsWith(PREFIXO_DIARIOS)),
    outras: fontesAm.filter((l) => !l.chave.startsWith(PREFIXO_DIARIOS)),
  });
  decisao.gravar = await vincularAoPncp(decisao.gravar);
  const dedup = { jaNoPncp: decisao.jaNoPncp, repetidasEntreDiarios: decisao.repetidas, saemPorPncpOuResultado: decisao.apagar.length, antecedenciaMediaDias: media(decisao.antecedencias) };
  console.log(`Dedup: ${JSON.stringify(dedup)}${banco ? "" : " (sem chave do Supabase: dedup com o PNCP não foi feito)"}. Custo de IA: ${JSON.stringify(ia.uso)}.`);

  if (SIMULAR) imprimirSimulacao(decisao, lidas.revisao);
  else await gravar(banco, { decisao, lidos, revisao: lidas.revisao, status: { em: new Date().toISOString(), diarios: lidas.status, ia: ia.uso, dedup } });
  // Saída com erro faz o GitHub avisar por e-mail que os diários pararam (o que já foi gravado continua valendo).
  process.exitCode = codigoSaida(lidas.status, pedidos);
}

if (require.main === module) {
  main().catch((e) => { console.error("Erro fatal no robô dos diários do AM:", e); process.exit(1); });
}

module.exports = { reconciliar, montarLinha, vincularAoPncp, extrair, extrairEmLotes, imprimirExemplos, chaveFonte, codigoSaida, lerDiarios, lerPncpAm, lerFontesAm, apagarChaves, hojeIso, diasAtras, tempoRestanteMs };
