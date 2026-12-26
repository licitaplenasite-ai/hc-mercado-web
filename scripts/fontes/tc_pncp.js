// Cruzamento com o PNCP para os portais de Tribunal de Contas sem CNPJ do órgão (TCE-SE, TCE-RN): o mesmo
// critério do TCE-CE (município + ano + número, com o objeto como confirmação; ver tce_ce.js), lendo as linhas do
// PNCP da UF já gravadas em oportunidades_abertas. Duplicata volta com aberto=false (o coletor apaga a linha).
// Só compara com a mesma família de modalidade (mesma regra do pcp.js). Órgão sem município no nome (secretaria,
// companhia estadual): compara por número + ano + objeto com as linhas de esfera estadual da UF (como o csc_am.js).
const { indicePncp, duplicadoNoPncp } = require("./tce_ce");
const { limparEspacos } = require("./comum");

const semAcento = (txt) => limparEspacos(String(txt ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " "));

// Mesma família do coletor (require tardio: coletar_fontes_extras.js carrega os adaptadores que carregam este arquivo).
const familia = (modalidade) => require("../coletar_fontes_extras").familia(modalidade);

// Linhas do PNCP da UF ({ municipio, numero, ano, objeto, modalidade, esfera }). Sem a chave do banco (SIMULAR, teste) não cruza.
async function linhasPncpDaUf(uf) {
  if (process.env.SIMULAR === "1" || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const { restFetch } = require("../supabase_dados");
  const linhas = [];
  let limite = 1000;
  for (let ultima = ""; ;) {
    const filtro = ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : "";
    let pagina;
    try {
      pagina = await (await restFetch(`oportunidades_abertas?select=chave,municipio:dado->>municipio,numero:dado->>numeroCompra,ano:dado->>anoCompra,objeto:dado->>objeto,modalidade:dado->>modalidadeNome,esfera:dado->>esferaId&uf=eq.${uf}&numero_controle_pncp=not.is.null&order=chave.asc&limit=${limite}${filtro}`)).json();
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
  const indices = new Map();
  // Índice por família (null = item sem modalidade, compara com todas) e escopo (estadual: município apagado).
  const indiceDe = (fam, estadual) => {
    const k = `${fam}|${estadual}`;
    if (!indices.has(k)) {
      const escolhidas = linhas.filter((l) => (fam === null || familia(l.modalidade) === fam) && (!estadual || l.esfera === "E"));
      indices.set(k, indicePncp(estadual ? escolhidas.map((l) => ({ ...l, municipio: "" })) : escolhidas));
    }
    return indices.get(k);
  };
  return itens.map((item) => {
    const it = { ...item, orgao: { ...item.orgao, municipio: item.orgao.municipio || municipioDoNome(item.orgao.nome, municipios) } };
    const indice = indiceDe(item.modalidade ? familia(item.modalidade) : null, !it.orgao.municipio);
    return it.aberto && duplicadoNoPncp(it, indice) ? { ...it, aberto: false, duplicadoPncp: true } : it;
  });
}

module.exports = { linhasPncpDaUf, municipioDoNome, marcarDuplicadosPncp };
