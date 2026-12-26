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
// Sem data da sessão na lista: a concorrência fica no painel pelo prazo mínimo de propostas da Lei 14.133 (art. 55)
// contado da publicação: técnica e preço / melhor técnica 35 dias úteis (~50 corridos); o resto ~15 corridos.
// Deduplicação: a concorrência sai no PNCP com o CNPJ da secretaria, não do CSC; cruza com as linhas do PNCP de
// órgãos estaduais do AM (esferaId "E") por número + ano + objeto (indicePncp/duplicadoNoPncp do tce_ce.js).
// shortcut: só a página 1 (10 concorrências, mais de um ano em 2025-2026); paginar se o ritmo passar de 10 em 120 dias.
const { textoDoHtml, decodificar, dataBr, agoraBrasilia } = require("./html_texto");
const { indicePncp, duplicadoNoPncp } = require("./tce_ce");

const SITE = "https://www.csc.am.gov.br";
const FONTE = { id: "csc_am", nome: "CSC/AM — concorrências do Governo do Amazonas", portal: "Site do CSC/AM", paginaOficial: `${SITE}/site/licitacao` };
// Sem cnpj de propósito: o CSC não é o órgão no PNCP (ver deduplicação acima).
const ORGAO = { nome: "CENTRO DE SERVIÇOS COMPARTILHADOS DO AMAZONAS - CSC/AM", uf: "AM", municipio: "Manaus" };
const JANELA_TECNICA_DIAS = 50;
const JANELA_MENOR_PRECO_DIAS = 15;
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
    janelaSemPrazoDias: /t[ée]cnica\s+e\s+pre[çc]o|melhor\s+t[ée]cnica/i.test(objeto) ? JANELA_TECNICA_DIAS : JANELA_MENOR_PRECO_DIAS,
  };
}

const itensDaPagina = (html) => String(html).split(/<div class="lic-item">/).slice(1).map(itemDoBloco).filter(Boolean);

const somarDias = (iso, dias) => new Date(Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
const dentroDaJanela = (item, hojeIso) => Boolean(item.publicacao) && somarDias(item.publicacao, item.janelaSemPrazoDias) >= hojeIso;

// Linhas do PNCP de órgãos estaduais do AM já gravadas pelo robô do PNCP (mesmo laço de tce_ce.js). Sem a chave do
// banco (SIMULAR, teste) não cruza.
async function linhasPncpEstaduaisAm() {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { restFetch } = require("../supabase_dados");
  const linhas = [];
  let limite = 1000;
  for (let ultima = ""; ;) {
    const filtro = ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : "";
    let pagina;
    try {
      pagina = await (await restFetch(`oportunidades_abertas?select=chave,municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto&uf=eq.AM&dado->>esferaId=eq.E&numero_controle_pncp=not.is.null&order=chave.asc&limit=${limite}${filtro}`)).json();
    } catch (e) {
      if (limite <= 25 || !/57014|statement timeout/.test(String(e && e.message))) throw e;
      limite = Math.ceil(limite / 2);
      console.warn(`[csc_am] timeout lendo o PNCP do AM; repetindo com ${limite} linhas.`);
      continue;
    }
    linhas.push(...pagina);
    if (pagina.length < limite) return linhas;
    ultima = pagina[pagina.length - 1].chave;
  }
}

async function listar({ cliente, hojeIso = agoraBrasilia().slice(0, 10), linhasPncp }) {
  const itens = itensDaPagina(await cliente.texto(FONTE.paginaOficial));
  if (!itens.length) throw new Error("CSC/AM: a página de licitações veio sem concorrências (a estrutura mudou?)");
  // Visível no log, sem reprovar a rodada: o CSC publica poucas concorrências por ano, 0 abertas é o normal.
  if (!itens.some((i) => dentroDaJanela(i, hojeIso))) console.log(`[csc_am] Nenhuma concorrência dentro do prazo mínimo de propostas (a mais nova é de ${String(itens[0].publicacao).slice(0, 10)}); 0 abertas é esperado.`);
  const pncp = linhasPncp === undefined ? await linhasPncpEstaduaisAm() : linhasPncp;
  if (!pncp) return itens;
  const indice = indicePncp(pncp);
  // Duplicata sai como "fechada": o coletor apaga a linha que já tinha gravado.
  return itens.map((item) => (duplicadoNoPncp(item, indice) ? { ...item, aberto: false, duplicadoPncp: true } : item));
}

const detalhe = async (item) => item;
const anexos = (item) => (item.linkEdital ? [{ nome: "Edital e anexos (pasta do CSC/AM)", url: item.linkEdital, publicadoEm: null }] : []);

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itensDaPagina, numeroDoProcesso };
