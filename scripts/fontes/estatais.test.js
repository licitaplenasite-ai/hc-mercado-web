// Adaptadores das estatais fora do PNCP (Petrobras/Transpetro, Cemig, Itaipu, Banrisul, Correios) lendo as respostas
// reais salvas em 30/11/2026. "Agora" fixo para o teste não depender do relógio.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const petrobras = require("./petrobras");
const cemig = require("./cemig");
const itaipu = require("./itaipu");
const banrisul = require("./banrisul");
const correios = require("./correios");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes");
const ler = (p) => fs.readFileSync(path.join(FIX, p), "utf8");
const AGORA = "2026-11-30T15:00:00";

test("Petrobras: oportunidades do Petronect com empresa, UF e prazo; Transpetro com o próprio CNPJ", async () => {
  let url;
  const cliente = { json: async (u) => { url = u; return JSON.parse(ler("petrobras/licitacoes-publicadas.json")); } };
  const itens = await petrobras.listar({ cliente, desdeIso: "2026-06-01", agoraIso: AGORA });
  assert.match(url, /YPCON_GET_XML_SRV\/getXMLSet\('01'\)/);
  assert.equal(itens.length, 6, "a oportunidade de maio fica fora da janela");
  const trans = itens.find((i) => i.idExterno === "7004638393");
  assert.deepEqual([trans.orgao.cnpj, trans.orgao.uf, trans.publicacao, trans.encerramento], ["02709449000159", "SP", "2026-08-13T12:00:00", "2026-12-01T12:00:00"]);
  const varias = itens.find((i) => i.idExterno === "7004687113");
  assert.equal(varias.orgao.uf, "AC");
  assert.match(varias.objeto, /\(UFs: AC, AL, AM,/);
  assert.equal(itens.find((i) => i.idExterno === "7004686415").modalidade, "Dispensa de licitação com disputa (Petrobras)");
  assert.equal(itens.find((i) => i.idExterno === "7004639680").orgao.cnpj, null, "PBio sem CNPJ conferido");
  const fechado = petrobras.itemDaOportunidade({ OPPORT_NUM: "1", STATUS_DESC: "Publicado", END_DATE: "2026-11-30", END_HOUR: "12:00:00", REGIONS: [] }, AGORA);
  assert.equal(fechado.aberto, false, "prazo de proposta vencido");
  assert.throws(() => petrobras.oportunidades({ d: {} }), /Petronect: lista de oportunidades sem TAB/);
});

test("Cemig: pagina pelo offset, etapa publicado com disputa futura, CNPJ da unidade e link do processo", async () => {
  const offsets = [];
  const cliente = {
    json: async (_u, opcoes) => {
      const corpo = JSON.parse(opcoes.body);
      offsets.push(corpo.offset);
      assert.equal(corpo.filter.biddingStageId, 8);
      return JSON.parse(ler(`cemig/pesquisa-publicados-p${offsets.length}.json`));
    },
  };
  const itens = await cemig.listar({ cliente, desdeIso: "2026-08-01", agoraIso: AGORA });
  assert.deepEqual(offsets, [0, 20], "34 processos: duas páginas de 20");
  assert.ok(itens.every((i) => i.publicacao >= "2026-08-01"));
  const reator = itens.find((i) => i.idExterno === "510-I22107");
  assert.deepEqual([reator.orgao.cnpj, reator.encerramento, reator.linkOficial], ["06981176000158", "2026-12-14T09:30:00", "https://app2-compras.cemig.com.br/processos/22107"]);
  assert.equal(itens.find((i) => i.idExterno === "530-G22122").orgao.cnpj, "06981180000116");
  const vencido = cemig.itemDoProcesso({ id: 1, auctionNumber: "X", biddingStageId: 8, startDateTimeDispute: "2025-07-10T12:30:00.000Z", auctionStartDate: "2025-06-27T12:00:00.000Z" }, AGORA);
  assert.equal(vencido.aberto, false, "processo de 2025 parado na etapa 8 com disputa vencida");
  await assert.rejects(cemig.listar({ cliente: { json: async () => ({}) }, desdeIso: "2026-01-01" }), /Cemig: pesquisa de processos sem lista/);
});

test("Itaipu: só 'Em andamento' com prazo futuro abre; processo em espanhol (margem paraguaia) sai", async () => {
  const pedidos = [];
  const cliente = { texto: async (u, op) => { pedidos.push([u, op]); return /Mural.aspx$/.test(u) ? "<html>mural</html>" : ler("itaipu/processos-andamento.json"); } };
  const itens = await itaipu.listar({ cliente, desdeIso: "2026-01-01", agoraIso: AGORA });
  assert.equal(pedidos[0][0], itaipu.FONTE.paginaOficial, "abre o Mural antes, como o navegador (cookies de idioma e sessão)");
  assert.deepEqual([pedidos[1][1].method, pedidos[1][1].headers["X-Requested-With"], pedidos[1][1].headers.Referer], ["POST", "XMLHttpRequest", itaipu.FONTE.paginaOficial]);
  assert.ok(!itens.some((i) => /^NA 1376A|^NE 0297A/.test(i.idExterno)), "objetos em espanhol ficam fora");
  assert.deepEqual(itens.filter((i) => i.aberto).map((i) => i.idExterno), ["AF 1380A-26", "AF 1792-26", "EF 1195A-26", "EF 1764B-25", "NF 1552C-25"]);
  const af = itens.find((i) => i.idExterno === "AF 1380A-26");
  assert.deepEqual([af.publicacao, af.encerramento, af.orgao.cnpj, af.orgao.uf], ["2026-11-30T12:00:00", "2026-12-04T10:00:00", "00395988000135", "PR"]);
  assert.equal(itens.find((i) => i.idExterno === "NF 1322-26").aberto, false, "em andamento, mas com prazo vencido");
  // L3 (26/12): o botão abre o processo no mural, não a lista inteira.
  assert.match(af.linkOficial, /^https:\/\/compras\.itaipu\.gov\.br\/portal\/Mural\.aspx\?nCdModulo=\d+&nCdProcesso=\d+$/);
  assert.equal(itens.find((i) => i.idExterno === "EF 0482-26").aberto, false, "em homologação parcial");
});

test("Itaipu: página HTML no lugar do JSON vira erro claro (o 1º Actions de 30/11 recebeu a página de erro do portal)", () => {
  assert.throws(() => itaipu.lerResposta("\r\n<!DOCTYPE html><html><head><title>Erro</title></head></html>"), /página HTML \("Erro"\).*erro interno do portal/);
  assert.throws(() => itaipu.lerResposta("<!DOCTYPE html><title>Login</title>"), /\("Login"\).*a estrutura mudou/);
  assert.throws(() => itaipu.lerResposta("{}"), /mural sem lista/);
  assert.equal(itaipu.lerResposta('{"d":[]}').d.length, 0);
});

test("Banrisul: busca só a central do Banrisul na janela, pagina até o total e abre o que tem sessão futura", async () => {
  const pedidos = [];
  const cliente = { postForm: async (_u, campos) => { pedidos.push(campos); return campos.start === "0" ? JSON.parse(ler("banrisul/pesquisa.json")) : { iTotalRecords: 34, data: [] }; } };
  const itens = await banrisul.listar({ cliente, desdeIso: "2026-08-01", agoraIso: AGORA });
  assert.deepEqual([pedidos[0].tradeOffice, pedidos[0].publicationStartDate, pedidos[0].publicationEndDate], ["9807", "01/08/2026", "30/11/2026"]);
  assert.equal(pedidos[1].start, "10", "a segunda página começa depois dos 10 devolvidos");
  assert.equal(itens.length, 10);
  assert.equal(itens.filter((i) => i.aberto).length, 6);
  const ar = itens.find((i) => i.idExterno === "0000336_2026");
  assert.deepEqual([ar.numero, ar.ano, ar.srp, ar.encerramento, ar.linkOficial], ["336", 2026, true, "2026-12-21T10:15:00", "https://pregaobanrisul.com.br/editais/0000336_2026/360101"]);
  assert.equal(paraLinha(banrisul.FONTE, ar).chave, "fonte:banrisul:0000336_2026");
  await assert.rejects(banrisul.listar({ cliente: { postForm: async () => ({}) }, desdeIso: "2026-08-01", agoraIso: AGORA }), /Banrisul: pesquisa de editais sem lista/);
});

test("Correios: blocos da lista viram itens com NUP, UF da dependência, número do PNCP e link do Licitações-e", async () => {
  const pedidos = [];
  const cliente = { texto: async (u) => { pedidos.push(u); return ler("correios/listar-a-ser-aberta.html"); } };
  const itens = await correios.listar({ cliente, desdeIso: "2026-08-01", agoraIso: AGORA, maxPaginas: 1 });
  assert.match(pedidos[0], /situacao=8&.*paginaAtual=1/);
  assert.equal(itens.length, 8);
  const pe = itens.find((i) => i.idExterno === "53117024743202671");
  assert.deepEqual([pe.numero, pe.ano, pe.orgao.uf, pe.encerramento, pe.publicacao], ["26000429", 2026, "DF", "2026-12-15T09:00:00", "2026-11-30T00:00:00"]);
  assert.match(pe.linkOficial, /^https:\/\/licitacoes-e2\.bb\.com\.br\/aop-inter-estatico\/pesquisar-processo-publico\/1101628$/);
  assert.equal(itens.find((i) => i.idExterno === "53117021543202667").orgao.uf, "RO");
  assert.equal(itens.find((i) => i.idExterno === "53180041584202614").orgao.uf, "SP", "SPI = São Paulo Interior");
  const vencido = itens.find((i) => i.idExterno === "53107014919202515");
  assert.deepEqual([vencido.aberto, vencido.linkOficial], [false, correios.FONTE.paginaOficial]);
  assert.deepEqual([correios.numeroPncp("PGE00429/2026"), correios.numeroPncp("PGE26504/2026"), correios.numeroPncp("sem número")], ["26000429", "26000504", null]);
  assert.equal(paraLinha(correios.FONTE, pe).chave, "fonte:correios:53117024743202671");
  await assert.rejects(correios.listar({ cliente: { texto: async () => "<html></html>" }, desdeIso: "2026-08-01" }), /Correios: lista de licitações sem o total/);
  // De fora do Brasil o portal responde 302 (check-host.net, 30/11); o cliente pede redirect "manual" e o 302 vira erro.
  let opcoes;
  const fora = { texto: async (u, op) => { opcoes = op; throw new Error(`HTTP 302 em ${u}`); } };
  await assert.rejects(correios.listar({ cliente: fora, desdeIso: "2026-08-01" }), /Correios: bloqueado fora do Brasil .* HTTP 302 em /);
  assert.equal(opcoes.redirect, "manual");
  await assert.rejects(correios.listar({ cliente: { texto: async (u) => { throw new Error(`HTTP 500 em ${u}`); } }, desdeIso: "2026-08-01" }), /^Error: HTTP 500 em /);
});
