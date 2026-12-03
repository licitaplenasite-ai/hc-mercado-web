// Forma da disputa e link do site (regra do dono, 03/12/2026): eletrônica sempre com o site onde acontece; só a
// presencial (ou edital/proposta por e-mail ou no balcão) fica sem portal, com "Presencial" e endereço/e-mail.
// Fixture: 23 avisos reais lidos em 03/12/2026 nos diários das associações (PR, RS, PE, GO, RN, AL, MG, CE) em
// scripts/fixtures/fontes/disputa/avisos_forma.json. Nenhum teste usa rede.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const d = require("./disputa");
const PortalOrigem = require("../../portal-origem");

const avisos = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "fixtures", "fontes", "disputa", "avisos_forma.json"), "utf8"));
const aviso = (id) => avisos.find((a) => a.id === id).texto;

test("eletrônico com URL do portal: forma e link em cada portal conhecido", () => {
  const casos = {
    "09BA2595": ["ComprasBR", /comprasbr\.com\.br/],
    "3D14AE42": ["Portal de Compras Públicas", /portaldecompraspublicas/],
    A61B7B42: ["BLL", /bll\.org\.br/],
    "6A0BE58A": ["BNC", /bnc\.org\.br/],
    "32BA4AF3": ["BBMNET", /bbmnet/],
    F1EF027F: ["Licitar Digital", /licitardigital/],
    "91B13BE6": ["BLL", /bllcompras\.com/],
    "5E9989A0": ["BNC", /bnccompras\.com/],
    EA6B07E1: ["Pregão Banrisul", /pregaobanrisul/],
    "8E2C5001": ["AMM Licita", /ammlicita\.org\.br/],
  };
  for (const [id, [portal, link]] of Object.entries(casos)) {
    const c = d.camposDisputa(aviso(id));
    assert.equal(c.forma, "eletronico", id);
    assert.equal(c.portal, portal, id);
    assert.match(c.link_disputa, link, id);
  }
});

test("eletrônico em portal próprio do município (sem nome de portal conhecido): o site de compras citado", () => {
  const c = d.camposDisputa(aviso("E31F0F5F"));
  assert.deepEqual([c.forma, c.portal, c.link_disputa], ["eletronico", null, "https://www.licitacaoiguatu.com.br/"]);
});

test("presencial com endereço e e-mail; 'onde se lê Eletrônica, leia-se Presencial' fica presencial", () => {
  const mar = d.camposDisputa(aviso("06F1C41E"));
  assert.equal(mar.forma, "presencial");
  assert.match(mar.local, /^Sala de Licitações da Prefeitura Municipal de Mar de Espanha, situada na Rua Estevão Pinto, nº 119/);
  assert.equal(mar.email, "licitacao@mardeespanha.mg.gov.br");
  assert.equal(mar.link_disputa, null);
  const cabo = d.camposDisputa(aviso("65234463"));
  assert.equal(cabo.forma, "presencial");
  assert.match(cabo.local, /Rua Prefeito Carlos de Souza Filho, nº 175/);
  assert.equal(d.camposDisputa(aviso("E5E30E9E")).forma, "presencial");
  assert.equal(d.camposDisputa(aviso("7CD79F54")).forma, "presencial", "leilão presencial");
  assert.equal(d.camposDisputa(aviso("3E29580D")).forma, "presencial", "concorrência, na forma presencial");
});

test("proposta ou cotação por e-mail e entrega na sede: presencial com o e-mail", () => {
  for (const [id, email] of [["899DABAC", "pmpacpl2@gmail.com"], ["1DEC4A77", "compras.pms.ipanema@gmail.com"], ["336F8CCC", "cotacoespmca@outlook.com"], ["13832F9E", "licitacao@tijucasdosul.pr.leg.br"]]) {
    const c = d.camposDisputa(aviso(id));
    assert.deepEqual([c.forma, c.email], ["presencial", email], id);
  }
});

test("casos ambíguos: dispensa sem forma nem contato fica indefinida; suspensão de pregão eletrônico fica eletrônica sem portal", () => {
  assert.equal(d.camposDisputa(aviso("036ADC2B")).forma, "indefinido");
  const susp = d.camposDisputa(aviso("0641022B"));
  assert.deepEqual([susp.forma, susp.portal, susp.link_disputa], ["eletronico", null, null]);
});

test("URL sem esquema, quebrada em linha e com espaço em volta do ponto", () => {
  const semEsquema = d.camposDisputa("PREGÃO ELETRÔNICO Nº 12/2026. A sessão será realizada no endereço eletrônico: portaldecompraspublicas.com.br/processos/123");
  assert.equal(semEsquema.link_disputa, "https://portaldecompraspublicas.com.br/processos/123");
  const quebrada = d.camposDisputa("Pregão Eletrônico nº 7/2026. Propostas até 10/12/2026 no site www.licita-\nnet.com.br/sessao/208030 .");
  assert.deepEqual([quebrada.portal, quebrada.link_disputa], ["Licitanet", "https://www.licitanet.com.br/sessao/208030"]);
  const espacos = d.camposDisputa("Dispensa Eletrônica nº 3/2026, disputa em https:// www. bnc .org .br");
  assert.deepEqual([espacos.portal, espacos.link_disputa], ["BNC", "https://www.bnc.org.br/"]);
  assert.equal(d.camposDisputa("Pregão eletrônico 4/2026, propostas pelo e-mail licitacao@pref .com .br").link_disputa, null, "e-mail não vira URL");
});

test("portal só pelo nome (escrito solto) e UASG", () => {
  assert.equal(d.camposDisputa("Pregão eletrônico nº 5/2026, através da Bolsa Nacional de Compras.").portal, "BNC");
  assert.equal(d.camposDisputa("Pregão Eletrônico 9/2026 no sistema Licita Net").portal, "Licitanet");
  assert.equal(d.camposDisputa("Concorrência eletrônica via BBM NET Licitações").portal, "BBMNET");
  const uasg = d.camposDisputa("Pregão Eletrônico nº 90012/2026, Código da UASG: 926123, no Compras.gov.br");
  assert.deepEqual([uasg.portal, uasg.uasg, uasg.forma], ["Compras.gov.br", "926123", "eletronico"]);
  const dado = d.aplicarDisputa({ fonte: "x", modalidadeNome: "Pregão Eletrônico", numeroCompra: "5", anoCompra: 2026, link: "https://diario/x" }, "Pregão eletrônico nº 5/2026, através da Bolsa Nacional de Compras.");
  assert.equal(dado.linkSistemaOrigem, "https://bnccompras.com/Process/ProcessSearchPublic?param1=1", "nome só: página do portal, nunca o diário");
  assert.equal(dado.semPortal, false);
});

test("eletrônico sem portal no aviso: semPortal, texto inteiro e lista de revisão; painel mostra 'Ver aviso completo'", async () => {
  const texto = aviso("0641022B");
  const dado = d.aplicarDisputa({ fonte: "Diário", fonteId: "diario-mun-amupe", modalidadeNome: "Pregão Eletrônico", numeroCompra: "2", anoCompra: 2026, uf: "PE", link: "https://www.diariomunicipal.com.br/amupe/materia/0641022B" }, texto);
  assert.deepEqual([dado.forma, dado.semPortal, dado.formaRotulo], ["eletronico", true, d.ROTULO_SEM_PORTAL]);
  assert.equal(dado.textoDiario.length, texto.length, "texto inteiro do diário");
  const html = PortalOrigem.htmlPortal(dado);
  assert.match(html, /<summary class="portal-link">Ver aviso completo<\/summary>/);
  assert.doesNotMatch(html, /Acessar local da disputa/);
  const salvo = {};
  const banco = { buscarBlob: async () => [{ chave: "velha" }, { chave: "fonte:a" }], salvarBlob: async (t, k, v) => { salvo[k] = v; } };
  assert.equal(await d.salvarSemLink(banco, [{ chave: "fonte:a", dado }, { chave: "fonte:b", dado: { semPortal: false } }], "am"), 1);
  assert.deepEqual(salvo.diarios_sem_link_am.map((i) => i.chave), ["fonte:a", "velha"]);
  // Falha no banco não derruba o robô (o estado de "já lidos" é salvo depois desta chamada).
  const quebrado = { buscarBlob: async () => { throw new Error("HTTP 500"); }, salvarBlob: async () => {} };
  assert.equal(await d.salvarSemLink(quebrado, [{ chave: "fonte:a", dado }], "am"), 0);
  // Ligado ao PNCP, o link vem de lá: não é "sem portal".
  assert.equal(d.aplicarDisputa({ ...dado, vinculoRegra: d.REGRA_VINCULO, numeroControlePncpVinculado: "04477634000190-1-000040/2026" }, texto).semPortal, false);
});

test("painel: presencial mostra selo 'Presencial' com endereço e e-mail, sem link morto", () => {
  const dado = d.aplicarDisputa({ fonte: "Diário", modalidadeNome: "Dispensa Presencial", link: "https://diario/x" }, aviso("06F1C41E"));
  const html = PortalOrigem.htmlPortal(dado);
  assert.match(html, /<span class="portal-selo">Presencial<\/span>/);
  assert.match(html, /Rua Estevão Pinto/);
  assert.match(html, /E-mail: licitacao@mardeespanha\.mg\.gov\.br/);
  assert.doesNotMatch(html, /href=/);
});

test("taxa de link nas eletrônicas da amostra real: toda eletrônica de oportunidade tem o site", () => {
  const oportunidades = avisos.filter((a) => !/SUSPENS|CANCELAMENTO|ADES[AÃ]O/i.test(a.titulo));
  const eletronicas = oportunidades.filter((a) => d.camposDisputa(a.texto).forma === "eletronico");
  assert.equal(eletronicas.length, 11);
  assert.equal(eletronicas.filter((a) => d.camposDisputa(a.texto).link_disputa).length, 11);
});
