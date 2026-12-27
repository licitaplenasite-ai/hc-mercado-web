// Adaptadores do Sistema S das outras UFs (SENAR regionais e portais Paradigma WBC das federações da indústria)
// lendo as páginas reais salvas em 30/11/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const senar = require("./senar");
const wbc = require("./paradigma_wbc");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes");
const ler = (p) => fs.readFileSync(path.join(FIX, p), "utf8");
const lerJson = (p) => JSON.parse(ler(p));

test("SENAR: títulos de cada regional viram modalidade, número e ano", () => {
  assert.deepEqual(senar.tituloDoProcesso("PREGÃO ELETRÔNICO Nº PE_032/2026"), { modalidade: "PREGÃO ELETRÔNICO", numero: "032", ano: 2026 });
  assert.deepEqual(senar.tituloDoProcesso("PREGÃO ELETRÔNICO Nº PE 15/2026/2026"), { modalidade: "PREGÃO ELETRÔNICO", numero: "15", ano: 2026 });
  assert.deepEqual(senar.tituloDoProcesso("PREGÃO ELETRÔNICO Nº 055 - Edital 056/2026"), { modalidade: "PREGÃO ELETRÔNICO", numero: "055", ano: 2026 });
  assert.deepEqual(senar.tituloDoProcesso("DISPENSA Nº SEM NÚMERO/2026"), { modalidade: "DISPENSA", numero: null, ano: 2026 });
  assert.equal(senar.tituloDoProcesso("Editais"), null);
});

test("SENAR: página sem o bloco é relida; UF que segue sem bloco fica para depois; todas sem bloco = estrutura mudada", async () => {
  const vezes = {};
  const cliente = { texto: async (url) => { const uf = url.slice(-2); vezes[uf] = (vezes[uf] || 0) + 1; if (uf === "AC" && vezes[uf] === 1) return "<html>manutenção</html>"; if (uf === "BA") return "<html></html>"; return ler("senar/andamento-GO.html"); } };
  const itens = await senar.listar({ cliente, esperaMs: 0 });
  assert.equal(vezes.AC, 2, "AC relida depois da falha passageira");
  assert.equal(vezes.BA, 2);
  assert.ok(itens.some((i) => i.orgao.uf === "AC"));
  assert.ok(!itens.some((i) => i.orgao.uf === "BA"), "BA sem bloco fica para a próxima rodada");
  await assert.rejects(senar.listar({ cliente: { texto: async () => "<html></html>" }, esperaMs: 0 }), /SENAR: nenhuma UF trouxe o bloco/);
});

test("SENAR: lista as UFs pela mesma página, com chave por UF e processo sem número estável", async () => {
  const paginas = { GO: "senar/andamento-GO.html", MS: "senar/andamento-MS.html", AL: "senar/andamento-AL.html" };
  const pedidos = [];
  const cliente = { texto: async (url) => { pedidos.push(url); const uf = url.slice(-2); return ler(paginas[uf] || "senar/andamento-AC.html"); } };
  const itens = await senar.listar({ cliente });
  assert.equal(pedidos.length, 26, "todas as UFs menos o AM (senar_am)");
  assert.ok(!pedidos.some((u) => u.endsWith("-AM")));
  assert.equal(itens.length, 3 + 15 + 4, "GO 3, MS 15, AL 4; as outras UFs da fixture vazia não têm processo");
  const go = itens.find((i) => i.idExterno === "GO-PREGAO-ELETRONICO-032/2026");
  assert.deepEqual([go.orgao.uf, go.numero, go.ano, go.aberto], ["GO", "032", 2026, true]);
  assert.match(go.objeto, /SACOLA DE ALGODÃO CRU/);
  assert.match(go.linkEdital, /^https:\/\/sgcv2\.cna\.org\.br\/csigestao\/anexo\/downloadPublic\//);
  assert.equal(go.linkOficial, "https://transparencia.senar.org.br/?gestaoLicitacaoAndamento-GO");
  const semNumero = itens.filter((i) => i.idExterno.includes("-SN-"));
  assert.equal(semNumero.length, 2, "AL e MS têm uma dispensa 'SEM NÚMERO'");
  assert.ok(semNumero.every((i) => i.numero === null && /^[A-Z]{2}-DISPENSA-SN-[A-Za-z0-9]+\/2026$/.test(i.idExterno)));
  assert.equal(new Set(itens.map((i) => i.idExterno)).size, itens.length);
  assert.equal(paraLinha(senar.FONTE, { ...go, publicacao: "2026-11-30T00:00:00" }).chave, "fonte:senar:GO-PREGAO-ELETRONICO-032/2026");
});

test("Paradigma WBC (FIRJAN): CNPJ da unidade, situação fechada e janela de publicação", async () => {
  let pedido;
  const resp = lerJson("paradigma_wbc/firjan-andamento.json");
  const cliente = { json: async (url, opcoes) => { pedido = { url, opcoes }; return resp; } };
  const itens = await wbc.firjan.listar({ cliente, desdeIso: "2026-08-02" });
  assert.equal(pedido.url, "https://portaldecompras.firjan.com.br/Portal/WebService/Servicos.asmx/PesquisarProcessos");
  assert.equal(JSON.parse(pedido.opcoes.body).dtoProcesso.tmpTipoMuralVisao, 999);
  assert.ok(itens.every((i) => i.publicacao >= "2026-08-02"));
  assert.equal(itens.length, 7);
  const re = itens.find((i) => i.idExterno === "RE006272026");
  assert.deepEqual([re.aberto, re.orgao.cnpj, re.orgao.uf, re.orgao.nome], [true, "03848688006355", "RJ", "ISI QUÍMICA VERDE (FIRJAN)"]);
  assert.deepEqual([re.publicacao, re.encerramento], ["2026-11-30T12:06:00", "2026-12-04T11:00:00"]);
  const ss = itens.find((i) => i.idExterno === "SS 04102/2026");
  assert.deepEqual([ss.numero, ss.ano], ["4102", 2026]);
  assert.equal(itens.find((i) => i.idExterno === "SS 04055/2026").aberto, false, "suspenso não recebe proposta");
  // L3 (26/12): o botão abre o processo no mural, não a lista inteira; sem os códigos, o mural.
  assert.match(re.linkOficial, /^https:\/\/portaldecompras\.firjan\.com\.br\/Portal\/Mural\.aspx\?nCdModulo=\d+&nCdProcesso=\d+$/);
  assert.equal(wbc.itemDoProcesso({ sDsObjeto: "x" }, wbc.PORTAIS[1]).linkOficial, "https://portaldecompras.firjan.com.br/Portal/Mural.aspx");
  const linha = paraLinha(wbc.firjan.FONTE, re);
  assert.deepEqual([linha.chave, linha.uf, linha.dado.cnpjOrgao], ["fonte:firjan:RE006272026", "RJ", "03848688006355"]);
});

test("Paradigma WBC (FIESC): cotação 'Em análise' fica fechada; processo repetido no mural vira um só", async () => {
  const resp = lerJson("paradigma_wbc/fiesc-andamento.json");
  const itens = await wbc.fiesc.listar({ cliente: { json: async () => ({ d: [...resp.d, resp.d[resp.d.length - 1]] }) }, desdeIso: "2026-08-02" });
  assert.equal(itens.length, 5);
  assert.equal(itens.filter((i) => i.aberto).length, 3);
  assert.equal(itens.find((i) => i.idExterno === "0001-11/26").aberto, false);
  assert.deepEqual([itens[0].orgao.uf, itens[0].orgao.cnpj], ["SC", null]);
  await assert.rejects(wbc.fiesc.listar({ cliente: { json: async () => ({}) }, desdeIso: "2026-08-02" }), /FIESC: mural sem lista/);
});

test("Paradigma WBC (FINDES): chamamento público aberto, suspenso fechado, UF ES", async () => {
  const resp = lerJson("paradigma_wbc/findes-andamento.json");
  let url;
  const itens = await wbc.findes.listar({ cliente: { json: async (u) => { url = u; return resp; } }, desdeIso: "2026-08-02" });
  assert.equal(url, "https://portaldecompras.findes.org.br/Portal/WebService/Servicos.asmx/PesquisarProcessos");
  assert.ok(!itens.some((i) => i.idExterno === "CDE 2025000511"), "suspenso de 2025 fica fora da janela");
  const ch = itens.find((i) => i.idExterno === "CDE 2026002650");
  assert.deepEqual([ch.aberto, ch.orgao.uf, ch.numero, ch.ano], [true, "ES", "004", 2027], "Chamamento público recebe proposta; número e ano vêm do edital (CH004/2027)");
  assert.match(ch.linkOficial, /^https:\/\/portaldecompras\.findes\.org\.br\/Portal\/Mural\.aspx\?nCdModulo=\d+&nCdProcesso=\d+$/);
  assert.equal(paraLinha(wbc.findes.FONTE, ch).chave, "fonte:findes:CDE 2026002650");
});

test("Paradigma WBC: um adaptador por portal, ids estáveis e UFs distintas", () => {
  assert.deepEqual(wbc.PORTAIS.map((p) => p.id), ["fiemg", "firjan", "fiesc", "fieb", "sfiec", "fiems", "findes", "cetiqt"]);
  // O id entra na chave da linha (fonte:<id>:...): repetido, um portal apagaria as linhas do outro. A UF pode repetir
  // (FIRJAN e SENAI CETIQT no RJ).
  assert.equal(new Set(wbc.PORTAIS.map((p) => p.id)).size, wbc.PORTAIS.length);
  assert.equal(wbc.cetiqt.FONTE.nome, "SENAI CETIQT — Portal de Compras (SENAI/RJ)");
  assert.equal(wbc.fiemg.FONTE.nome, "FIEMG — Portal de Compras (SESI, SENAI, IEL/MG)");
  for (const p of wbc.PORTAIS) assert.equal(typeof wbc[p.id].listar, "function");
  assert.deepEqual(wbc.unidade("03.851.171/0001-12 - SESI SEDE"), { cnpj: "03851171000112", nome: "SESI SEDE" });
  assert.deepEqual(wbc.unidade("SESI/DRMG - SEDE"), { cnpj: null, nome: "SESI/DRMG - SEDE" });
});

// Ao vivo (TESTE_AO_VIVO=1): confere que cada portal ainda responde e quantos processos abertos traz hoje.
test("Ao vivo: SENAR e portais WBC respondem", { skip: process.env.TESTE_AO_VIVO !== "1" }, async () => {
  const { criarCliente } = require("./comum");
  const cliente = criarCliente();
  const desdeIso = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
  for (const ad of [senar, ...wbc.PORTAIS.map((p) => wbc[p.id])]) {
    const itens = await ad.listar({ cliente, desdeIso });
    assert.ok(Array.isArray(itens), ad.FONTE.id);
  }
});

test("SENAR: data da sessão nos formatos das regionais; a primeira que aparece vale", () => {
  assert.equal(senar.sessaoDoEdital("I - Fim do acolhimento de propostas: 30/11/2026; II - Início da sessão de disputa de preços: 07/12/2026 às 10:00 hs."), "2026-12-07T10:00:00");
  assert.equal(senar.sessaoDoEdital("Limite do acolhimento das propostas: 04\n/12/2026 às 09:00h Abertura das propostas: 04/12/2026 às 09:00h"), "2026-12-04T09:00:00");
  assert.equal(senar.sessaoDoEdital("CONCORRÊNCIA - PRESENCIAL DATA DE REALIZAÇÃO: 30/11/2026 às 9h Endereço"), "2026-11-30T00:00:00");
  assert.equal(senar.sessaoDoEdital("II - Abertura das propostas: 22/04/2026, às 08:00hs; III - Início da sessão de disputa de preços: 22/04/2026, às 13:30hs"), "2026-04-22T08:00:00");
  assert.equal(senar.sessaoDoEdital("Abertura: 10/12/2026 às 14h30"), "2026-12-10T14:30:00", "formato do AM continua");
  assert.equal(senar.sessaoDoEdital("Portaria nº 062/2025, de 14/11/2025"), null);
});
