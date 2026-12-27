// Portal e link da disputa nos avisos de diário (scripts/fontes/disputa.js e portal-origem.js#destinoDisputa).
// Fixtures reais: avisos do Diário AAM e do Diário AMA lidos em 03/12/2026 (diarios_portais/avisos.json), o
// DOE-AM do e-Compras (diarios_am/doe-materia-299557.html) e respostas da busca pública do PNCP do mesmo dia,
// enxugadas aos campos usados (diarios_portais/pncp.json).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ext = require("./diario_extracao");
const { camposDisputa, aplicarDisputa, casaComPncp, vincularLinhas, cnpjNoTexto, vinculoAindaValido } = require("./disputa");
const PortalOrigem = require("../../portal-origem");

const PASTA = path.join(__dirname, "..", "fixtures", "fontes");
const AVISOS = JSON.parse(fs.readFileSync(path.join(PASTA, "diarios_portais", "avisos.json"), "utf8"));
const PNCP = JSON.parse(fs.readFileSync(path.join(PASTA, "diarios_portais", "pncp.json"), "utf8"));
const aviso = (id) => AVISOS.find((a) => a.id === id);

// Aviso real -> dado como o robô dos diários monta (mesmos campos de coletar_diarios_am.js#montarLinha).
function dadoDoAviso(a) {
  const r = ext.extrairPorRegras(a);
  return aplicarDisputa({
    uf: a.orgao.uf, municipio: a.orgao.municipio || "", orgao: a.orgao.nome, modalidadeNome: r.modalidade,
    numeroCompra: r.numero, anoCompra: r.ano, link: a.linkOficial, linkSistemaOrigem: a.linkOficial,
    numeroControlePNCP: `fonte:diario-aam:${a.id}`, fonteId: "diario-aam", fonte: "Diário AAM", urlDisputa: r.urlDisputa,
  }, a.texto);
}

test("portal citado no texto do diário: 12 avisos reais e o e-Compras do DOE-AM", () => {
  const esperado = {
    "91ED60A1": "Licitanet", BE81A478: "Licitanet", AF7BE175: "Licitanet", "5166908C": "Licitanet", CF9F83E9: "Licitanet",
    "02F12FAB": "Portal de Compras Públicas", CA33B2D1: "Portal de Compras Públicas", "9F9E4464": "Portal de Compras Públicas",
    "100E48AC": "BLL", "1DF99EF0": "BNC", "922CD8F3": "BNC", "533751FA": "Compras.gov.br",
  };
  for (const [id, portal] of Object.entries(esperado)) assert.equal(camposDisputa(aviso(id).texto).portal, portal, id);
  const doe = ext.textoDoHtml(fs.readFileSync(path.join(PASTA, "diarios_am", "doe-materia-299557.html"), "utf8"));
  assert.equal(camposDisputa(doe).portal, "e-Compras AM");
  // "BNCC" (base curricular) não é a BNC; texto sem portal fica sem portal.
  assert.equal(PortalOrigem.portalNoTexto("material alinhado à BNCC, conforme termo de referência"), null);
  assert.equal(PortalOrigem.portalNoTexto("A sessão será na sede da Prefeitura."), null);
});

test("link citado no aviso: URL do portal vira link_disputa; e-mail e site da prefeitura não", () => {
  assert.equal(camposDisputa(aviso("100E48AC").texto).link_disputa, "https://bllcompras.com/");
  assert.equal(camposDisputa(aviso("922CD8F3").texto).link_disputa, "http://bnc.org.br/sistema/");
  assert.equal(camposDisputa(aviso("CF9F83E9").texto).link_disputa, "https://licitanet.com.br/");
  // Careiro: "plataforma Licitanet" sem endereço.
  assert.equal(camposDisputa(aviso("5166908C").texto).link_disputa, null);
  const c = camposDisputa("Edital em www.prefeitura.am.gov.br e cpl@prefeitura.am.gov.br; disputa em https://licitanet.com.br/sessao/208030.");
  assert.equal(c.link_disputa, "https://licitanet.com.br/sessao/208030");
  // UASG do Compras.gov (Rio Largo/AL, dispensa 58/2026).
  assert.equal(camposDisputa(aviso("533751FA").texto).uasg, "982853");
});

test("CNPJ do órgão: dígitos válidos, perto de palavra de órgão e longe de contratada/empresa", () => {
  assert.equal(cnpjNoTexto("MUNICÍPIO DE SILVES, CNPJ 04.477.634/0001-90, torna público"), "04477634000190");
  assert.equal(cnpjNoTexto("A Prefeitura Municipal, inscrita no CNPJ nº 04.477.634/0001-90"), "04477634000190");
  assert.equal(cnpjNoTexto("MUNICÍPIO DE SILVES, CNPJ 04.477.634/0001-91"), null);
  assert.equal(cnpjNoTexto("CPF ***.***.***-** e telefone (92) 3333-4444"), null);
  // Contratada citada antes do órgão: o CNPJ dela não vira o do órgão.
  assert.equal(cnpjNoTexto("EXTRATO. Contratada: empresa ALFA LTDA, CNPJ 04.477.634/0001-90. Município de Silves."), null);
  assert.equal(cnpjNoTexto("Vencedora: BETA COMÉRCIO, CNPJ 04.477.634/0001-90"), null);
  assert.equal(cnpjNoTexto("CNPJ 04.477.634/0001-90 sem dizer de quem é"), null);
});

test("ordem do link: processo citado > PNCP > pesquisa do portal > página do portal com nota > publicação", () => {
  const base = { fonte: "Diário AAM", fonteId: "diario-aam", numeroControlePNCP: "fonte:diario-aam:X", orgao: "Município de Itamarati", municipio: "Itamarati", numeroCompra: "010", anoCompra: 2026, link: "https://www.diariomunicipal.com.br/aam/materia/X" };
  const vinculo = { numeroControlePncpVinculado: "04477634000190-1-000060/2026", vinculoRegra: 2 };
  const processo = PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet", link_disputa: "https://licitanet.com.br/sessao/208030", ...vinculo });
  assert.deepEqual([processo.como, processo.url], ["link", "https://licitanet.com.br/sessao/208030"]);
  const pncp = PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet", link_disputa: "https://www.licitanet.com.br", ...vinculo });
  assert.deepEqual([pncp.como, pncp.url], ["pncp", "https://pncp.gov.br/app/editais/04477634000190/2026/60"]);
  // Vínculo de regra antiga (sem as conferências de hoje) não vale como destino.
  assert.equal(PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet", ...vinculo, vinculoRegra: undefined }).como, "home");
  const busca = PortalOrigem.destinoDisputa({ ...base, portal: "Portal de Compras Públicas", link_disputa: "https://www.portaldecompraspublicas.com.br" });
  assert.deepEqual([busca.como, busca.url], ["busca", "https://www.portaldecompraspublicas.com.br/processos?processo=10%2F2026&orgao=Itamarati"]);
  const gov = PortalOrigem.destinoDisputa({ ...base, portal: "Compras.gov.br", modalidadeNome: "Dispensa", numeroCompra: "058", codigoUnidade: "982853" });
  assert.equal(gov.url, "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/landing?destino=acompanhamento-compra&compra=98285306000582026");
  const home = PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet" });
  assert.deepEqual([home.como, home.url, home.nota], ["home", "https://www.licitanet.com.br/", "Procure no Licitanet pelo número 010/2026 – Município de Itamarati."]);
  const citado = PortalOrigem.destinoDisputa({ ...base, portal: "BNC", link_disputa: "https://www.bnc.org.br" });
  assert.deepEqual([citado.como, citado.url], ["home", "https://www.bnc.org.br/"]);
  const semPortal = PortalOrigem.destinoDisputa(base);
  assert.equal(semPortal.como, "origem");
  assert.equal(semPortal.url, base.link);
  assert.match(semPortal.nota, /publicação do diário/);
});

test("painel: 'Acessar local da disputa' nunca fica vazio nos avisos reais", () => {
  for (const a of AVISOS) {
    const dado = dadoDoAviso(a);
    const html = PortalOrigem.htmlPortal(dado);
    assert.match(html, /<a class="portal-link" href="https?:\/\/[^"]+"/, a.id);
    // O link não volta para a página do diário quando o aviso diz o portal.
    assert.doesNotMatch(html, /diariomunicipal\.com\.br/, a.id);
    assert.equal(dado.usuarioNome, dado.portal);
    assert.ok(dado.textoDiario && dado.numero, a.id);
  }
  // Registro de outro portal fora do PNCP (FAEPI, BLL...): continua indo para a página de origem.
  assert.match(PortalOrigem.htmlPortal({ fonte: "Portal do órgão", usuarioNome: "FAEPI", linkSistemaOrigem: "https://faepi.org/edital/1" }), /href="https:\/\/faepi\.org\/edital\/1"/);
});

// Repros do QA (03/12): "Prefeitura de Manaus, Pregão 40/2026" casava com fundo, secretaria estadual e universidade
// federal de mesmo número, com modalidade faltando, com "40-A" e com "4.0".
const PREFEITURA_MANAUS = { uf: "AM", ano: 2026, numero: "040", municipio: "Manaus", orgao: "Prefeitura Municipal de Manaus", esfera: "M", modalidade: "Pregão - Eletrônico" };
const ITEM_MANAUS = { uf: "AM", ano: "2026", numero: "040", orgao_cnpj: "04365326000173", orgao_nome: "MUNICIPIO DE MANAUS", municipio_nome: "Manaus", esfera_id: "M", modalidade_licitacao_nome: "Pregão - Eletrônico" };

test("PNCP: casa só com esfera, órgão, modalidade, número e ano conferidos", () => {
  assert.equal(casaComPncp(PREFEITURA_MANAUS, ITEM_MANAUS), true);
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, numero: "40" }, ITEM_MANAUS), true);
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, orgao: "Município de Manaus" }, ITEM_MANAUS), true);
  const nao = {
    fundo: { orgao_nome: "FUNDO MUNICIPAL DE SAUDE DE MANAUS", orgao_cnpj: "11111111000111" },
    secretariaEstadual: { orgao_nome: "SECRETARIA DE ESTADO DE SAUDE", esfera_id: "E" },
    universidadeFederal: { orgao_nome: "UNIVERSIDADE FEDERAL DO AMAZONAS", esfera_id: "F" },
    camara: { orgao_nome: "CAMARA MUNICIPAL DE MANAUS" },
    semModalidadeNoPncp: { modalidade_licitacao_nome: null },
    outraModalidade: { modalidade_licitacao_nome: "Dispensa" },
    sufixo: { numero: "40-A" },
    ponto: { numero: "4.0" },
    prefixo: { numero: "RDL 040" },
    outroAno: { ano: "2025" },
    outroMunicipio: { municipio_nome: "Itacoatiara", orgao_nome: "MUNICIPIO DE ITACOATIARA" },
    cancelada: { cancelado: true },
  };
  for (const [caso, mudanca] of Object.entries(nao)) assert.equal(casaComPncp(PREFEITURA_MANAUS, { ...ITEM_MANAUS, ...mudanca }), false, caso);
  // Aviso sem modalidade ou sem esfera conhecida: na dúvida, não liga.
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, modalidade: null }, ITEM_MANAUS), false);
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, esfera: null }, ITEM_MANAUS), false);
  // Fundo só casa quando o aviso é do próprio fundo; CNPJ do texto tem de ser o mesmo.
  const fundo = { ...ITEM_MANAUS, orgao_nome: "FUNDO MUNICIPAL DE SAUDE DE MANAUS" };
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, orgao: "Fundo Municipal de Saúde de Manaus" }, fundo), true);
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, cnpj: "04365326000173" }, ITEM_MANAUS), true);
  assert.equal(casaComPncp({ ...PREFEITURA_MANAUS, cnpj: "11111111000191" }, ITEM_MANAUS), false);
  // Federal: pela UASG.
  const federal = { uf: "AM", ano: 2026, numero: "90040", modalidade: "Pregão - Eletrônico", esfera: "F", uasg: "154043" };
  const itemFederal = { ...ITEM_MANAUS, numero: "90040", esfera_id: "F", orgao_nome: "UNIVERSIDADE FEDERAL DO AMAZONAS", unidade_codigo: "154043" };
  assert.equal(casaComPncp(federal, itemFederal), true);
  assert.equal(casaComPncp(federal, { ...itemFederal, unidade_codigo: "154044" }), false);
  assert.equal(casaComPncp({ ...federal, uasg: null }, itemFederal), false);
});

test("busca do PNCP: mais de uma compra candidata não liga", async () => {
  const dado = { uf: "AM", municipio: "Manaus", orgao: "Prefeitura Municipal de Manaus", esferaId: "M", modalidadeNome: "Pregão - Eletrônico", numeroCompra: "040", anoCompra: 2026 };
  const r = await vincularLinhas([{ chave: "x", dado }], { cliente: { json: async () => ({ items: [{ ...ITEM_MANAUS, numero_controle_pncp: "a" }, { ...ITEM_MANAUS, numero_controle_pncp: "b" }] }) } });
  assert.equal(r.ligadas, 0);
});

test("busca do PNCP com teto por aviso: PNCP pendurado não segura a rodada", async () => {
  const cliente = { json: () => new Promise(() => {}) };
  const inicio = Date.now();
  const r = await vincularLinhas([{ chave: "x", dado: dadoDoAviso(aviso("91ED60A1")) }], { cliente, limitePorAvisoMs: 50 });
  assert.ok(Date.now() - inicio < 2000);
  assert.equal(r.linhas[0].dado.numeroControlePncpVinculado, undefined);
});

test("PNCP: avisos reais ligados pela busca pública (respostas gravadas)", async () => {
  const cliente = { json: async (url) => { if (!PNCP[url]) throw new Error(`sem resposta gravada: ${url}`); return PNCP[url]; } };
  const linhas = AVISOS.map((a) => ({ chave: a.id, dado: dadoDoAviso(a) }));
  const r = await vincularLinhas(linhas, { cliente });
  const ligadas = Object.fromEntries(r.linhas.filter((l) => l.dado.numeroControlePncpVinculado).map((l) => [l.chave, l.dado]));
  // 7 de 12 estavam no PNCP em 03/12/2026; os outros 5 seguem com a pesquisa/página do portal.
  assert.deepEqual(Object.fromEntries(Object.entries(ligadas).map(([id, d]) => [id, d.numeroControlePncpVinculado])), {
    "91ED60A1": "04477634000190-1-000060/2026", BE81A478: "04011805000191-1-000063/2026", CA33B2D1: "04197166000109-1-000111/2026",
    "100E48AC": "04647079000106-1-000044/2026", "1DF99EF0": "12242350000143-1-000097/2026", "533751FA": "12200168000120-1-000244/2026",
    CF9F83E9: "04263331000175-1-000074/2026",
  });
  assert.equal(r.ligadas, 7);
  // Silves, pregão 40/2026: o link da sessão no Licitanet que o órgão cadastrou no PNCP vence a página inicial citada.
  assert.equal(ligadas["91ED60A1"].linkSistemaOrigem, "https://licitanet.com.br/sessao/208030");
  // Sem link do processo no PNCP: o botão vai para a página do PNCP (itens e arquivos).
  assert.equal(ligadas["100E48AC"].linkSistemaOrigem, "https://pncp.gov.br/app/editais/04647079000106/2026/44");
  const itamarati = r.linhas.find((l) => l.chave === "02F12FAB").dado;
  assert.equal(itamarati.linkSistemaOrigem, "https://www.portaldecompraspublicas.com.br/processos?processo=10%2F2026&orgao=Itamarati");
});

test("PNCP fora do ar: o aviso segue sem vínculo e com o link do portal", async () => {
  const cliente = { json: async () => { throw new Error("ECONNRESET"); } };
  const linha = { chave: "x", dado: dadoDoAviso(aviso("91ED60A1")) };
  const r = await vincularLinhas([linha], { cliente });
  assert.equal(r.linhas[0].dado.numeroControlePncpVinculado, undefined);
  assert.equal(r.linhas[0].dado.linkSistemaOrigem, "https://www.licitanet.com.br/");
});

// Aviso de Silves ligado à compra 60/2026 do PNCP (dado gravado) e a linha dessa compra na tabela.
const CONTROLE = "04477634000190-1-000060/2026";
const AVISO_LIGADO = { uf: "AM", municipio: "Silves", orgao: "Município de Silves", esferaId: "M", modalidadeNome: "Pregão - Eletrônico", numeroCompra: "040", anoCompra: 2026, objeto: "aquisição de combustível", numeroControlePncpVinculado: CONTROLE, vinculoRegra: 2, cnpjOrgao: "04477634000190", cnpjOrgaoPncp: "04477634000190" };
const LINHA_PNCP = { chave: "p", controle: CONTROLE, uf: "AM", municipio: "Silves", orgao: "MUNICIPIO DE SILVES", esfera: "M", modalidade: "Pregão - Eletrônico", numero: "040", ano: "2026", objeto: "outro texto" };

test("aviso ligado sai quando a compra entra na tabela do PNCP, só com vínculo da regra atual e reconferido", () => {
  const { reconciliar } = require("../coletar_diarios_am");
  const roda = (dado, linha = LINHA_PNCP) => reconciliar({ novas: [], resultados: [], gravadas: [{ chave: "fonte:diario-aam:X", dado }], pncp: linha ? [linha] : [] }).apagar;
  assert.deepEqual(roda(AVISO_LIGADO), ["fonte:diario-aam:X"]);
  assert.deepEqual(roda(AVISO_LIGADO, null), []);
  // A linha do PNCP com esse controle é de outro órgão (Câmara): o vínculo não confere e o aviso fica.
  assert.deepEqual(roda(AVISO_LIGADO, { ...LINHA_PNCP, orgao: "CAMARA MUNICIPAL DE SILVES" }), []);
  // Conferência do vínculo: regra antiga, outro controle, fundo no lugar da prefeitura e outra modalidade não valem.
  const linhaPncp = { orgao: "MUNICIPIO DE SILVES", municipio: "Silves", uf: "AM", esferaId: "M", modalidadeNome: "Pregão - Eletrônico", numeroCompra: "040", anoCompra: 2026 };
  assert.equal(vinculoAindaValido(AVISO_LIGADO, CONTROLE, linhaPncp), true);
  assert.equal(vinculoAindaValido({ ...AVISO_LIGADO, vinculoRegra: undefined }, CONTROLE, linhaPncp), false);
  assert.equal(vinculoAindaValido(AVISO_LIGADO, "outro", linhaPncp), false);
  assert.equal(vinculoAindaValido(AVISO_LIGADO, CONTROLE, { ...linhaPncp, orgao: "FUNDO MUNICIPAL DE SAUDE DE SILVES" }), false);
  assert.equal(vinculoAindaValido(AVISO_LIGADO, CONTROLE, { ...linhaPncp, modalidadeNome: "Dispensa" }), false);
});

test("DOU/Querido Diário: vínculo, link do processo e valor sobrevivem à releitura; vínculo inválido não apaga", () => {
  const { decidir, linhaDoItem, anteriorDoBanco } = require("../coletar_diarios_oficiais");
  const anterior = anteriorDoBanco({ uf: "AM", mun: "Silves", orgao: "Prefeitura Municipal de Silves", mod: "Pregão - Eletrônico", num: "40", ano: "2026", vinculado: CONTROLE, regra: 2, cnpjPncp: "04477634000190", link: "https://licitanet.com.br/sessao/208030", valor: 1500.5 });
  const fonte = { id: "qd", rotulo: "Diário municipal via Querido Diário", portal: "Diário oficial do município", paginaOficial: "https://queridodiario.ok.org.br" };
  const item = { idExterno: "a", objeto: "aquisição de combustível", orgao: { nome: "Prefeitura Municipal de Silves", uf: "AM", municipio: "Silves" }, modalidade: "Pregão - Eletrônico", numero: "40", ano: "2026", linkOficial: "https://qd/x", trecho: "Pregão Eletrônico 40/2026, sessão em www.licitanet.com.br" };
  const { dado } = linhaDoItem(fonte, item, [], anterior);
  assert.equal(dado.numeroControlePncpVinculado, CONTROLE);
  assert.equal(dado.link_disputa, "https://licitanet.com.br/sessao/208030");
  assert.equal(dado.valorTotalEstimado, 1500.5);
  assert.equal(dado.linkSistemaOrigem, "https://licitanet.com.br/sessao/208030");
  const pncpCom = (dadoPncp) => new Map([[`controle:${CONTROLE}`, { controle: CONTROLE, publicacao: "2026-12-01", dado: dadoPncp }]]);
  const linhaPncp = { orgao: "MUNICIPIO DE SILVES", municipio: "Silves", uf: "AM", esferaId: "M", modalidadeNome: "Pregão - Eletrônico", numeroCompra: "040", anoCompra: "2026" };
  const anteriores = new Map([["fonte:qd:a", { chaves: [], fonteId: "qd", ...anterior }]]);
  assert.deepEqual(decidir([], pncpCom(linhaPncp), anteriores).apagar, ["fonte:qd:a"]);
  assert.deepEqual(decidir([], pncpCom({ ...linhaPncp, orgao: "CAMARA MUNICIPAL DE SILVES" }), anteriores).apagar, []);
  const antigo = new Map([["fonte:qd:a", { chaves: [], fonteId: "qd", ...anteriorDoBanco({ uf: "AM", mun: "Silves", orgao: "Prefeitura Municipal de Silves", mod: "Pregão - Eletrônico", num: "40", ano: "2026", vinculado: CONTROLE }) }]]);
  assert.deepEqual(decidir([], pncpCom(linhaPncp), antigo).apagar, []);
});

// Revisão 27/12: número que já traz o ano não ganha o ano de novo ("010/2026/2026", "5/2025/2026").
test("aplicarDisputa: número com ano já dentro fica como veio", () => {
  const base = { modalidadeNome: "Pregão Eletrônico", anoCompra: 2026 };
  assert.equal(aplicarDisputa({ ...base, numeroCompra: "010/2026" }, "").numero, "010/2026");
  assert.equal(aplicarDisputa({ ...base, numeroCompra: "5/2025" }, "").numero, "5/2025");
  assert.equal(aplicarDisputa({ ...base, numeroCompra: "33" }, "").numero, "33/2026");
});
