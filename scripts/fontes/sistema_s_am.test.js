// Adaptadores do Sistema S (SENAC/AM, SENAR/AM, SEST SENAT) lendo as páginas reais salvas em 30/11/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const senac = require("./senac_am");
const senar = require("./senar_am");
const sest = require("./sest_senat");
const fieam = require("./fieam");
const { paraLinha } = require("./comum");
const { coletarFonte } = require("../coletar_fontes_extras");

const FIX = path.join(__dirname, "..", "fixtures", "fontes");
const ler = (p) => fs.readFileSync(path.join(FIX, p), "utf8");

test("SENAC/AM: lista com situação, abertura e link; cancelado e encerrado ficam fechados", async () => {
  const pedidos = [];
  const cliente = { texto: async (url) => { pedidos.push(url); return url.includes("paged=") ? "<html></html>" : ler("senac_am/licitacoes.html"); } };
  const itens = await senac.listar({ cliente, desdeIso: "2026-01-01", maxPaginas: 3 });
  assert.equal(itens.length, 10);
  assert.deepEqual(pedidos, ["https://am.senac.br/licitacoes/", "https://am.senac.br/licitacoes/?paged=2"]);
  const pe006 = itens.find((i) => i.idExterno === "0062026-pregao-eletronico");
  assert.equal(pe006.aberto, true);
  assert.equal(pe006.encerramento, "2026-11-19T00:00:00");
  assert.deepEqual([pe006.modalidade, pe006.numero, pe006.ano], ["Pregão Eletrônico", "006", 2026]);
  assert.match(pe006.objeto, /^AQUISIÇÃO DE VEÍCULOS AUTOMOTORES NOVOS/);
  assert.equal(itens.filter((i) => i.aberto).length, 3, "3 'Em processo'; 4 encerrados e 3 cancelados ficam fechados");
});

test("SENAC/AM: para de paginar quando a abertura sai da janela; página 1 vazia é estrutura mudada", async () => {
  const pedidos = [];
  const cliente = { texto: async (url) => { pedidos.push(url); return ler("senac_am/licitacoes.html"); } };
  await senac.listar({ cliente, desdeIso: "2026-06-01", maxPaginas: 5 });
  assert.equal(pedidos.length, 1, "a página 1 já tem abertura de maio, antes da janela");
  await assert.rejects(senac.listar({ cliente: { texto: async () => "<html></html>" }, desdeIso: "2026-01-01" }), /SENAC\/AM: lista de licitações sem processos/);
});

test("SENAC/AM: detalhe pega a publicação no primeiro anexo e o edital como link", async () => {
  const [item] = senac.itensDaPagina(ler("senac_am/licitacoes.html"));
  const completo = await senac.detalhe(item, { cliente: { texto: async () => ler("senac_am/licitacao-006-2026.html") } });
  assert.equal(completo.publicacao, "2026-11-06T00:00:00");
  assert.equal(completo.anexos.length, 7);
  assert.match(completo.linkEdital, /^https:\/\/portalsenac\.am\.senac\.br\/.*edital-pe-006-2026/);
  const linha = paraLinha(senac.FONTE, completo);
  assert.deepEqual([linha.chave, linha.uf, linha.publicacao], ["fonte:senac_am:0062026-pregao-eletronico", "AM", "2026-11-06"]);
});

test("SENAR/AM: processo em andamento com objeto e edital; data da sessão vem do PDF", async () => {
  const itens = await senar.listar({ cliente: { texto: async () => ler("senar/andamento-am.html") } });
  assert.equal(itens.length, 1);
  const [pp] = itens;
  assert.deepEqual([pp.idExterno, pp.modalidade, pp.numero, pp.ano], ["PREGAO-PRESENCIAL-002/2026", "PREGÃO PRESENCIAL", "002", 2026]);
  assert.match(pp.objeto, /^CONTRATAÇÃO DE EMPRESA ESPECIALIZADA NA PRESTAÇÃO DE SERVIÇOS DE LIMPEZA/);
  assert.match(pp.linkEdital, /^https:\/\/sgcv2\.cna\.org\.br\/csigestao\/anexo\/downloadPublic\//);
  const completo = await senar.detalhe(pp, { cliente: { bytes: async () => "pdf" }, textoDoPdf: async () => ler("senar/edital-pp002-2026-trecho.txt") });
  assert.equal(completo.encerramento, "2026-12-11T09:00:00");
  assert.ok(completo.publicacao, "sem data de publicação na lista: fica a do dia em que foi visto");
  assert.equal(senar.aberturaDoEdital("Abertura: 05/01/2027"), "2027-01-05T00:00:00");
  assert.equal(senar.aberturaDoEdital("sem data"), null);
  await assert.rejects(senar.listar({ cliente: { texto: async () => "<html></html>" }, esperaMs: 0 }), /SENAR\/AM: página de licitações em andamento sem o bloco/);
});

test("SEST SENAT: mural em andamento vira itens com UF da unidade e datas de Brasília", async () => {
  let pedido;
  const cliente = { json: async (url, opcoes) => { pedido = { url, opcoes }; return JSON.parse(ler("sest_senat/processos-andamento.json")); } };
  const itens = await sest.listar({ cliente, desdeIso: "2026-08-02" });
  assert.equal(pedido.opcoes.method, "POST");
  assert.equal(JSON.parse(pedido.opcoes.body).dtoProcesso.tmpTipoMuralVisao, 999);
  assert.ok(itens.every((i) => i.publicacao >= "2026-08-02"));
  const pg = itens.find((i) => i.idExterno === "9501-0/2026");
  assert.deepEqual([pg.orgao.uf, pg.numero, pg.ano, pg.srp, pg.aberto], ["DF", "068", 2026, true, true]);
  assert.equal(pg.encerramento, "2026-12-02T10:15:00");
  const moto = itens.find((i) => i.idExterno === "31863-9/2026");
  assert.deepEqual([moto.orgao.uf, moto.orgao.municipio], ["PE", "SERRA TALHADA"]);
  assert.equal(sest.dataDotNet("/Date(-62135589600000)/"), null);
  await assert.rejects(sest.listar({ cliente: { json: async () => ({}) }, desdeIso: "2026-08-02" }), /SEST SENAT: mural sem lista/);
});

test("FIEAM: API em andamento vira itens do SESI/SENAI no AM com sessão e edital", async () => {
  const urls = [];
  const cliente = { json: async (url) => { urls.push(url); return JSON.parse(ler("fieam/licitacoes-andamento.json")); } };
  const itens = await fieam.listar({ cliente });
  assert.equal(urls.length, 1, "sem próxima página, para na primeira");
  assert.match(urls[0], /status=A/);
  const senai = itens.find((i) => i.numero === "194");
  assert.deepEqual([senai.orgao.nome, senai.orgao.uf, senai.ano, senai.aberto], ["SENAI - Amazonas", "AM", 2026, true]);
  assert.equal(senai.encerramento, "2026-12-17T00:00:00");
  assert.match(senai.linkEdital, /^https:\/\/licitacoes\.fieam\.com\.br\/media\/.+194\.docx$/);
  assert.equal(itens.find((i) => i.numero === "190").orgao.nome, "SESI - Amazonas");
  assert.equal(fieam.nomeDoOrgao([]), fieam.ORGAO.nome);
  await assert.rejects(fieam.listar({ cliente: { json: async () => ({}) } }), /FIEAM: API de licitações sem lista/);
});

test("FIEPI: mesma API da FIEAM, data da sessão em dd/mm/aaaa e órgão do Piauí", async () => {
  const urls = [];
  const cliente = { json: async (url) => { urls.push(url); return JSON.parse(ler("fiepi/licitacoes-andamento.json")); } };
  const itens = await fieam.fiepi.listar({ cliente });
  assert.deepEqual(urls, ["https://licitacao.fiepi.com.br/api/licitacoes/?status=A&current=1&page=1"]);
  const senai = itens.find((i) => i.idExterno === "465");
  assert.deepEqual([senai.orgao.nome, senai.orgao.uf, senai.numero, senai.ano, senai.aberto], ["SENAI - Piauí", "PI", "047", 2026, true]);
  assert.equal(senai.encerramento, "2026-12-23T00:00:00");
  assert.match(senai.linkEdital, /^https:\/\/licitacao\.fiepi\.com\.br\/media\/.+\.pdf$/);
  assert.equal(paraLinha(fieam.fiepi.FONTE, senai).chave, "fonte:fiepi:465");
  assert.equal(fieam.dataDaSessao("2026-12-17"), "2026-12-17T00:00:00");
  assert.equal(fieam.dataDaSessao("17/12/2026 10:00"), null, "formato desconhecido fica sem prazo, não vira data errada");
  await assert.rejects(fieam.fiepi.listar({ cliente: { json: async () => ({}) } }), /FIEPI: API de licitações sem lista/);
});

test("Robô: publicação achada no detalhe fica a da primeira leitura nas rodadas seguintes", async () => {
  const adaptador = {
    FONTE: { id: "teste", portal: "Teste" },
    ORGAO: {},
    listar: async () => [{ idExterno: "X-1", aberto: true, objeto: "Objeto", publicacao: null, encerramento: null, orgao: { nome: "Órgão", uf: "AM" }, linkOficial: "https://x", versao: "v1" }],
    detalhe: async () => { throw new Error("não deveria reler"); },
  };
  const anterior = { versao: "v1", publicacao: "2026-11-20T00:00:00", anexos: [{ nome: "edital.pdf" }], encerramento: "2099-01-01T09:00:00" };
  const chamadas = [];
  const banco = {
    restFetch: async (url) => { chamadas.push(url); return { json: async () => (url.includes("select=chave") ? [{ chave: "fonte:teste:X-1", dado: anterior }] : []) }; },
    upsertEmLotes: async (_t, linhas) => chamadas.push(linhas),
  };
  const r = await coletarFonte(adaptador, { banco, simular: false, desdeIso: "2026-08-01", cliente: {} });
  assert.equal(r.abertas, 1);
  const [linha] = chamadas.find(Array.isArray);
  assert.equal(linha.publicacao, "2026-11-20");
  assert.deepEqual(linha.dado.anexos, [{ nome: "edital.pdf" }]);
});
