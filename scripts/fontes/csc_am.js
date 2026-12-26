// Adaptador do CSC/AM (Centro de Serviços Compartilhados do Amazonas), contrato em scripts/fontes/README.md.
// O CSC é a central de compras do Governo do Amazonas. A página "Licitações" do site lista as concorrências
// presenciais (técnica e preço) e tomadas de preço que ele conduz para as secretarias (SECOM, SEAP, SEINFRA...).
// Os pregões do Estado ficam no E-Compras AM, cujo robots.txt proíbe tudo (ver README): não entram aqui.
//
// De onde vêm os dados (conferido em 26/12/2026; robots.txt inexistente (404), público, sem login nem captcha,
// abre dos EUA e da Europa pelo check-host.net):
//   GET https://www.csc.am.gov.br/site/licitacao  -> 10 por página, mais nova primeiro: número ("CC 002/26"),
//   objeto (termina com a secretaria), "Data" (publicação) e o botão "Consultar" (pasta pública no Google Drive com
//   edital e anexos). O "Status" é "Ativa" em todas, até nas de 2022: não serve para saber se está aberta.
// Sem data da sessão na lista: o robô deixa a concorrência no painel por JANELA_SEM_PRAZO_DIAS desde a publicação.
// shortcut: só a página 1 (10 concorrências, mais de um ano em 2025-2026); paginar se o ritmo passar de 10 em 120 dias.
const { textoDoHtml, decodificar, dataBr } = require("./html_texto");

const SITE = "https://www.csc.am.gov.br";
const FONTE = { id: "csc_am", nome: "CSC/AM — concorrências do Governo do Amazonas", portal: "Site do CSC/AM", paginaOficial: `${SITE}/site/licitacao` };
// shortcut: sem cnpj (a concorrência sai no PNCP com o CNPJ da secretaria, não do CSC); deduplicar por secretaria se repetir.
const ORGAO = { nome: "CENTRO DE SERVIÇOS COMPARTILHADOS DO AMAZONAS - CSC/AM", uf: "AM", municipio: "Manaus" };
const MODALIDADES = { CC: "Concorrência - Presencial", TP: "Tomada de Preços", "CONCORRÊNCIA PRESENCIAL": "Concorrência - Presencial" };

// "CC 002/26" -> { sigla: "CC", numero: "002", ano: 2026 }; ano de 2 dígitos é 20xx.
function numeroDoProcesso(txt) {
  const m = /^(.*?)\s*(\d{1,4})\s*\/\s*(\d{2}|\d{4})$/.exec(String(txt || "").trim());
  if (!m) return null;
  return { sigla: m[1].trim().toUpperCase(), numero: m[2], ano: Number(m[3].length === 2 ? `20${m[3]}` : m[3]) };
}

// Um <div class="lic-item"> -> item normalizado; bloco sem número ou sem objeto é ignorado.
function itemDoBloco(bloco) {
  const num = numeroDoProcesso(textoDoHtml((/class="lic-num">([\s\S]*?)<\/span>/.exec(bloco) || [])[1]));
  const objeto = textoDoHtml((/class="lic-desc">([\s\S]*?)<\/p>/.exec(bloco) || [])[1]);
  if (!num || !objeto) return null;
  const publicacao = dataBr(textoDoHtml((/Data:\s*<strong>([\s\S]*?)<\/strong>/.exec(bloco) || [])[1]));
  const pasta = decodificar((/href="(https:\/\/[^"]+)"[^>]*>\s*Consultar/i.exec(bloco) || [])[1] || "");
  const modalidade = MODALIDADES[num.sigla] || num.sigla;
  return {
    idExterno: `${num.sigla.replace(/\s+/g, "-")}-${num.numero}/${num.ano}`,
    aberto: true,
    objeto,
    modalidade,
    numero: num.numero,
    ano: num.ano,
    processo: `${num.sigla} ${num.numero}/${num.ano}`,
    publicacao,
    encerramento: null,
    orgao: ORGAO,
    linkOficial: FONTE.paginaOficial,
    linkEdital: pasta || null,
    versao: `${publicacao}|${pasta}`,
  };
}

const itensDaPagina = (html) => String(html).split(/<div class="lic-item">/).slice(1).map(itemDoBloco).filter(Boolean);

async function listar({ cliente }) {
  const itens = itensDaPagina(await cliente.texto(FONTE.paginaOficial));
  if (!itens.length) throw new Error("CSC/AM: a página de licitações veio sem concorrências (a estrutura mudou?)");
  return itens;
}

const detalhe = async (item) => item;
const anexos = (item) => (item.linkEdital ? [{ nome: "Edital e anexos (pasta do CSC/AM)", url: item.linkEdital, publicadoEm: null }] : []);

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itensDaPagina, numeroDoProcesso };
