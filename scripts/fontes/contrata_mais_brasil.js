// Adaptador do Contrata+Brasil (o "Marketplace"/Mercado Gov do Governo Federal), contrato em scripts/fontes/README.md.
// Órgãos da União, estados e municípios publicam ali demandas pequenas de serviço (manutenção, reparo, chaveiro,
// instalação; muitas só para MEI) e de alimentos (PNAE, agricultura familiar). Cada demanda NÃO vai ao PNCP: o que
// vai é o edital de credenciamento da plataforma. É o "Marketplace (ID / Prazo para propostas)" que o ConLicitação
// mostra sem link (amostra de 26/12/2026 em _historico/comparativo-fontes-concorrentes-20261226.md).
//
// De onde vêm os dados (conferido em 26/12/2026):
//   robots.txt: não existe (404), sem regra. Termos de uso (/base/termos_de_uso/): nada sobre coleta automática;
//   conteúdo sob licença Creative Commons BY-ND 3.0. Fornecedor vê as oportunidades sem login (guia oficial do
//   Contrata+Brasil). Responde de IP dos EUA e da Europa (check-host.net, 26/12/2026). Sem captcha na listagem.
//   1. GET /oportunidades/?aba=TODAS&status_oportunidade=abertas&abertura_inicio=AAAA-MM-DD&abertura_fim=AAAA-MM-DD&page=N
//      Cartões HTML, 6 por página: título, órgão, "Cidade / UF" (só serviço), resumo, prazo (input timer_limit ISO)
//      e o link "Mais detalhes" (/oportunidades/<id>, /alimentos/oportunidade/<id>/detalhar ou /eventos/<id>/).
//      O cartão não tem data de publicação: a busca é feita dia a dia (abertura_inicio = abertura_fim) nos últimos
//      DIAS_UM_A_UM dias, e o dia da busca vira a publicação. O que abriu antes vem numa busca só, sem publicação.
//   2. GET do link (detalhe): descrição completa, "Apenas MEI" e, nos alimentos, "Localização: Cidade /UF".
// Ritmo: pelo menos ESPERA_MS (2 s) entre pedidos, além do intervalo do cliente; teto de MAX_PAGINAS_POR_BUSCA.
// Em 26/12/2026: 130 abertas (91 abertas nos últimos 14 dias, 6 antes de 26/11).
// Fora daqui de propósito: o edital de credenciamento (zip com link assinado) e a proposta (exige conta gov.br).
// shortcut: sem CNPJ do órgão no cartão, então sem deduplicação contra o PNCP; demanda de alimentos pela Lei 14.133
// pode também estar no PNCP. Se aparecer duplicata no painel, ler o CNPJ em /base/consultar-orgao/ e ligar ORGAO.cnpj.
const { textoDoHtml } = require("./html_texto");

const BASE = "https://contratamaisbrasil.sistema.gov.br";
const FONTE = { id: "contrata_mais_brasil", nome: "Contrata+Brasil — demandas de serviços e alimentos (Brasil todo)", portal: "Contrata+Brasil (Compras.gov)", paginaOficial: `${BASE}/oportunidades/` };
const ORGAO = { nome: "Vários (órgão de cada demanda)" };
const DIAS_UM_A_UM = 21;
const MAX_PAGINAS_POR_BUSCA = 10;
const ESPERA_MS = 2000;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const diaMenos = (dia, n) => new Date(Date.parse(dia) - n * 86400000).toISOString().slice(0, 10);
const hojeBrasilia = () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);

// Um pedido por vez, ESPERA_MS depois do fim do anterior (listagem e detalhe usam o mesmo ritmo).
let ultimoPedido = 0;
async function pedir(cliente, url, esperaMs = ESPERA_MS) {
  const falta = ultimoPedido + esperaMs - Date.now();
  if (falta > 0) await esperar(falta);
  try { return await cliente.texto(url); } finally { ultimoPedido = Date.now(); }
}

const urlBusca = (inicio, fim, pagina) => `${BASE}/oportunidades/?aba=TODAS&status_oportunidade=abertas&abertura_inicio=${inicio}&abertura_fim=${fim}${pagina > 1 ? `&page=${pagina}` : ""}`;

// Página da listagem -> [{ titulo, orgao, municipio, uf, resumo, limite, link }]; null se a lista sumiu (estrutura mudou).
function cartoes(html) {
  const i = String(html).indexOf('id="lista-oportunidades"');
  if (i < 0) return null;
  const saida = [];
  for (const bloco of html.slice(i).split('class="col-sm-12 col-md-6 col-lg-4 demanda-card"').slice(1)) {
    const pegar = (re) => { const m = re.exec(bloco); return m ? textoDoHtml(m[1]) : ""; };
    const link = /class="br-button primary medium mais-detalhes"\s+href="([^"]+)"/.exec(bloco);
    if (!link) continue;
    const local = /^(.*?)\s*\/\s*([A-Z]{2})$/.exec(pegar(/class="local-servico">([\s\S]*?)<\/div>/));
    saida.push({
      titulo: pegar(/class="[^"]*titulo-servico">([\s\S]*?)<\/div>/),
      orgao: pegar(/class="orgao-servico">([\s\S]*?)<\/div>/) || pegar(/class="br-avatar" title="([^"]*)"/),
      municipio: local ? local[1] : "",
      uf: local ? local[2] : "",
      resumo: pegar(/class="text-break">([\s\S]*?)<\/p>/).replace(/^OBJETO DA CONTRATA[CÇ][AÃ]O\s*/i, "").replace(/\s*\[\.\.\.\]$/, "…"),
      limite: (/value="(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})[^"]*" class="timer_limit"/.exec(bloco) || [])[1] || null,
      link: BASE + link[1],
    });
  }
  return saida;
}

const temProxima = (html, pagina) => String(html).includes(`page=${pagina + 1}"`);

// "/oportunidades/21606" -> "S-21606"; alimentos "A-1785"; eventos "E-988" (numerações separadas no portal).
function idDoLink(link) {
  const m = /\/(oportunidades|alimentos\/oportunidade|eventos)\/(\d+)/.exec(link);
  return m ? `${{ oportunidades: "S", eventos: "E" }[m[1]] || "A"}-${m[2]}` : null;
}

function itemDoCartao(c, diaPublicacao) {
  return {
    idExterno: idDoLink(c.link),
    // A busca já pede só as abertas; o prazo (encerramento) tira da tabela o que vencer.
    aberto: true,
    titulo: c.titulo,
    objeto: c.resumo ? `${c.titulo} — ${c.resumo}` : c.titulo,
    modalidade: "Contrata+Brasil",
    publicacao: diaPublicacao ? `${diaPublicacao}T00:00:00` : null,
    encerramento: c.limite,
    orgao: { nome: c.orgao, cnpj: null, uf: c.uf, municipio: c.municipio },
    linkOficial: c.link,
    linkEdital: null,
    versao: c.limite || "sem-prazo",
  };
}

// Página da demanda -> { descricao, soMei, municipio, uf } (campos ausentes ficam vazios).
function lerDetalhe(html) {
  const desc = /<p class="desc">([\s\S]*?)<\/p>/.exec(html);
  const local = /Localiza[cç][aã]o:\s*([^</]+?)\s*\/\s*([A-Z]{2})\s*</.exec(html);
  return {
    descricao: desc ? textoDoHtml(desc[1]) : "",
    soMei: /Apenas MEI<\/span>\s*<span class="val">\s*Sim/i.test(html),
    municipio: local ? textoDoHtml(local[1]) : "",
    uf: local ? local[2] : "",
  };
}

async function listar({ cliente, desdeIso, tempoRestanteMs = () => Infinity, esperaMs = ESPERA_MS, hoje = hojeBrasilia() }) {
  const buscas = [];
  for (let i = 0; i < DIAS_UM_A_UM; i++) buscas.push({ inicio: diaMenos(hoje, i), fim: diaMenos(hoje, i), publicacao: diaMenos(hoje, i) });
  buscas.push({ inicio: desdeIso, fim: diaMenos(hoje, DIAS_UM_A_UM), publicacao: null });
  const itens = new Map();
  for (const b of buscas) {
    for (let p = 1; p <= MAX_PAGINAS_POR_BUSCA; p++) {
      // Sem tempo: devolve o que leu; o que não foi visto fica no banco como estava.
      if (tempoRestanteMs() < 20000) return [...itens.values()];
      const html = await pedir(cliente, urlBusca(b.inicio, b.fim, p), esperaMs);
      const lista = cartoes(html);
      if (!lista) throw new Error("Contrata+Brasil: lista de oportunidades não encontrada (a estrutura mudou?)");
      for (const c of lista) {
        const item = itemDoCartao(c, b.publicacao);
        if (item.idExterno && !itens.has(item.idExterno)) itens.set(item.idExterno, item);
      }
      if (!temProxima(html, p)) break;
    }
  }
  return [...itens.values()];
}

async function detalhe(item, ctx) {
  const d = lerDetalhe(await pedir(ctx.cliente, item.linkOficial, ctx.esperaMs));
  const texto = d.descricao ? `${item.titulo} — ${d.descricao}`.slice(0, 2000) : item.objeto;
  return {
    ...item,
    objeto: d.soMei ? `${texto} (só MEI)` : texto,
    orgao: { ...item.orgao, uf: item.orgao.uf || d.uf, municipio: item.orgao.municipio || d.municipio },
  };
}

const anexos = () => [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, cartoes, lerDetalhe, itemDoCartao, idDoLink, urlBusca };
