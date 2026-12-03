// Portal e link da disputa nos avisos de diário (scripts/fontes/disputa.js e portal-origem.js#destinoDisputa).
// Fixtures reais: avisos do Diário AAM e do Diário AMA lidos em 03/12/2026 (diarios_portais/avisos.json), o
// DOE-AM do e-Compras (diarios_am/doe-materia-299557.html) e respostas da busca pública do PNCP do mesmo dia,
// enxugadas aos campos usados (diarios_portais/pncp.json).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ext = require("./diario_extracao");
const { camposDisputa, aplicarDisputa, casaComPncp, vincularLinhas, cnpjNoTexto } = require("./disputa");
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

test("CNPJ do órgão só com dígitos verificadores válidos", () => {
  assert.equal(cnpjNoTexto("MUNICÍPIO DE SILVES, CNPJ 04.477.634/0001-90, torna público"), "04477634000190");
  assert.equal(cnpjNoTexto("CNPJ 04.477.634/0001-91"), null);
  assert.equal(cnpjNoTexto("CPF ***.***.***-** e telefone (92) 3333-4444"), null);
});

test("ordem do link: processo citado > PNCP > pesquisa do portal > página do portal com nota > publicação", () => {
  const base = { fonte: "Diário AAM", fonteId: "diario-aam", numeroControlePNCP: "fonte:diario-aam:X", orgao: "Município de Itamarati", municipio: "Itamarati", numeroCompra: "010", anoCompra: 2026, link: "https://www.diariomunicipal.com.br/aam/materia/X" };
  const processo = PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet", link_disputa: "https://licitanet.com.br/sessao/208030", numeroControlePncpVinculado: "04477634000190-1-000060/2026" });
  assert.deepEqual([processo.como, processo.url], ["link", "https://licitanet.com.br/sessao/208030"]);
  const pncp = PortalOrigem.destinoDisputa({ ...base, portal: "Licitanet", link_disputa: "https://www.licitanet.com.br", numeroControlePncpVinculado: "04477634000190-1-000060/2026" });
  assert.deepEqual([pncp.como, pncp.url], ["pncp", "https://pncp.gov.br/app/editais/04477634000190/2026/60"]);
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

test("PNCP: casa por município + número + ano + família; Câmara, outro município e outro número não", () => {
  const item = { uf: "AM", ano: "2026", numero: "040", orgao_cnpj: "04477634000190", orgao_nome: "MUNICIPIO DE SILVES", municipio_nome: "Silves", modalidade_licitacao_nome: "Pregão - Eletrônico" };
  const alvo = { uf: "AM", ano: 2026, numero: "040", municipio: "Silves", orgao: "Município de Silves", modalidade: "Pregão - Eletrônico" };
  assert.equal(casaComPncp(alvo, item), true);
  assert.equal(casaComPncp({ ...alvo, numero: "40" }, item), true);
  assert.equal(casaComPncp(alvo, { ...item, municipio_nome: "Itacoatiara" }), false);
  assert.equal(casaComPncp(alvo, { ...item, orgao_nome: "CAMARA MUNICIPAL DE SILVES" }), false);
  assert.equal(casaComPncp(alvo, { ...item, modalidade_licitacao_nome: "Dispensa" }), false);
  assert.equal(casaComPncp(alvo, { ...item, numero: "041" }), false);
  assert.equal(casaComPncp(alvo, { ...item, cancelado: true }), false);
  assert.equal(casaComPncp({ ...alvo, cnpj: "04477634000190", municipio: "" }, item), true);
  assert.equal(casaComPncp({ ...alvo, cnpj: "11111111000191" }, item), false);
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

test("aviso ligado sai da tabela quando a compra do PNCP entra nela (sem duplicar no painel)", () => {
  const { reconciliar } = require("../coletar_diarios_am");
  const gravada = { chave: "fonte:diario-aam:X", dado: { municipio: "Silves", orgao: "Município de Silves", numeroControlePncpVinculado: "04477634000190-1-000060/2026", objeto: "aquisição de combustível" } };
  const pncp = [{ chave: "p", controle: "04477634000190-1-000060/2026", municipio: "Silves", orgao: "MUNICIPIO DE SILVES", objeto: "outro texto" }];
  assert.deepEqual(reconciliar({ novas: [], resultados: [], gravadas: [gravada], pncp }).apagar, ["fonte:diario-aam:X"]);
  assert.deepEqual(reconciliar({ novas: [], resultados: [], gravadas: [gravada], pncp: [] }).apagar, []);
});
