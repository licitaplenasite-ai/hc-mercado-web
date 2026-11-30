const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const tce = require("./tce_ce");
const { paraLinha, criarCliente } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "tce_ce");
const ler = (nome) => fs.readFileSync(path.join(FIX, nome), "utf8");
const PAG8 = ler("abertas-pagina-8.html");
const PAG22 = ler("abertas-pagina-22.html");
const DETALHE = ler("detalhe-191384.html");

// Cliente falso: página 1 = fixture da página 8 (abertura 01/12 a 27/11), página 2 = página 22 (setembro/outubro).
function clienteFalso({ semProximaNaSegunda = false } = {}) {
  const pedidas = [];
  return {
    pedidas,
    texto: async (url) => {
      pedidas.push(url);
      const n = Number(/\/page\/(\d+)\//.exec(url)[1]);
      if (n === 1) return PAG8;
      return semProximaNaSegunda ? PAG22.replace(/Pr[oó]xima\s*&gt;/g, "") : PAG22;
    },
  };
}

test("TCE-CE: listagem vira linhas com link, município, datas e reabertura", () => {
  const linhas = tce.lerListagem(PAG8);
  assert.equal(linhas.length, 47);
  assert.deepEqual(linhas[0], {
    proc: "277029", licit: "191233", numero: "06.PE.DIV/2026", municipio: "CARIRE",
    objeto: "CONTRATAÇÃO DE EMPRESA PARA O FORNECIMENTO DE MATERIAIS DE EXPEDIENTE PARA ATENDER A NECESSIDADES DAS DIVERSAS SECRETARIAS DO MUNICÍPIO DE CARIRÉ-CE.",
    publicacao: "2026-11-18T00:00:00", abertura: "2026-12-01T00:00:00", reabertura: null, valor: "269.286,65",
  });
  assert.equal(tce.temProxima(PAG8), true);
  assert.throws(() => tce.lerListagem("<html>sem tabela</html>"), /estrutura mudou/);
});

test("TCE-CE: aberto pela abertura ou pela reabertura; chave fonte:tce_ce:<licit>", () => {
  const linhas = tce.lerListagem(PAG8);
  const reaberta = tce.itemDaLinha(linhas.find((l) => l.licit === "191078"), "2026-12-02");
  assert.equal(reaberta.aberto, true, "abertura 30/11 vencida, reabertura 04/12 vale");
  assert.equal(reaberta.encerramento, "2026-12-04T00:00:00");
  const caririe = tce.itemDaLinha(linhas[0], "2026-12-02");
  assert.equal(caririe.aberto, false);
  assert.equal(caririe.ano, 2026);
  const linha = paraLinha(tce.FONTE, tce.itemDaLinha(linhas[0], "2026-11-30"));
  assert.equal(linha.chave, "fonte:tce_ce:191233");
  assert.equal(linha.uf, "CE");
  assert.equal(linha.dado.municipio, "CARIRE");
  assert.equal(linha.dado.link, "https://municipios-licitacoes.tce.ce.gov.br/index.php/licitacao/detalhes/proc/277029/licit/191233");
  assert.equal(tce.anoDoNumero("PE-030/2026.02", null), 2026);
  assert.equal(tce.anoDoNumero("01", "2012-02-13T00:00:00"), 2012);
});

test("TCE-CE: para de paginar quando a página inteira é velha ou não há próxima", async () => {
  const porData = clienteFalso();
  await tce.listar({ cliente: porData, hojeIso: "2026-12-05", linhasPncp: null });
  assert.equal(porData.pedidas.length, 2, "página 22 toda com abertura antes de hoje-60 dias");
  const semProxima = clienteFalso({ semProximaNaSegunda: true });
  const itens = await tce.listar({ cliente: semProxima, hojeIso: "2026-11-30", linhasPncp: null });
  assert.equal(semProxima.pedidas.length, 2);
  assert.equal(itens.length, 97);
  assert.equal(itens.filter((i) => i.aberto).length, 41, "da página 8, abertura de 30/11 em diante; a página 22 está toda vencida");
});

// Linhas do PNCP no formato que linhasPncpDoCeara() lê de oportunidades_abertas (números reais do PNCP, 30/11/2026).
const PNCP = [
  { municipio: "Fortaleza", numero: "131/2026", ano: "2026", objeto: "CONTRATAÇÃO DE EMPRESA ESPECIALIZADA PARA CONSTRUÇÃO DE UM CENTRO DE EDUCAÇÃO INFANTIL (CEI)" },
  { municipio: "Quixeré", numero: "PE 0032/2026 - SEDUC", ano: "2026", objeto: "Registro de preços para futuras e eventuais aquisições de material de expediente destinado às escolas" },
];
const item = (municipio, numero, objeto) => ({ orgao: { municipio }, numero, ano: 2026, objeto });

test("TCE-CE: duplicata do PNCP por município, ano e número (com objeto) ou pelo começo do objeto", () => {
  const indice = tce.indicePncp(PNCP);
  assert.equal(tce.duplicadoNoPncp(item("FORTALEZA", "CE131/2026SEINF", "CONTRATAÇÃO DE EMPRESA ESPECIALIZADA PARA CONSTRUÇÃO DE UM CENTRO DE EDUCAÇÃO INFANTIL (CEI) E REFORMA"), indice), true);
  assert.equal(tce.duplicadoNoPncp(item("QUIXERE", "PE 0032/2026", "REGISTRO DE PREÇOS PARA FUTURAS E EVENTUAIS AQUISIÇÕES DE MATERIAL DE EXPEDIENTE DESTINADO ÀS ESCOLAS DE ENSINO"), indice), true);
  // Mesmo número, objeto de outra compra: processo diferente.
  assert.equal(tce.duplicadoNoPncp(item("QUIXERE", "CE 0032/2026", "PAVIMENTAÇÃO EM PEDRA TOSCA DE VIAS URBANAS"), indice), false);
  // Mesmo objeto, outro município.
  assert.equal(tce.duplicadoNoPncp(item("CAUCAIA", "131/2026", "CONTRATAÇÃO DE EMPRESA ESPECIALIZADA PARA CONSTRUÇÃO DE UM CENTRO DE EDUCAÇÃO INFANTIL (CEI)"), indice), false);
  assert.equal(tce.chaveNumero("08.017/2026-CE", 2026), tce.chaveNumero("08.017", 2026));
  assert.equal(tce.chaveNumero("P.E 008 2026", 2026), tce.chaveNumero("PE0082026SESA", 2026));
  assert.equal(tce.chaveNumero("CE2026.11.03.01", 2026), tce.chaveNumero("2026.11.03.01", 2026));
});

test("TCE-CE: listar devolve a duplicata do PNCP como fechada (o coletor apaga a linha)", async () => {
  const quixere = { municipio: "QUIXERE", numero: "0010/2026", ano: "2026", objeto: "x" };
  const sem = await tce.listar({ cliente: clienteFalso({ semProximaNaSegunda: true }), hojeIso: "2026-11-30", linhasPncp: [] });
  const alvo = sem.find((i) => i.idExterno === "191078");
  assert.equal(alvo.aberto, true);
  const com = await tce.listar({ cliente: clienteFalso({ semProximaNaSegunda: true }), hojeIso: "2026-11-30", linhasPncp: [{ ...quixere, objeto: alvo.objeto }] });
  const dup = com.find((i) => i.idExterno === "191078");
  assert.equal(dup.aberto, false);
  assert.equal(dup.duplicadoPncp, true);
  assert.equal(com.filter((i) => i.aberto).length, sem.filter((i) => i.aberto).length - 1);
});

test("TCE-CE: detalhe dá modalidade, hora, órgão, local e o aviso de PNCP; nomes de servidores não entram", async () => {
  const d = tce.lerDetalhe(DETALHE);
  assert.equal(d.modalidade, "Concorrência");
  assert.equal(d.situacao, "Aberta");
  assert.equal(d.hora, "09:00");
  assert.deepEqual(d.orgaos, ["SECRETARIA MUNICIPAL DA INFRAESTRUTURA"]);
  assert.equal(d.pncpDeclarado, true);
  assert.equal(d.processo, "P354054/2026");
  const base = { idExterno: "191384", aberto: true, objeto: "OBRA", numero: "CE126/2026SEINF", processo: "CE126/2026SEINF", encerramento: "2027-01-15T00:00:00", orgao: { nome: "Município de FORTALEZA", municipio: "FORTALEZA", uf: "CE", cnpj: null }, linkOficial: "https://municipios-licitacoes.tce.ce.gov.br/index.php/licitacao/detalhes/proc/277323/licit/191384" };
  const completo = await tce.detalhe(base, { cliente: { texto: async () => DETALHE } });
  assert.equal(completo.encerramento, "2027-01-15T09:00:00");
  assert.equal(completo.modalidade, "Concorrência");
  assert.equal(completo.orgao.nome, "Prefeitura Municipal de FORTALEZA — SECRETARIA MUNICIPAL DA INFRAESTRUTURA");
  assert.match(completo.objeto, /Local da disputa: O certame será realizado por meio do sistema COMPRASGOV/);
  assert.equal(completo.aberto, true, "aviso de PNCP é só informativo");
  assert.doesNotMatch(JSON.stringify(paraLinha(tce.FONTE, completo)), /omitido|Ordenador|Pregoeiro/);
  // Reabertura em outro dia: a hora da abertura original não vale.
  assert.equal(tce.itemComDetalhe({ ...base, encerramento: "2027-01-20T00:00:00" }, d).encerramento, "2027-01-20T00:00:00");
  assert.equal(tce.itemComDetalhe(base, { ...d, situacao: "Suspensa" }).aberto, false);
  assert.throws(() => tce.lerDetalhe("<html>página de erro</html>"), /estrutura mudou/);
});

test("TCE-CE ao vivo (TESTE_AO_VIVO=1): lista abertas de hoje", { skip: process.env.TESTE_AO_VIVO !== "1" }, async () => {
  const itens = await tce.listar({ cliente: criarCliente(), linhasPncp: null });
  assert.ok(itens.filter((i) => i.aberto).length > 50);
});

test("cota da sessão anônima: página 'Entrar como jurisdicionado' para os detalhes da rodada", async () => {
  const login = '<title>Portal de Licitações | TCE Ceará</title><h5>Entrar como jurisdicionado</h5><p>Ao entrar como jurisdicionado...</p>';
  assert.equal(tce.ehPaginaDeLogin(login), true);
  assert.equal(tce.ehPaginaDeLogin(DETALHE), false, "detalhe real também tem o botão de login, mas tem Modalidade");
  const item = { idExterno: "1", linkOficial: "https://x", aberto: true, objeto: "x", orgao: { municipio: "" } };
  await assert.rejects(tce.detalhe(item, { cliente: { texto: async () => login } }), (e) => e.pararDetalhes === true);
  assert.ok(tce.MAX_DETALHES <= 7, "listagem (~25 páginas) + detalhes cabem na cota de ~32 páginas");
});
