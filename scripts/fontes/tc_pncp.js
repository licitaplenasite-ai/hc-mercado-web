// Cruzamento com o PNCP para os portais de Tribunal de Contas sem CNPJ do órgão (TCE-SE, TCE-RN): o mesmo
// critério do TCE-CE (município + ano + número, com o objeto como confirmação; ver tce_ce.js), lendo as linhas do
// PNCP da UF já gravadas em oportunidades_abertas. Duplicata volta com aberto=false (o coletor apaga a linha).
const { indicePncp, duplicadoNoPncp } = require("./tce_ce");
const { limparEspacos } = require("./comum");

const semAcento = (txt) => limparEspacos(String(txt ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " "));

// Linhas do PNCP da UF ({ municipio, numero, ano, objeto }). Sem a chave do banco (SIMULAR, teste) não cruza.
async function linhasPncpDaUf(uf) {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { restFetch } = require("../supabase_dados");
  const linhas = [];
  let limite = 1000;
  for (let ultima = ""; ;) {
    const filtro = ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : "";
    let pagina;
    try {
      pagina = await (await restFetch(`oportunidades_abertas?select=chave,municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto&uf=eq.${uf}&numero_controle_pncp=not.is.null&order=chave.asc&limit=${limite}${filtro}`)).json();
    } catch (e) {
      // Mesmo cuidado do TCE-CE (14/12): statement timeout repete pela metade.
      if (limite <= 25 || !/57014|statement timeout/.test(String(e && e.message))) throw e;
      limite = Math.ceil(limite / 2);
      continue;
    }
    linhas.push(...pagina);
    if (pagina.length < limite) return linhas;
    ultima = pagina[pagina.length - 1].chave;
  }
}

// "PREFEITURA MUNICIPAL DE SAO CRISTOVAO", "FUNDO DE SAÚDE DE MOSSORÓ" -> o município (da lista do PNCP) com que o
// nome termina; o mais longo ganha ("NOSSA SENHORA DA GLORIA" antes de "GLORIA"). Sem par: "".
function municipioDoNome(nome, municipios) {
  const n = ` ${semAcento(nome)}`;
  let achado = "";
  for (const m of municipios) if (n.endsWith(` ${semAcento(m)}`) && m.length > achado.length) achado = m;
  return achado;
}

function marcarDuplicadosPncp(itens, linhas) {
  if (!linhas) return itens;
  const municipios = [...new Set(linhas.map((l) => l.municipio).filter(Boolean))];
  const indice = indicePncp(linhas);
  return itens.map((item) => {
    const it = { ...item, orgao: { ...item.orgao, municipio: item.orgao.municipio || municipioDoNome(item.orgao.nome, municipios) } };
    return it.aberto && duplicadoNoPncp(it, indice) ? { ...it, aberto: false, duplicadoPncp: true } : it;
  });
}

module.exports = { linhasPncpDaUf, municipioDoNome, marcarDuplicadosPncp };
