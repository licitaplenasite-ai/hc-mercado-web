// Adaptador dos leilões de imóveis da CAIXA (Venda de Imóveis CAIXA), contrato em scripts/fontes/README.md.
// A CAIXA vende os imóveis retomados pela Lei 9.514/97 (Leilão SFI) e pela "Licitação Aberta" (disputa on-line
// conduzida por leiloeiro) no próprio portal; nada disso vai ao PNCP (CNPJ 00.360.305/0001-04 sem leilão aberto no
// PNCP, consulta de 30/11/2026).
//
// De onde vêm os dados (conferido em 30/11/2026; venda-imoveis.caixa.gov.br não tem robots.txt (404), sem login nem
// captcha nas duas URLs abaixo):
//   1. GET https://venda-imoveis.caixa.gov.br/listaweb/Lista_imoveis_<UF>.csv  (lista pública do botão "Baixar lista
//      de imóveis", ISO-8859-1, ";"): nº do imóvel, UF, cidade, bairro, endereço, preço, avaliação, desconto,
//      financiamento, descrição, modalidade de venda, link. Sem data do leilão nem de publicação.
//   2. Página do imóvel (link da lista, UTF-8): "Data do 1º Leilão - 01/12/2026 - 10h00", "Data do 2º Leilão - ...",
//      "Data da Licitação Aberta - ...", "Edital: 0053/0226 - CPA/RE", "Edital publicado em: 30/11/2026 12:50:22"
//      e o PDF do edital (ExibeDoc('/editais/EL....PDF')). A matrícula (PDF com dado de pessoa) não é lida.
// Só entram "Leilão SFI" e "Licitação Aberta": "Venda Direta Online" e "Venda Online" são venda direta, não leilão.
// shortcut: só as UFS abaixo (a página de cada imóvel é lida no detalhe, 1 por segundo e MAX_DETALHES por rodada;
// o Brasil inteiro passa de 10 mil imóveis). Ampliar quando houver cliente de leilão em outra UF.
const { limparEspacos, FORA_DO_BRASIL } = require("./comum");
const { decodificar, textoDoHtml, dataBr } = require("./html_texto");

const SITE = "https://venda-imoveis.caixa.gov.br";
const UFS = ["AM"];
const FONTE = {
  id: "caixa_imoveis",
  nome: "CAIXA — leilões de imóveis (Leilão SFI e Licitação Aberta)",
  portal: "Venda de Imóveis CAIXA",
  paginaOficial: `${SITE}/sistema/busca-imovel.asp`,
};
// Um órgão só, mas em todas as UFs: a UF e o município vão em cada item. Sem cnpj aqui de propósito (o robô só
// compara com o PNCP quando ORGAO.cnpj existe, e a CAIXA não publica estes leilões lá).
const ORGAO = { nome: "CAIXA ECONOMICA FEDERAL", uf: null, municipio: null };
const CNPJ = "00360305000104";
const MODALIDADES = { "leilao sfi": "Leilão - CAIXA (Leilão SFI)", "licitacao aberta": "Leilão - CAIXA (Licitação Aberta)" };

const norm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const urlLista = (uf) => `${SITE}/listaweb/Lista_imoveis_${uf}.csv`;
const titulo = (t) => limparEspacos(t).toLowerCase().replace(/(^|[\s/-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

// Texto do CSV -> itens (só leilão). Cabeçalho localizado pela coluna "N° do imóvel" (a 1ª linha é o título da lista).
function lerLista(texto) {
  const linhas = String(texto).split(/\r?\n/);
  const iCab = linhas.findIndex((l) => /^\s*N.\s*do\s+im[oó]vel\s*;/i.test(l));
  if (iCab < 0) throw new Error("CAIXA: a lista de imóveis veio sem o cabeçalho \"N° do imóvel\" (a estrutura mudou?)");
  const itens = [];
  for (const linha of linhas.slice(iCab + 1)) {
    const c = linha.split(";").map(limparEspacos);
    if (c.length < 12 || !/^\d+$/.test(c[0])) continue;
    const [numero, uf, cidade, bairro, endereco, preco, avaliacao, desconto, financiamento, descricao, modalidadeVenda, link] = c;
    const chave = Object.keys(MODALIDADES).find((k) => norm(modalidadeVenda).startsWith(k));
    if (!chave) continue;
    const linkOficial = link.startsWith(`${SITE}/`) ? link : `${SITE}/sistema/detalhe-imovel.asp?hdnimovel=${numero}`;
    const municipio = titulo(cidade);
    const valores = `Valor mínimo R$ ${preco} (avaliação R$ ${avaliacao}${Number(String(desconto).replace(",", ".")) > 0 ? `, desconto ${desconto}%` : ""})`;
    itens.push({
      idExterno: numero,
      aberto: true,
      objeto: `${descricao.replace(/[\s,.]+$/, "")}. ${endereco.replace(/[\s,]+$/, "")}, ${titulo(bairro)}, ${municipio}/${uf}. ${valores}. Financiamento: ${/^s/i.test(financiamento) ? "aceita" : "não aceita"}.`,
      modalidade: MODALIDADES[chave],
      numero,
      ano: null,
      publicacao: null,
      encerramento: null,
      orgao: { nome: ORGAO.nome, cnpj: CNPJ, uf, municipio },
      linkOficial,
      linkEdital: null,
      // Preço ou modalidade novos = imóvel relançado: relê a página (datas e edital novos).
      versao: `${chave}|${preco}`,
      // "89.575,84" -> 89575.84 (paraLinha só aproveita número).
      valorMinimo: Number(String(preco).replace(/\./g, "").replace(",", ".")) || null,
    });
  }
  return itens;
}

// Página do imóvel -> datas do leilão, edital e publicação. Datas na ordem da página (1º, 2º leilão).
function lerDetalhe(html) {
  const texto = textoDoHtml(html);
  const datas = [...texto.matchAll(/Data d[oa] ([^-]{3,40}?) - (\d{2}\/\d{2}\/\d{4} - \d{1,2}h\d{2})/g)].map((m) => ({ rotulo: limparEspacos(m[1]), quando: dataBr(m[2]) })).filter((d) => d.quando);
  const edital = /Edital:\s*([0-9]{3,5}\/[0-9]{3,5}\s*-\s*[A-Z/]+)/.exec(texto);
  const publicado = /Edital publicado em:\s*(\d{2}\/\d{2}\/\d{4}\s+\d{1,2}:\d{2})/.exec(texto);
  const doc = /ExibeDoc\('(\/editais\/(?!matricula\/)[^']+\.pdf)'\)/i.exec(html);
  return {
    datas,
    edital: edital ? limparEspacos(edital[1]) : null,
    publicacao: publicado ? dataBr(publicado[1]) : null,
    linkEdital: doc ? SITE + decodificar(doc[1]) : null,
  };
}

async function listar({ cliente }) {
  const itens = [];
  for (const uf of UFS) {
    // ISO-8859-1: bytes() + latin1, porque texto() leria como UTF-8 e estragaria os acentos.
    // O firewall da CAIXA (Azion + ShieldSquare) dá 403 a qualquer IP de fora do Brasil, inclusive ao GitHub Actions.
    const csv = await cliente.bytes(urlLista(uf)).catch((e) => {
      throw /^HTTP 403 em /.test(e.message) ? new Error(`CAIXA: ${FORA_DO_BRASIL} — ${e.message}`) : e;
    });
    itens.push(...lerLista(csv.toString("latin1")));
  }
  return itens;
}

// Encerramento = última data de disputa (2º leilão, quando houver): até lá ainda dá para participar.
async function detalhe(item, { cliente }) {
  const d = lerDetalhe(await cliente.texto(item.linkOficial));
  if (!d.datas.length) return item;
  const quando = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
  const agenda = d.datas.map((x) => `${x.rotulo}: ${quando(x.quando)}`).join("; ");
  return {
    ...item,
    objeto: `${item.objeto} ${agenda}.${d.edital ? ` Edital ${d.edital}.` : ""}`,
    processo: d.edital || item.processo || null,
    publicacao: d.publicacao || item.publicacao,
    encerramento: d.datas[d.datas.length - 1].quando,
    linkEdital: d.linkEdital,
    anexos: d.linkEdital ? [{ nome: `Edital ${d.edital || ""}`.trim(), url: d.linkEdital, publicadoEm: d.publicacao }] : [],
  };
}

const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, UFS, listar, detalhe, anexos, lerLista, lerDetalhe, urlLista };
