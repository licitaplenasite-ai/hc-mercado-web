// Adaptador do Portal de Compras Públicas (portaldecompraspublicas.com.br, ECustomize), contrato em
// scripts/fontes/README.md. Portal privado de disputa usado por ~8% das prefeituras com licitação aberta.
// Quase tudo é Lei 14.133 e o próprio portal envia ao PNCP; o que interessa aqui é o que NÃO vai ao PNCP por ele:
//   - processo em que o portal avisa "não será encaminhado ao PNCP através do Portal de Compras Públicas por decisão
//     e configuração do ente comprador" (amostra de 26/12/2026: 18 de 35 abertos; muitos são municípios até 20 mil
//     habitantes, que podem ficar fora do PNCP até 01/04/2027);
//   - processo fora da Lei 14.133 (lei14133 = false: chamada pública da agricultura familiar, Lei 13.303 etc.).
// O resto (o portal envia ao PNCP) volta com aberto: false e não é gravado.
//
// De onde vêm os dados (conferido em 26/12/2026; robots.txt só proíbe os parâmetros da busca antiga — ttCD_CHAVE, v,
// rdCampoPesquisado, Busca, Objeto, Orgao, Abertura, Publicacao, OrderBy —, que não são usados; o site não publica
// termos de uso, só aviso de privacidade e política de cookies):
//   1. GET /processos?status=1&tipoData=2&dataInicial=D&dataFinal=D&pagina=N, um dia D por vez (ontem e hoje)
//      Listagem pública (Next.js, HTML já renderizado), 12 cartões por página: status "Recebendo Propostas" (1),
//      publicados no dia D (tipoData=2 = publicação). ~150 a 190 publicações por dia útil (até 16 páginas).
//      A lista vem pela data de ABERTURA, a mais distante primeiro, e "filtroOrdenacao" (Mais recentes/antigos) não
//      muda a ordem (testado em 26/12): por isso lê TODAS as páginas do dia; um teto cortaria os prazos mais curtos.
//   2. GET da página do processo (link do cartão): o objeto "process" (JSON no fluxo do Next) traz número, comprador,
//      cidade, modalidade, datas, lei14133, resumo do objeto; o andamento traz o aviso de "não será encaminhado ao PNCP".
//   O sitemap.xml não serve: a parte de processos parou em 25/11/2026 (id 468449; os novos passam de 533000).
// Ritmo: 1 pedido a cada 2 s (o cliente já espera 1 s; aqui mais 1 s); ~32 páginas e até MAX_NOVOS processos por rodada.
//
// Deduplicação contra o PNCP: a página não mostra CNPJ do comprador (o único CNPJ é o da ECustomize, no rodapé).
// Por isso cruza com as linhas do PNCP já gravadas (mesma UF, município e família de modalidade; mesmo número com
// 2 palavras do objeto em comum, ou mesmo começo de objeto; regra do tce_ce.js) nos primeiros DIAS_CRUZAR_PNCP dias.
// Triagem: a decisão de cada processo (entra ou não) fica em dados_robo "pcp_triagem" para não reabrir a página do
// processo a cada rodada; o item aceito é guardado junto e devolvido enquanto estiver no prazo.
// shortcut: processo aceito que sai de "Recebendo Propostas" (cancelado, suspenso) só some no prazo; ler o status de
// novo pela página se o painel mostrar processo cancelado.
const { agoraBrasilia, decodificar, textoDoHtml } = require("./html_texto");
const { limparEspacos } = require("./comum");
const { indicePncp, duplicadoNoPncp } = require("./tce_ce");

const BASE = "https://www.portaldecompraspublicas.com.br";
const FONTE = { id: "pcp", nome: "Portal de Compras Públicas — processos que o portal não envia ao PNCP", portal: "Portal de Compras Públicas", paginaOficial: `${BASE}/processos` };
const ORGAO = { nome: "Vários (comprador de cada processo)" };
// Trava contra laço infinito, não teto de coleta: o maior dia visto teve 191 publicações (16 páginas).
const MAX_PAGINAS_DIA = 60;
const MAX_NOVOS = 60;
// Ontem e hoje: as rodadas são a cada ~6 h, então cada publicação passa por 4 rodadas antes de sair da janela.
const JANELA_DIAS = 1;
// Ontem e hoje vazios (feriado emendado com fim de semana): até 5 dias para trás, o feriadão mais longo do ano.
const JANELA_DIAS_SEM_EXPEDIENTE = 5;
const DIAS_CRUZAR_PNCP = 10;
const DIAS_MEMORIA_RECUSADO = 7;
// Aceito sem prazo nem publicação: sai N dias depois de visto (mesma janela do coletor para item sem prazo).
const DIAS_SEM_PRAZO = 30;
// Página do processo sem os dados: tenta de novo na rodada seguinte e desiste na 2ª falha (não gasta a cota sempre).
const TENTATIVAS_SEM_DADOS = 2;
// Estrutura mudada: tantas decisões nos últimos DIAS_ALARME dias e nenhuma aceita acusa erro. Entre os de prazo curto
// só ~5% entram (amostra de 24/12/2026: 2 de 44), então o mínimo é alto para não dar alarme falso.
const MINIMO_DECIDIDOS_PARA_ALARME = 150;
const DIAS_ALARME = 2;
const CHAVE_TRIAGEM = "pcp_triagem";
const URL_LISTA = (dia, pagina) => `${BASE}/processos?status=1&tipoData=2&dataInicial=${dia}&dataFinal=${dia}&pagina=${pagina}`;
const NAO_ENVIA_PNCP = /n[aã]o ser[aá] encaminhado ao PNCP/i;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
// Mesma família do coletor (evita require circular de coletar_fontes_extras.js, que carrega este adaptador).
const familia = (modalidade) => require("../coletar_fontes_extras").familia(modalidade);

// Listagem -> [{ id, uf, link, situacao }]; null quando não há nem cartão nem o contador "N registros" (estrutura mudou).
function lerListagem(html) {
  const cartoes = String(html).split('data-slot="card"').slice(1);
  const saida = [];
  for (const c of cartoes) {
    const link = /href="(\/processos\/([a-z]{2})\/[^"]+-(\d+))"/.exec(c);
    if (!link) continue;
    const situacao = /data-slot="badge"[^>]*title="([^"]+)"/.exec(c);
    saida.push({ id: link[3], uf: link[2].toUpperCase(), link: BASE + decodificar(link[1]), situacao: situacao ? decodificar(situacao[1]) : "" });
  }
  if (!saida.length && !/>\s*0(?:<!-- -->)?\s*registros/.test(html)) return null;
  return saida;
}

// Fim do objeto JSON que começa em texto[inicio] ("{"), contando chaves só fora de aspas; -1 se não fechar.
function fimDoObjeto(texto, inicio) {
  let nivel = 0;
  let emTexto = false;
  for (let j = inicio; j < texto.length; j++) {
    const ch = texto[j];
    if (emTexto) {
      if (ch === "\\") j += 1;
      else if (ch === '"') emTexto = false;
    } else if (ch === '"') emTexto = true;
    else if (ch === "{") nivel += 1;
    else if (ch === "}" && --nivel === 0) return j;
  }
  return -1;
}

// Página do processo -> { processo (objeto "process" do Next), naoEnviaPncp }; null se não achar o objeto.
function lerProcesso(html) {
  let voo = "";
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) voo += JSON.parse(m[1]);
  const i = voo.indexOf('"process":{');
  const fim = i < 0 ? -1 : fimDoObjeto(voo, i + 10);
  if (fim < 0) return null;
  try {
    return { processo: JSON.parse(voo.slice(i + 10, fim + 1)), naoEnviaPncp: NAO_ENVIA_PNCP.test(voo) };
  } catch {
    return null;
  }
}

// Entra quando o portal não manda ao PNCP (aviso explícito) ou quando o processo não é da Lei 14.133.
const entra = ({ processo, naoEnviaPncp }) => naoEnviaPncp || processo.lei14133 === false;

function itemDoProcesso({ processo: p }, cartao) {
  const n = /^\s*(.+?)\s*\/\s*(\d{4})\s*$/.exec(p.numeroProcesso || "");
  // tipoPregao é a modalidade ("Pregão para Registro de Preços", "Concorrência"): é o que liga a família no cruzamento.
  const modalidade = limparEspacos(p.tipoPregao || p.tipoLicitacao) || null;
  return {
    idExterno: String(p.codigoLicitacao || cartao.id),
    aberto: Boolean(p.statusProcesso && p.statusProcesso.codigo === 1),
    objeto: textoDoHtml(p.resumo),
    modalidade,
    numero: n ? n[1] : p.numeroProcesso || null,
    ano: n ? Number(n[2]) : null,
    processo: p.numeroProcesso ? `${modalidade || "Processo"} nº ${p.numeroProcesso}` : null,
    srp: /registro\s+de\s+pre[cç]o/i.test(`${p.tipoPregao || ""} ${p.tipoLicitacao || ""}`),
    publicacao: p.dataHoraPublicacao || null,
    encerramento: p.dataHoraFinalRecebimentoPropostas || p.dataHoraAbertura || null,
    orgao: { nome: limparEspacos(p.razaoSocialComprador), cnpj: null, uf: cartao.uf, municipio: limparEspacos(p.cidadeEstadoComprador) },
    linkOficial: cartao.link,
    linkEdital: null,
    versao: `${p.statusProcesso ? p.statusProcesso.codigo : ""}|${p.dataHoraAbertura || ""}`,
  };
}

const temBanco = () => process.env.SIMULAR !== "1" && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);

// Linhas do PNCP já gravadas do mesmo município ({ municipio, numero, ano, objeto, modalidade }).
async function linhasPncpDoMunicipio(uf, municipio) {
  const { restFetch } = require("../supabase_dados");
  const filtro = `&uf=eq.${encodeURIComponent(uf)}&numero_controle_pncp=not.is.null&dado->>municipio=ilike.${encodeURIComponent(municipio.replace(/[*,()]/g, ""))}`;
  return (await restFetch(`oportunidades_abertas?select=municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto,modalidade:dado->>modalidadeNome${filtro}&limit=2000`)).json();
}

// Aceitos dos últimos DIAS_CRUZAR_PNCP dias que já aparecem no PNCP (mesma família de modalidade): viram recusados
// e o coletor apaga a linha. Município que falhar (ou sem tempo) fica para a próxima rodada.
async function cruzarComPncp(triagem, hoje, buscarLinhas, tempoRestanteMs = () => Infinity) {
  const porMunicipio = new Map();
  for (const [id, t] of Object.entries(triagem)) {
    if (!t.entra || String(t.item.publicacao || t.visto || "").slice(0, 10) < somarDias(hoje, -DIAS_CRUZAR_PNCP)) continue;
    const k = `${t.item.orgao.uf}|${t.item.orgao.municipio}`;
    if (!porMunicipio.has(k)) porMunicipio.set(k, []);
    porMunicipio.get(k).push(id);
  }
  for (const [k, ids] of porMunicipio) {
    const [uf, municipio] = k.split("|");
    if (!municipio) continue;
    if (tempoRestanteMs() < 10000) break;
    let linhas;
    try {
      linhas = await buscarLinhas(uf, municipio);
    } catch (e) {
      console.log(`[pcp] cruzamento com o PNCP de ${municipio}/${uf} falhou (${e.message}); fica para a próxima rodada.`);
      continue;
    }
    for (const id of ids) {
      const item = triagem[id].item;
      const indice = indicePncp(linhas.filter((l) => familia(l.modalidade) === familia(item.modalidade)));
      if (duplicadoNoPncp(item, indice)) triagem[id] = { entra: false, motivo: "pncp", visto: hoje };
    }
  }
}

// Recusado some da memória depois de DIAS_MEMORIA_RECUSADO dias sem aparecer; aceito, quando o prazo passa.
function podar(triagem, hoje) {
  const saida = {};
  for (const [id, t] of Object.entries(triagem)) {
    const fimAceito = () => String(t.item.encerramento || t.item.publicacao || "").slice(0, 10) || somarDias(t.visto || hoje, DIAS_SEM_PRAZO);
    const fim = t.entra ? fimAceito() : somarDias(t.visto || hoje, DIAS_MEMORIA_RECUSADO);
    if (fim >= hoje) saida[id] = t;
  }
  return saida;
}

// Cartões publicados ontem e hoje, um dia por vez e todas as páginas (o mesmo processo em duas páginas fica uma vez).
async function lerCartoesDoDia(pedir, dia, cartoes, tempoRestanteMs) {
  for (let pagina = 1; pagina <= MAX_PAGINAS_DIA && tempoRestanteMs() > 20000; pagina++) {
    const lidos = lerListagem(await pedir(URL_LISTA(dia, pagina)));
    // Depois da 1ª página, página sem cartões (e sem o contador) é só o fim do dia (12 exatos na anterior).
    if (!lidos && pagina > 1) break;
    if (!lidos) throw new Error("Portal de Compras Públicas: listagem sem cartões nem contador (a estrutura mudou?)");
    for (const c of lidos) cartoes.set(c.id, c);
    if (lidos.length < 12) break;
    if (pagina === MAX_PAGINAS_DIA) console.log(`[pcp] ${MAX_PAGINAS_DIA} páginas em ${dia}: a paginação não terminou (a estrutura mudou?).`);
  }
}

async function lerCartoes(pedir, hoje, tempoRestanteMs) {
  const cartoes = new Map();
  for (let d = JANELA_DIAS; d >= 0; d--) await lerCartoesDoDia(pedir, somarDias(hoje, -d), cartoes, tempoRestanteMs);
  // Fim de semana e feriado (25/12/2026: "0 registros" em 25 e 26) zeram ontem e hoje: volta dia a dia até achar
  // publicação. Sem isso, o que saiu no último dia útil nunca era lido e a fonte contava falha a cada rodada vazia.
  for (let d = JANELA_DIAS + 1; !cartoes.size && d <= JANELA_DIAS_SEM_EXPEDIENTE; d++) await lerCartoesDoDia(pedir, somarDias(hoje, -d), cartoes, tempoRestanteMs);
  return cartoes;
}

// Abre a página de cada processo novo (até MAX_NOVOS) e anota a decisão na triagem. Devolve as contagens da rodada.
async function triarNovos(cartoes, triagem, pedir, hoje, tempoRestanteMs) {
  const conta = { lidos: 0, semDados: 0, aceitos: 0 };
  // A lista vem pela abertura, a mais distante primeiro: de trás para frente, o prazo mais curto é aberto antes.
  for (const c of [...cartoes.values()].reverse()) {
    const t = triagem[c.id];
    if (t && t.entra !== undefined) { t.visto = hoje; continue; }
    // Sem tempo ou acima do teto: fica para a próxima rodada (continua na janela de publicação).
    if (conta.lidos >= MAX_NOVOS || tempoRestanteMs() < 20000) continue;
    conta.lidos += 1;
    const lido = lerProcesso(await pedir(c.link));
    if (!lido) {
      conta.semDados += 1;
      const falhas = ((t && t.semDados) || 0) + 1;
      triagem[c.id] = falhas >= TENTATIVAS_SEM_DADOS ? { entra: false, motivo: "sem-dados", visto: hoje } : { semDados: falhas, visto: hoje };
      continue;
    }
    const aceito = entra(lido);
    if (aceito) conta.aceitos += 1;
    triagem[c.id] = aceito ? { entra: true, item: itemDoProcesso(lido, c), visto: hoje, em: hoje } : { entra: false, motivo: "envia-pncp", visto: hoje, em: hoje };
  }
  return conta;
}

async function listar({ cliente, tempoRestanteMs = () => Infinity, hojeIso = agoraBrasilia().slice(0, 10), triagem: triagemDada, buscarLinhas, salvar, pausaMs = 1000 }) {
  const pedir = async (url) => { await esperar(pausaMs); return cliente.texto(url); };
  const banco = triagemDada === undefined && temBanco() ? require("../supabase_dados") : null;
  const guardar = async (t) => { if (banco) await banco.salvarBlob("dados_robo", CHAVE_TRIAGEM, t); else if (salvar) salvar(t); };
  let triagem = triagemDada || (banco ? (await banco.buscarBlob("dados_robo", CHAVE_TRIAGEM)) || {} : {});

  const cartoes = await lerCartoes(pedir, hojeIso, tempoRestanteMs);
  const conta = await triarNovos(cartoes, triagem, pedir, hojeIso, tempoRestanteMs);
  // Grava antes do cruzamento: uma falha no banco não joga fora as páginas já lidas.
  triagem = podar(triagem, hojeIso);
  await guardar(triagem);
  console.log(`[pcp] ${cartoes.size} cartões; ${conta.lidos} processos novos lidos, ${conta.aceitos} entram, ${conta.semDados} sem dados.`);
  if (conta.lidos && conta.semDados === conta.lidos) throw new Error(`Portal de Compras Públicas: nenhuma das ${conta.lidos} páginas de processo trouxe os dados (a estrutura mudou?)`);
  const recentes = Object.values(triagem).filter((t) => t.em && t.em >= somarDias(hojeIso, -DIAS_ALARME));
  if (recentes.length >= MINIMO_DECIDIDOS_PARA_ALARME && !recentes.some((t) => t.entra)) throw new Error(`Portal de Compras Públicas: ${recentes.length} processos decididos em ${DIAS_ALARME} dias e nenhum aceito (o aviso de "não será encaminhado ao PNCP" mudou?)`);

  if (banco || buscarLinhas) {
    await cruzarComPncp(triagem, hojeIso, buscarLinhas || linhasPncpDoMunicipio, tempoRestanteMs);
    await guardar(triagem);
  }
  // Recusados voltam fechados (contam como lidos e apagam a linha de quem virou duplicata do PNCP); quem ainda espera
  // nova tentativa (sem dados) não volta.
  return Object.entries(triagem).filter(([, t]) => t.entra !== undefined).map(([id, t]) => (t.entra ? t.item : { idExterno: id, aberto: false }));
}

const detalhe = async (item) => item;
const anexos = () => [];

module.exports = { FONTE, ORGAO, MAX_NOVOS, listar, detalhe, anexos, lerListagem, lerProcesso, fimDoObjeto, entra, itemDoProcesso, cruzarComPncp, podar, lerCartoes, URL_LISTA };
