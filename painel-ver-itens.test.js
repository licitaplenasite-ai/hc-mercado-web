// Dono, 27/12: "Ver itens" levava 1-2 s na primeira abertura; o ConLicitação abre na hora. Agora a lista vem de cache
// (memória + localStorage) e é pré-carregada com teto, sem varrer a lista inteira nem atrasar a fila do PNCP.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const inicio = html.indexOf("  const ITENS_PNCP_VALIDADE_MS");
const fim = html.indexOf("  // Só os cards que estão de fato na tela", inicio);
const AGORA = 1e12;

function montar({ resposta, fila = { ativos: 0, espera: [] } } = {}) {
  const guardado = new Map();
  const loja = new Map();
  const pedidos = [];
  const localStorage = {
    get length() { return loja.size; },
    key: (i) => [...loja.keys()][i] ?? null,
    getItem: (k) => (loja.has(k) ? loja.get(k) : null),
    setItem: (k, v) => loja.set(k, v),
    removeItem: (k) => loja.delete(k),
  };
  const ambiente = {
    localStorage,
    Date: { now: () => AGORA },
    idOportunidade: (r) => r.numeroControlePNCP,
    controlePncpDe: (r) => r.numeroControlePNCP,
    partesNumeroControleCliente: (c) => ({ cnpj: c, ano: 2026, sequencial: 1 }),
    jsonPncpGuardado: guardado,
    erroPncpPorUrl: new Map(),
    filaPncp: fila,
    jsonPncpCompartilhado: async (url) => { pedidos.push(url); guardado.set(url, {}); return typeof resposta === "function" ? resposta() : resposta; },
  };
  const corpo = `${html.slice(inicio, fim)}\nreturn { itensPncpGuardados, buscarItensPncp, preCarregarItensPncp, PRE_CARGA_ITENS_MAX, PRE_CARGA_TELA_MAX };`;
  const api = new Function(...Object.keys(ambiente), corpo)(...Object.values(ambiente));
  return { api, loja, pedidos, guardado };
}
const umItem = { erro: null, itens: [{ numero: 1 }] };

test("o trecho dos itens existe no painel", () => {
  assert.ok(inicio > 0 && fim > inicio);
});

test("a segunda abertura vem do cache, sem pedir de novo", async () => {
  const { api, pedidos } = montar({ resposta: umItem });
  const ed = { numeroControlePNCP: "A" };
  assert.deepEqual((await api.buscarItensPncp(ed)).itens, [{ numero: 1 }]);
  assert.deepEqual((await api.buscarItensPncp(ed)).itens, [{ numero: 1 }]);
  assert.equal(pedidos.length, 1);
});

test("edital sem itens fica na memória e não é pedido de novo", async () => {
  const { api, pedidos, loja } = montar({ resposta: { erro: null, itens: [] } });
  const ed = { numeroControlePNCP: "A" };
  await api.buscarItensPncp(ed);
  assert.deepEqual((await api.buscarItensPncp(ed)).itens, []);
  assert.equal(pedidos.length, 1);
  assert.equal(loja.size, 0);
});

test("cache local vencido (mais de 6 h) é ignorado", () => {
  const { api, loja } = montar();
  loja.set("itens-pncp-v2:A", JSON.stringify({ em: AGORA - 7 * 3600 * 1000, itens: [{ numero: 1 }] }));
  assert.equal(api.itensPncpGuardados({ numeroControlePNCP: "A" }), null);
});

test("antes de gravar, apaga listas vencidas e corrompidas e preserva o resto", async () => {
  const { api, loja } = montar({ resposta: umItem });
  loja.set("itens-pncp-v2:VELHO", JSON.stringify({ em: AGORA - 7 * 3600 * 1000, itens: [{ numero: 1 }] }));
  loja.set("itens-pncp-v2:QUEBRADO", "{nao-e-json");
  loja.set("itens-pncp-v2:NOVO", JSON.stringify({ em: AGORA - 1000, itens: [{ numero: 1 }] }));
  loja.set("sb-sessao", "x");
  await api.buscarItensPncp({ numeroControlePNCP: "A" });
  assert.deepEqual([...loja.keys()].sort(), ["itens-pncp-v2:A", "itens-pncp-v2:NOVO", "sb-sessao"]);
});

test("pré-carga não grava lista grande no localStorage", async () => {
  const grande = Array.from({ length: 151 }, (_, i) => ({ numero: i + 1 }));
  const { api, loja } = montar({ resposta: { erro: null, itens: grande } });
  await api.buscarItensPncp({ numeroControlePNCP: "A" }, true);
  assert.equal(loja.size, 0);
  assert.equal(api.itensPncpGuardados({ numeroControlePNCP: "A" }).length, 151);
});

test("falha do PNCP não fica guardada e devolve o motivo", async () => {
  const { api, loja, guardado } = montar({ resposta: { erro: "PNCP fora", itens: [] } });
  assert.deepEqual(await api.buscarItensPncp({ numeroControlePNCP: "A" }), { itens: null, erro: "PNCP fora" });
  assert.equal(guardado.size, 0);
  assert.equal(loja.size, 0);
});

test("pré-carga respeita o teto total e não repete o mesmo edital", () => {
  const { api, pedidos } = montar({ resposta: umItem });
  for (let i = 0; i < api.PRE_CARGA_ITENS_MAX + 10; i += 1) api.preCarregarItensPncp({ numeroControlePNCP: `E${i}` });
  api.preCarregarItensPncp({ numeroControlePNCP: "E0" });
  assert.equal(pedidos.length, api.PRE_CARGA_ITENS_MAX);
});

test("pré-carga pela tela para em 12; o hover continua", () => {
  const { api, pedidos } = montar({ resposta: umItem });
  for (let i = 0; i < 30; i += 1) api.preCarregarItensPncp({ numeroControlePNCP: `T${i}` }, "tela");
  assert.equal(api.PRE_CARGA_TELA_MAX, 12);
  assert.equal(pedidos.length, 12);
  api.preCarregarItensPncp({ numeroControlePNCP: "H1" });
  assert.equal(pedidos.length, 13);
});

test("fila do PNCP ocupada: pula a pré-carga e o próximo hover tenta de novo", () => {
  const fila = { ativos: 2, espera: [] };
  const { api, pedidos } = montar({ resposta: umItem, fila });
  api.preCarregarItensPncp({ numeroControlePNCP: "A" });
  fila.ativos = 1; fila.espera.push(() => {});
  api.preCarregarItensPncp({ numeroControlePNCP: "A" });
  assert.equal(pedidos.length, 0);
  fila.ativos = 0; fila.espera.length = 0;
  api.preCarregarItensPncp({ numeroControlePNCP: "A" });
  assert.equal(pedidos.length, 1);
});

test("o clique abre o painel antes de esperar a rede e mostra o motivo do 429", () => {
  const corpo = html.slice(html.indexOf("async function alternarVerItens("), html.indexOf("function ligarAcoesBoletim("));
  assert.ok(corpo.indexOf('painel.style.display = "block";\n    botao.innerHTML') < corpo.indexOf("await buscarItensPncp"));
  assert.doesNotMatch(corpo, /Carregando\.\.\."/);
  assert.match(corpo, /escapeHtml\(erro \|\|/);
});

test("lista nova desliga o observador anterior do mesmo alvo", () => {
  const corpo = html.slice(html.indexOf("function habilitarPreCargaItens("), html.indexOf("// Busca e alterna (mostra/esconde)"));
  assert.match(corpo, /observadoresItens\.get\(alvo\)\?\.disconnect\(\);/);
  // Regressão (revisor 27/12): a chave tem de ser o alvo estável passado pelo render, não o pai da lista (recriado a cada innerHTML).
  assert.doesNotMatch(corpo, /lista\.parentElement/);
  assert.match(html, /habilitarPreCargaItens\(listaEl, resultados, alvo\);/);
});
