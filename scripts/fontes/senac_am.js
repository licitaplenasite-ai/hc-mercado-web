// Adaptador do SENAC Amazonas (Sistema S), contrato em scripts/fontes/README.md. O SENAC compra pelo regulamento
// próprio e publica as licitações só no site regional (não vai ao PNCP). Substitui a parte SENAC do robô antigo
// scripts/coletar_sistema_s_am.js, agora no mesmo fluxo das outras fontes (oportunidades_abertas).
//
// De onde vêm os dados (conferido em 30/11/2026; robots.txt "User-agent: * / Disallow:" — tudo liberado; público,
// sem login nem captcha):
//   1. GET https://am.senac.br/licitacoes/?paged=N   -> lista (10 por página, mais nova primeiro): número, modalidade,
//      abertura (só a data), objeto, situação ("Em processo", "Encerrado", "Cancelado") e o link "Saiba mais".
//   2. GET https://am.senac.br/licitacao/<slug>/      -> página do processo com os anexos datados (edital, aviso,
//      impugnações). A data do primeiro anexo vira a publicação (a lista não traz).
const { textoDoHtml, decodificar, dataBr } = require("./html_texto");

const BASE = "https://am.senac.br";
const FONTE = { id: "senac_am", nome: "SENAC Amazonas — Licitações", portal: "Site do SENAC/AM", paginaOficial: `${BASE}/licitacoes/` };
const ORGAO = { nome: "SENAC - Administração Regional no Amazonas", uf: "AM", municipio: "Manaus" };

// Texto do campo "<span>Rótulo</span>valor</p>" de um bloco da lista ou da página do processo.
function campo(bloco, rotulo) {
  const m = new RegExp(`<span>${rotulo}</span>([\\s\\S]*?)</p>`, "i").exec(bloco);
  return m ? textoDoHtml(m[1]) : "";
}

// "006/2026" -> { numero: "006", ano: 2026 }.
function numeroDoProcesso(txt) {
  const m = /(\d{1,5})\s*\/\s*(\d{4})/.exec(String(txt || ""));
  return m ? { numero: m[1], ano: Number(m[2]) } : null;
}

// Um <li id="post-..."> da lista -> item normalizado. O id é o slug do link ("0062026-pregao-eletronico"), estável
// e único mesmo quando duas modalidades repetem o número.
function itemDoBloco(bloco) {
  const link = decodificar((/href="([^"]+)"[^>]*>\s*Saiba mais/i.exec(bloco) || [])[1] || "");
  const slug = (/\/licitacao\/([^/?#]+)/.exec(link) || [])[1];
  const objeto = campo(bloco, "Objeto");
  if (!slug || !objeto) return null;
  const situacao = campo(bloco, "Situa[çc][ãa]o");
  const abertura = dataBr(campo(bloco, "Abertura"));
  const num = numeroDoProcesso(campo(bloco, "N[º°o] da Licita[çc][ãa]o"));
  const modalidade = campo(bloco, "Modalidade");
  return {
    idExterno: slug,
    aberto: /progresso|processo|aberto|andamento/i.test(situacao) && !/encerr|cancel|revog|suspens/i.test(situacao),
    objeto,
    modalidade,
    numero: num ? num.numero : null,
    ano: num ? num.ano : null,
    processo: num ? `${modalidade} ${num.numero}/${num.ano}` : null,
    srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
    publicacao: null,
    encerramento: abertura,
    orgao: { ...ORGAO, cnpj: null },
    linkOficial: link,
    versao: `${situacao}|${abertura}`,
  };
}

function itensDaPagina(html) {
  return String(html).split(/<li\s+id="post-\d+"/i).slice(1).map((b) => itemDoBloco(b.split("</li>")[0])).filter(Boolean);
}

async function listar({ cliente, desdeIso, maxPaginas = 5, tempoRestanteMs = () => Infinity }) {
  const itens = [];
  for (let pagina = 1; pagina <= maxPaginas && tempoRestanteMs() > 20000; pagina++) {
    const doLote = itensDaPagina(await cliente.texto(pagina === 1 ? FONTE.paginaOficial : `${FONTE.paginaOficial}?paged=${pagina}`));
    if (!doLote.length) {
      if (pagina === 1) throw new Error("SENAC/AM: lista de licitações sem processos (a estrutura mudou?)");
      break;
    }
    itens.push(...doLote);
    // A lista vem da abertura mais nova para a mais velha: passou da janela, as próximas páginas também passaram.
    if (doLote.some((i) => i.encerramento && i.encerramento.slice(0, 10) < desdeIso)) break;
  }
  return itens;
}

// Anexos da página do processo: "<span>06/11/2026 - <a href="...">nome.pdf</a></span>".
function anexosDaPagina(html) {
  const lista = [];
  for (const [, data, url, nome] of String(html).matchAll(/<span>\s*(\d{2}\/\d{2}\/\d{4})\s*-\s*<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    lista.push({ nome: textoDoHtml(nome), url: decodificar(url), publicadoEm: dataBr(data) });
  }
  return lista;
}

async function detalhe(item, { cliente }) {
  const anexos = anexosDaPagina(await cliente.texto(item.linkOficial));
  const datas = anexos.map((a) => a.publicadoEm).filter(Boolean).sort();
  const edital = anexos.find((a) => /edital/i.test(a.nome)) || anexos.find((a) => /aviso/i.test(a.nome));
  return { ...item, anexos, publicacao: item.publicacao || datas[0] || null, linkEdital: edital ? edital.url : item.linkEdital };
}

const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itensDaPagina, anexosDaPagina, numeroDoProcesso };
