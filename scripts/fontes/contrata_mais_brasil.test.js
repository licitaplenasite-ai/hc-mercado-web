const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cmb = require("./contrata_mais_brasil");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "contrata_mais_brasil");
const ler = (n) => fs.readFileSync(path.join(FIX, n), "utf8");

test("cartões de serviço: título, órgão, cidade/UF, resumo sem o cabeçalho, prazo e link", () => {
  const cs = cmb.cartoes(ler("lista-pagina1.html"));
  assert.equal(cs.length, 6);
  const alarme = cs.find((c) => c.link.endsWith("/oportunidades/21606"));
  assert.deepEqual([alarme.orgao, alarme.municipio, alarme.uf, alarme.limite], ["MSC-PREFEITURA MUNICIPAL DE ITAPOÁ", "Itapoá", "SC", "2026-12-31T13:28:32"]);
  assert.match(alarme.resumo, /^FORNECIMENTO E INSTALAÇÃO DE SISTEMA DE ALARME/);
  assert.match(alarme.resumo, /…$/);
  const evento = cs.find((c) => c.link.includes("/eventos/"));
  assert.equal(cmb.idDoLink(evento.link), "E-988");
  assert.match(evento.resumo, /^Contratação de profissional/, "tira 'OBJETO DA CONTRATAÇÃO' do começo");
  assert.equal(cmb.cartoes("<html></html>"), null);
});

test("cartões de alimentos: órgão vem do avatar e o id é da numeração de alimentos", () => {
  const [c] = cmb.cartoes(ler("lista-alimentos.html"));
  assert.equal(c.orgao, "INST.FED.DE EDUC., CIENC. E TEC. CATARINENSE");
  assert.equal(c.uf, "");
  assert.equal(cmb.idDoLink(c.link), "A-1785");
  assert.equal(c.limite, "2026-12-28T23:59:59");
});

test("detalhe: descrição completa e 'só MEI' no serviço; cidade/UF nos alimentos", () => {
  const s = cmb.lerDetalhe(ler("demanda-servico.html"));
  assert.match(s.descricao, /AMT 8000 PRO Intelbras/);
  assert.equal(s.soMei, true);
  const a = cmb.lerDetalhe(ler("demanda-alimentos.html"));
  assert.deepEqual([a.municipio, a.uf, a.soMei], ["Abelardo Luz", "SC", false]);
});

test("listar: busca dia a dia (o dia vira a publicação), depois o resto sem data; sem repetir id", async () => {
  const urls = [];
  const cliente = { texto: async (url) => { urls.push(url); return url.includes("abertura_inicio=2026-12-26&") && !url.includes("page=") ? ler("lista-pagina1.html") : '<div id="lista-oportunidades"></div>'; } };
  const itens = await cmb.listar({ cliente, desdeIso: "2026-08-28", hoje: "2026-12-26", esperaMs: 0 });
  assert.equal(itens.length, 6);
  assert.ok(itens.every((i) => i.publicacao === "2026-12-26T00:00:00" && i.aberto));
  assert.ok(urls.some((u) => u.includes("page=2")), "segue a paginação quando há página seguinte");
  assert.ok(urls.at(-1).includes("abertura_inicio=2026-08-28&abertura_fim=2026-12-05"), "última busca cobre o resto da janela");
  const linha = paraLinha(cmb.FONTE, itens.find((i) => i.idExterno === "S-21606"));
  assert.equal(linha.chave, "fonte:contrata_mais_brasil:S-21606");
  assert.equal(linha.uf, "SC");
  assert.equal(linha.encerramento, "2026-12-31");
  assert.equal(linha.dado.link, "https://contratamaisbrasil.sistema.gov.br/oportunidades/21606");
});

test("listar: estrutura mudada lança erro; sem tempo devolve só o que leu", async () => {
  await assert.rejects(cmb.listar({ cliente: { texto: async () => "<html></html>" }, desdeIso: "2026-08-28", esperaMs: 0 }), /estrutura mudou/);
  const itens = await cmb.listar({ cliente: { texto: async () => { throw new Error("não devia pedir"); } }, desdeIso: "2026-08-28", esperaMs: 0, tempoRestanteMs: () => 1000 });
  assert.deepEqual(itens, []);
});

test("detalhe completa objeto e UF sem mudar id nem versão", async () => {
  const [c] = cmb.cartoes(ler("lista-alimentos.html"));
  const item = cmb.itemDoCartao(c, "2026-12-20");
  const novo = await cmb.detalhe(item, { cliente: { texto: async () => ler("demanda-alimentos.html") }, esperaMs: 0 });
  assert.deepEqual([novo.orgao.uf, novo.orgao.municipio, novo.idExterno, novo.versao], ["SC", "Abelardo Luz", item.idExterno, item.versao]);
  const serv = cmb.itemDoCartao(cmb.cartoes(ler("lista-pagina1.html")).find((x) => x.link.endsWith("/21606")), null);
  const d = await cmb.detalhe(serv, { cliente: { texto: async () => ler("demanda-servico.html") }, esperaMs: 0 });
  assert.match(d.objeto, /^INSTALADOR\(A\).* — FORNECIMENTO E INSTALAÇÃO[\s\S]*\(só MEI\)$/);
});
