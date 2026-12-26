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
  assert.deepEqual([item.idExterno, item.numero, item.ano, item.aberto, item.srp], ["533665", "54", 2026, true, true]);
  assert.deepEqual(item.orgao, { nome: "Prefeitura Municipal de Agudo", cnpj: null, uf: "RS", municipio: "Agudo" });
  assert.deepEqual([item.publicacao, item.encerramento], ["2026-12-23T11:07:00", "2027-02-11T08:59:00"]);
  assert.match(item.objeto, /^Constitui objeto da presente licitação/);
  const { chave, dado } = paraLinha(pcp.FONTE, item);
  assert.equal(chave, "fonte:pcp:533665");
  assert.equal(dado.link, CARTAO.link);
});

test("listar: só abre a página do processo novo; recusado volta fechado; triagem guardada evita reabrir", async () => {
  const paginas = { "533665": ler("processo-nao-envia-pncp.html"), "532691": ler("processo-envia-pncp.html") };
  const lista = `<p>2<!-- --> registros</p>
    <div data-slot="card"><span data-slot="badge" title="Recebendo Propostas"></span><a href="/processos/rs/prefeitura-municipal-de-agudo-217/rpe-54-2026-2026-533665">x</a></div>
    <div data-slot="card"><span data-slot="badge" title="Recebendo Propostas"></span><a href="/processos/sc/prefeitura-municipal-de-brusque-1691/cpmp-27-2026-2026-532691">x</a></div>`;
  const pedidos = [];
  const cliente = { texto: async (url) => { pedidos.push(url); return url.includes("?status=1") ? lista : paginas[url.split("-").pop()]; } };
  let guardada;
  const ctx = { cliente, hojeIso: "2026-12-26", triagem: {}, buscarLinhas: async () => [], salvar: (t) => { guardada = t; } };

  const itens = await pcp.listar(ctx);
  assert.equal(pedidos[0], "https://www.portaldecompraspublicas.com.br/processos?status=1&tipoData=2&dataInicial=2026-12-25&pagina=1");
  assert.equal(pedidos.length, 3);
  assert.deepEqual(itens.map((i) => [i.idExterno, i.aberto]).sort(), [["532691", false], ["533665", true]]);
  assert.equal(guardada["532691"].motivo, "envia-pncp");

  pedidos.length = 0;
  const deNovo = await pcp.listar({ ...ctx, triagem: guardada });
  assert.equal(pedidos.length, 1, "só a listagem: os dois já estão na triagem");
  assert.equal(deNovo.filter((i) => i.aberto).length, 1);
});

test("cruzamento com o PNCP: aceito que já está no PNCP do mesmo município vira recusado", async () => {
  const item = pcp.itemDoProcesso(pcp.lerProcesso(ler("processo-nao-envia-pncp.html")), CARTAO);
  const triagem = { 533665: { entra: true, item, visto: "2026-12-26" } };
  const buscas = [];
  await pcp.cruzarComPncp(triagem, "2026-12-26", async (uf, municipio) => { buscas.push(`${uf}|${municipio}`); return [{ municipio: "Agudo", numero: "54", ano: "2026", objeto: "Outro objeto qualquer de limpeza urbana" }]; });
  assert.deepEqual(buscas, ["RS|Agudo"]);
  assert.equal(triagem["533665"].entra, true, "mesmo número, objeto diferente: processos diferentes");

  await pcp.cruzarComPncp(triagem, "2026-12-26", async () => [{ municipio: "Agudo", numero: "54", ano: "2026", objeto: item.objeto }]);
  assert.deepEqual([triagem["533665"].entra, triagem["533665"].motivo], [false, "pncp"]);
});

test("poda: recusado sai depois de 7 dias sem aparecer; aceito sai quando o prazo vence", () => {
  const t = {
    a: { entra: false, visto: "2026-12-18" },
    b: { entra: false, visto: "2026-12-20" },
    c: { entra: true, item: { encerramento: "2026-12-25T10:00:00" } },
    d: { entra: true, item: { encerramento: "2027-01-05T10:00:00" } },
  };
  assert.deepEqual(Object.keys(pcp.podar(t, "2026-12-26")).sort(), ["b", "d"]);
});
