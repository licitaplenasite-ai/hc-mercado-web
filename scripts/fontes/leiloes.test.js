const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const caixa = require("./caixa_imoveis");
const detran = require("./detran_am");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes");
const ler = (p) => fs.readFileSync(path.join(FIX, p), "utf8");
const bytes = (p) => fs.readFileSync(path.join(FIX, p));

test("CAIXA: lista do CSV (ISO-8859-1) traz só Leilão SFI e Licitação Aberta, com acento certo", async () => {
  const cliente = { bytes: async (url) => { assert.equal(url, caixa.urlLista("AM")); return bytes("caixa_imoveis/Lista_imoveis_AM-trecho.csv"); } };
  const itens = await caixa.listar({ cliente });
  assert.equal(itens.length, 4, "2 Leilão SFI + 2 Licitação Aberta; as 4 de venda direta ficam fora");
  assert.ok(itens.every((i) => /^Leilão - CAIXA \((Leilão SFI|Licitação Aberta)\)$/.test(i.modalidade)));
  const la = itens.find((i) => i.idExterno === "8787715447037");
  assert.equal(la.modalidade, "Leilão - CAIXA (Licitação Aberta)");
  assert.equal(la.orgao.uf, "AM");
  assert.equal(la.orgao.municipio, "Manaus");
  assert.match(la.objeto, /Apartamento/);
  assert.match(la.objeto, /Valor mínimo R\$ 89\.575,84 \(avaliação R\$ 153\.000,00, desconto 41\.46%\)/);
  assert.equal(la.linkOficial, "https://venda-imoveis.caixa.gov.br/sistema/detalhe-imovel.asp?hdnimovel=8787715447037");
  assert.equal(la.publicacao, null, "a data só vem da página do imóvel");
  assert.equal(la.valorMinimo, 89575.84);
});

test("CAIXA: estrutura da lista mudou = erro claro", () => {
  assert.throws(() => caixa.lerLista("qualquer;coisa\n1;2"), /cabeçalho/);
});

test("CAIXA: 403 do firewall (IP fora do Brasil) vira 'bloqueado fora do Brasil'; outro erro passa igual", async () => {
  const com = (msg) => ({ bytes: async (u) => { throw new Error(`${msg} em ${u}`); } });
  await assert.rejects(caixa.listar({ cliente: com("HTTP 403") }), /^Error: CAIXA: bloqueado fora do Brasil .* HTTP 403 em https:\/\/venda-imoveis/);
  await assert.rejects(caixa.listar({ cliente: com("HTTP 404") }), /^Error: HTTP 404 em /);
});

test("CAIXA: página do imóvel dá 1º e 2º leilão, edital e publicação; encerramento = 2º leilão", async () => {
  const [item] = caixa.lerLista(bytes("caixa_imoveis/Lista_imoveis_AM-trecho.csv").toString("latin1")).filter((i) => i.idExterno === "8787704664732");
  const completo = await caixa.detalhe(item, { cliente: { texto: async () => ler("caixa_imoveis/detalhe-leilao-sfi.html") } });
  assert.equal(completo.encerramento, "2026-12-07T10:00:00");
  assert.equal(completo.publicacao, "2026-11-30T12:50:00");
  assert.equal(completo.processo, "0053/0226 - CPA/RE");
  assert.equal(completo.linkEdital, "https://venda-imoveis.caixa.gov.br/editais/EL00530226CPARE.PDF");
  assert.match(completo.objeto, /1º Leilão: 01\/12\/2026 10:00; 2º Leilão: 07\/12\/2026 10:00/);
  assert.equal(completo.idExterno, item.idExterno);
  assert.equal(completo.versao, item.versao);
  const linha = paraLinha(caixa.FONTE, completo);
  assert.equal(linha.chave, "fonte:caixa_imoveis:8787704664732");
  assert.equal(linha.uf, "AM");
  assert.equal(linha.encerramento, "2026-12-07");
  assert.equal(linha.dado.cnpjOrgao, "00360305000104");
  assert.ok(item.valorMinimo > 0);
  assert.equal(linha.dado.valorTotalEstimado, item.valorMinimo, "lance mínimo vira o valor da linha");
});

test("paraLinha: valor estimado ganha do mínimo; sem nenhum fica null", () => {
  const base = { idExterno: "1", objeto: "x", orgao: { nome: "O", uf: "AM" } };
  assert.equal(paraLinha(caixa.FONTE, { ...base, valorTotalEstimado: 10, valorMinimo: 5 }).dado.valorTotalEstimado, 10);
  assert.equal(paraLinha(caixa.FONTE, { ...base, valorMinimo: "5" }).dado.valorTotalEstimado, null);
  assert.equal(paraLinha(caixa.FONTE, base).dado.valorTotalEstimado, null);
});

test("Diário: aviso de leilão de bens inservíveis não é descartado", () => {
  const { classificar } = require("./diario_extracao");
  assert.equal(classificar("AVISO DE LEILÃO DE BENS INSERVÍVEIS"), "aviso");
  assert.equal(classificar("EDITAL DE LEILÃO DE BENS MÓVEIS Nº 01/2026"), "aviso");
});

test("CAIXA: Licitação Aberta tem uma data só; matrícula (dado pessoal) nunca vira link", () => {
  const d = caixa.lerDetalhe(ler("caixa_imoveis/detalhe-licitacao-aberta.html"));
  assert.deepEqual(d.datas, [{ rotulo: "Licitação Aberta", quando: "2027-01-07T10:00:00" }]);
  assert.equal(d.edital, "0047/0326 - CPVE/RE");
  assert.equal(d.publicacao, "2026-11-25T13:16:00");
  assert.doesNotMatch(d.linkEdital, /matricula/);
});

test("CAIXA: página sem data (imóvel vendido ou fora do ar) devolve o item como estava", async () => {
  const [item] = caixa.lerLista(bytes("caixa_imoveis/Lista_imoveis_AM-trecho.csv").toString("latin1"));
  assert.deepEqual(await caixa.detalhe(item, { cliente: { texto: async () => "<html>Imóvel não encontrado</html>" } }), item);
});

const PAGINA = JSON.parse(ler("detran_am/pagina.json"));
const EDITAL_06 = ler("detran_am/edital-06-2026-trecho.txt");
const EDITAL_05 = ler("detran_am/edital-05-2026-trecho.txt");

test("DETRAN-AM: editais do ano na página; PDF repetido fica com o último número", () => {
  const eds = detran.lerPagina(PAGINA.content.rendered);
  const de2026 = eds.filter((e) => e.ano === 2026).map((e) => e.numero);
  assert.deepEqual(de2026, ["01", "02", "03", "05", "06"]);
  assert.ok(eds.every((e) => e.url.startsWith("https://www.detran.am.gov.br/wp-content/uploads/")));
  assert.ok(!eds.some((e) => /notificacao|errata|impugnacao/i.test(e.url)), "resenha de notificação (proprietários) não entra");
});

test("DETRAN-AM: data do leilão, tipo de veículo, lotes e assinatura saem do PDF", () => {
  const e06 = detran.lerEdital(EDITAL_06);
  assert.equal(e06.quando, "2026-12-11T09:00:00");
  assert.equal(e06.publicacao, "2026-11-24T00:00:00");
  assert.deepEqual(e06.numero, { numero: "06", ano: 2026 });
  assert.equal(e06.objeto, "Leilão de veículos recuperáveis com documento, removidos por infração de trânsito (201 lotes), on-line em www.wrleiloes.com.br.");
  const e05 = detran.lerEdital(EDITAL_05);
  assert.equal(e05.quando, "2026-11-27T09:00:00");
  assert.match(e05.objeto, /sucata/);
});

test("DETRAN-AM: listar lê só PDF recente; leilão de amanhã aberto, o de ontem fechado", async () => {
  const lidos = [];
  const cliente = { json: async () => PAGINA, bytes: async (url) => { lidos.push(url); return url; } };
  const textoDoPdf = async (url) => (/06-2026/.test(url) ? EDITAL_06 : EDITAL_05);
  const itens = await detran.listar({ cliente, textoDoPdf, agoraIso: "2026-11-30T08:00:00" });
  assert.equal(lidos.length, 2, "só os PDFs de novembro (05 e 06) são baixados");
  const l06 = itens.find((i) => i.idExterno === "LEILAO-06/2026");
  assert.equal(l06.aberto, true);
  assert.equal(l06.encerramento, "2026-12-11T09:00:00");
  assert.equal(itens.find((i) => i.idExterno === "LEILAO-05/2026").aberto, false, "sucatas foram leiloadas em 27/11");
  assert.equal(itens.find((i) => i.idExterno === "LEILAO-01/2026").aberto, false);
  const linha = paraLinha(detran.FONTE, l06);
  assert.equal(linha.chave, "fonte:detran_am:LEILAO-06/2026");
  assert.equal(linha.publicacao, "2026-11-24");
  assert.match(linha.dado.modalidadeNome, /^Leilão/);
  assert.equal(linha.dado.link, "https://www.detran.am.gov.br/wp-content/uploads/2026/11/Edital-de-regras-leilao-06-2026.pdf");
});

test("DETRAN-AM: página sem os editais = erro claro (o robô marca a fonte como falha)", async () => {
  await assert.rejects(detran.listar({ cliente: { json: async () => ({ content: { rendered: "<p>nada</p>" } }) }, textoDoPdf: async () => "" }), /estrutura mudou/);
});

test("ao vivo (TESTE_AO_VIVO=1): CAIXA AM e DETRAN-AM respondem no formato esperado", { skip: process.env.TESTE_AO_VIVO !== "1" }, async () => {
  const { criarCliente, textoDoPdf } = require("./comum");
  const cliente = criarCliente();
  const imoveis = await caixa.listar({ cliente });
  assert.ok(imoveis.length > 0);
  assert.ok((await caixa.detalhe(imoveis[0], { cliente })).encerramento);
  const leiloes = await detran.listar({ cliente, textoDoPdf });
  assert.ok(leiloes.length > 0);
});
