const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pcp = require("./pcp");
const { paraLinha } = require("./comum");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "pcp");
const ler = (n) => fs.readFileSync(path.join(FIX, n), "utf8");
const CARTAO = { id: "533665", uf: "RS", link: "https://www.portaldecompraspublicas.com.br/processos/rs/prefeitura-municipal-de-agudo-217/rpe-54-2026-2026-533665" };

test("listagem: id, UF, link https e situação de cada cartão; página sem nada nem contador é estrutura mudada", () => {
  const cartoes = pcp.lerListagem(ler("lista.html"));
  assert.equal(cartoes.length, 12);
  for (const c of cartoes) {
    assert.match(c.link, /^https:\/\/www\.portaldecompraspublicas\.com\.br\/processos\/[a-z]{2}\/.+-\d+$/);
    assert.ok(c.link.endsWith(`-${c.id}`));
    assert.match(c.uf, /^[A-Z]{2}$/);
  }
  assert.ok(cartoes.every((c) => /Recebendo Propostas|Aguardando/i.test(c.situacao)));
  assert.equal(pcp.lerListagem("<html></html>"), null);
  assert.deepEqual(pcp.lerListagem('<p class="x">0<!-- --> registros</p>'), []);
});

test("processo: lê o objeto process do Next e o aviso de que o portal não envia ao PNCP", () => {
  const nao = pcp.lerProcesso(ler("processo-nao-envia-pncp.html"));
  assert.equal(nao.naoEnviaPncp, true);
  assert.equal(nao.processo.codigoLicitacao, 533665);
  assert.equal(pcp.lerProcesso(ler("processo-envia-pncp.html")).naoEnviaPncp, false);
  assert.equal(pcp.lerProcesso("<html></html>"), null);
});

test("triagem: entra o que o portal não manda ao PNCP e o que é fora da Lei 14.133; o resto fica de fora", () => {
  assert.equal(pcp.entra(pcp.lerProcesso(ler("processo-nao-envia-pncp.html"))), true);
  assert.equal(pcp.entra(pcp.lerProcesso(ler("processo-lei-11947.html"))), true, "chamada pública da agricultura familiar (Lei 11.947)");
  assert.equal(pcp.entra(pcp.lerProcesso(ler("processo-envia-pncp.html"))), false, "Lei 14.133 enviada pelo portal: já vem do PNCP");
});

test("item normalizado: órgão, número/ano, datas do PNCP, link https e linha da tabela", () => {
  const item = pcp.itemDoProcesso(pcp.lerProcesso(ler("processo-nao-envia-pncp.html")), CARTAO);
  assert.deepEqual([item.idExterno, item.numero, item.ano, item.aberto, item.srp, item.modalidade], ["533665", "54", 2026, true, true, "Pregão para Registro de Preços"]);
  assert.deepEqual(item.orgao, { nome: "Prefeitura Municipal de Agudo", cnpj: null, uf: "RS", municipio: "Agudo" });
  assert.deepEqual([item.publicacao, item.encerramento], ["2026-12-23T11:07:00", "2027-02-11T08:59:00"]);
  assert.match(item.objeto, /^Constitui objeto da presente licitação/);
  const { chave, dado } = paraLinha(pcp.FONTE, item);
  assert.equal(chave, "fonte:pcp:533665");
  assert.equal(dado.link, CARTAO.link);
});

const cartao = (id, uf = "rs") => `<div data-slot="card"><span data-slot="badge" title="Recebendo Propostas"></span><a href="/processos/${uf}/prefeitura-x-1/rpe-1-2026-2026-${id}">x</a></div>`;
const clienteFalso = (lista, paginas, pedidos = []) => ({ texto: async (url) => { pedidos.push(url); return url.includes("?status=1") ? lista(url) : paginas[url.split("-").pop()] ?? "<html></html>"; } });

test("listar: um dia por vez; só abre a página do processo novo; recusado volta fechado; triagem evita reabrir", async () => {
  const paginas = { 533665: ler("processo-nao-envia-pncp.html"), 532691: ler("processo-envia-pncp.html") };
  const lista = (url) => (url.includes("dataInicial=2026-12-26") ? `<p>2<!-- --> registros</p>${cartao("533665")}${cartao("532691", "sc")}` : "<p>0<!-- --> registros</p>");
  const pedidos = [];
  let guardada;
  const ctx = { cliente: clienteFalso(lista, paginas, pedidos), hojeIso: "2026-12-26", triagem: {}, buscarLinhas: async () => [], salvar: (t) => { guardada = t; }, pausaMs: 0 };

  const itens = await pcp.listar(ctx);
  assert.deepEqual(pedidos.slice(0, 2), [
    "https://www.portaldecompraspublicas.com.br/processos?status=1&tipoData=2&dataInicial=2026-12-25&dataFinal=2026-12-25&pagina=1",
    "https://www.portaldecompraspublicas.com.br/processos?status=1&tipoData=2&dataInicial=2026-12-26&dataFinal=2026-12-26&pagina=1",
  ]);
  assert.equal(pedidos.length, 4);
  assert.deepEqual(itens.map((i) => [i.idExterno, i.aberto]).sort(), [["532691", false], ["533665", true]]);
  assert.equal(guardada["532691"].motivo, "envia-pncp");

  pedidos.length = 0;
  const deNovo = await pcp.listar({ ...ctx, triagem: guardada });
  assert.equal(pedidos.length, 2, "só as listagens: os dois já estão na triagem");
  assert.equal(deNovo.filter((i) => i.aberto).length, 1);
});

test("listar: lê todas as páginas do dia, mesmo passando de 15 (a lista vem pela abertura, o prazo curto fica no fim)", async () => {
  const lista = (url) => {
    if (!url.includes("2026-12-26")) return "<p>0<!-- --> registros</p>";
    const pagina = Number(/pagina=(\d+)/.exec(url)[1]);
    const n = pagina < 20 ? 12 : 5;
    return `<p>233<!-- --> registros</p>${Array.from({ length: n }, (_, k) => cartao(String(600000 + pagina * 100 + k))).join("")}`;
  };
  const pedidos = [];
  const triagem = {};
  await pcp.listar({ cliente: clienteFalso(lista, {}, pedidos), hojeIso: "2026-12-26", triagem, salvar: () => {}, pausaMs: 0 }).catch(() => {});
  assert.equal(pedidos.filter((u) => u.includes("2026-12-26")).length, 20);
  assert.ok(pedidos.some((u) => u.endsWith("-602004")), "abriu processo da última página");
});

test("listar: página de processo sem dados tenta 2 vezes e desiste; todas sem dados é estrutura mudada (erro)", async () => {
  const lista = (url) => (url.includes("2026-12-26") ? `<p>1<!-- --> registros</p>${cartao("700001")}` : "<p>0<!-- --> registros</p>");
  const triagem = {};
  const ctx = { cliente: clienteFalso(lista, {}), hojeIso: "2026-12-26", salvar: () => {}, pausaMs: 0 };
  await assert.rejects(pcp.listar({ ...ctx, triagem }), /nenhuma das 1 páginas/);
  let guardada;
  await assert.rejects(pcp.listar({ ...ctx, triagem: { 700001: { semDados: 1, visto: "2026-12-26" } }, salvar: (t) => { guardada = t; } }));
  assert.equal(guardada["700001"].motivo, "sem-dados");
  const pedidos = [];
  await pcp.listar({ ...ctx, cliente: clienteFalso(lista, {}, pedidos), triagem: guardada });
  assert.equal(pedidos.length, 2, "desistiu: não reabre a página");
});

test("listar: 150 decisões em 2 dias e nenhuma aceita acusa erro (aviso do PNCP mudou?); com 1 aceita, não", async () => {
  const lista = () => "<p>0<!-- --> registros</p>";
  const recusados = Object.fromEntries(Array.from({ length: 150 }, (_, k) => [String(800000 + k), { entra: false, motivo: "envia-pncp", visto: "2026-12-26", em: "2026-12-25" }]));
  const ctx = { cliente: clienteFalso(lista, {}), hojeIso: "2026-12-26", salvar: () => {}, pausaMs: 0 };
  await assert.rejects(pcp.listar({ ...ctx, triagem: { ...recusados } }), /nenhum aceito/);
  const item = pcp.itemDoProcesso(pcp.lerProcesso(ler("processo-nao-envia-pncp.html")), CARTAO);
  const itens = await pcp.listar({ ...ctx, triagem: { ...recusados, 533665: { entra: true, item, visto: "2026-12-26", em: "2026-12-26" } } });
  assert.equal(itens.length, 151);
});

test("processo: chave dentro de texto não confunde o fim do objeto", () => {
  const texto = '{"a":"tem } e { aqui","b":{"c":"\\"}"}} resto';
  assert.equal(texto.slice(0, pcp.fimDoObjeto(texto, 0) + 1), '{"a":"tem } e { aqui","b":{"c":"\\"}"}}');
});

test("cruzamento com o PNCP: aceito que já está no PNCP do mesmo município e família vira recusado", async () => {
  const item = pcp.itemDoProcesso(pcp.lerProcesso(ler("processo-nao-envia-pncp.html")), CARTAO);
  const triagem = { 533665: { entra: true, item, visto: "2026-12-26" } };
  const buscas = [];
  await pcp.cruzarComPncp(triagem, "2026-12-26", async (uf, municipio) => { buscas.push(`${uf}|${municipio}`); return [{ municipio: "Agudo", numero: "54", ano: "2026", objeto: "Outro objeto qualquer de limpeza urbana", modalidade: "Pregão - Eletrônico" }]; });
  assert.deepEqual(buscas, ["RS|Agudo"]);
  assert.equal(triagem["533665"].entra, true, "mesmo número, objeto diferente: processos diferentes");

  await pcp.cruzarComPncp(triagem, "2026-12-26", async () => [{ municipio: "Agudo", numero: "54", ano: "2026", objeto: item.objeto, modalidade: "Chamada pública" }]);
  assert.equal(triagem["533665"].entra, true, "família diferente (pregão x chamada): não esconde");

  await pcp.cruzarComPncp(triagem, "2026-12-26", async () => { throw new Error("statement timeout"); });
  assert.equal(triagem["533665"].entra, true, "falha no banco: cruza na próxima rodada");

  await pcp.cruzarComPncp(triagem, "2026-12-26", async () => [{ municipio: "Agudo", numero: "54", ano: "2026", objeto: item.objeto, modalidade: "Pregão - Eletrônico" }]);
  assert.deepEqual([triagem["533665"].entra, triagem["533665"].motivo], [false, "pncp"]);
});

test("poda: recusado sai depois de 7 dias sem aparecer; aceito sai quando o prazo vence", () => {
  const t = {
    a: { entra: false, visto: "2026-12-18" },
    b: { entra: false, visto: "2026-12-20" },
    c: { entra: true, item: { encerramento: "2026-12-25T10:00:00" } },
    d: { entra: true, item: { encerramento: "2027-01-05T10:00:00" } },
    e: { entra: true, item: {}, visto: "2026-12-01" },
    f: { entra: true, item: {}, visto: "2026-11-20" },
  };
  assert.deepEqual(Object.keys(pcp.podar(t, "2026-12-26")).sort(), ["b", "d", "e"], "sem prazo: 30 dias depois de visto");
});

test("PCP: página 2 vazia (12 exatos na 1ª) é fim do dia; página 1 sem cartões nem contador é estrutura mudada", async () => {
  const doze = Array.from({ length: 12 }, (_, i) => cartao(String(100 + i))).join("");
  const pedir = async (url) => (/pagina=1$/.test(url) ? doze : "<html>nada</html>");
  const cartoes = await pcp.lerCartoes(pedir, "2026-12-26", () => Infinity);
  assert.equal(cartoes.size, 12);
  await assert.rejects(pcp.lerCartoes(async () => "<html>nada</html>", "2026-12-26", () => Infinity), /estrutura mudou/);
});

test("PCP: ontem e hoje sem publicação (feriado e fim de semana) volta dia a dia até o último dia com cartões", async () => {
  const pedidos = [];
  const pedir = async (url) => {
    pedidos.push(/dataInicial=([\d-]+)/.exec(url)[1]);
    return url.includes("dataInicial=2026-12-24") ? cartao("700") : "<p>0<!-- --> registros</p>";
  };
  const cartoes = await pcp.lerCartoes(pedir, "2026-12-26", () => Infinity);
  assert.deepEqual([...cartoes.keys()], ["700"]);
  assert.deepEqual(pedidos, ["2026-12-25", "2026-12-26", "2026-12-24"], "para no primeiro dia com publicação");
  const nenhum = [];
  await pcp.lerCartoes(async (url) => { nenhum.push(url); return "<p>0<!-- --> registros</p>"; }, "2026-12-26", () => Infinity);
  assert.equal(nenhum.length, 6, "no máximo 5 dias para trás");
});
