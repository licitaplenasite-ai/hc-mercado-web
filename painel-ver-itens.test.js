// Dono, 27/12: "Ver itens" levava 1-2 s na primeira abertura; o ConLicitação abre na hora. Agora a lista vem de cache
// (memória + localStorage) e é pré-carregada com teto, sem varrer a lista inteira.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const inicio = html.indexOf("  const ITENS_PNCP_VALIDADE_MS");
const fim = html.indexOf("  // Só os cards que estão de fato na tela", inicio);

function montar({ resposta, agora = 1e12 } = {}) {
  const guardado = new Map();
  const loja = new Map();
  const pedidos = [];
  const ambiente = {
    localStorage: { getItem: (k) => (loja.has(k) ? loja.get(k) : null), setItem: (k, v) => loja.set(k, v) },
    Date: { now: () => agora },
    idOportunidade: (r) => r.numeroControlePNCP,
    controlePncpDe: (r) => r.numeroControlePNCP,
    partesNumeroControleCliente: (c) => ({ cnpj: c, ano: 2026, sequencial: 1 }),
    jsonPncpGuardado: guardado,
    jsonPncpCompartilhado: async (url) => { pedidos.push(url); guardado.set(url, {}); return typeof resposta === "function" ? resposta() : resposta; },
  };
  const corpo = `${html.slice(inicio, fim)}\nreturn { itensPncpGuardados, buscarItensPncp, preCarregarItensPncp, PRE_CARGA_ITENS_MAX };`;
  const api = new Function(...Object.keys(ambiente), corpo)(...Object.values(ambiente));
  return { api, loja, pedidos, guardado };
}

test("o trecho dos itens existe no painel", () => {
  assert.ok(inicio > 0 && fim > inicio);
});

test("a segunda abertura vem do localStorage, sem pedir de novo", async () => {
  const { api, pedidos } = montar({ resposta: { erro: null, itens: [{ numero: 1 }] } });
  const ed = { numeroControlePNCP: "A" };
  assert.deepEqual(await api.buscarItensPncp(ed), [{ numero: 1 }]);
  assert.deepEqual(await api.buscarItensPncp(ed), [{ numero: 1 }]);
  assert.equal(pedidos.length, 1);
});

test("cache local vencido (mais de 6 h) é ignorado", () => {
  const { api, loja } = montar();
  loja.set("itens-pncp-v2:A", JSON.stringify({ em: 1e12 - 7 * 3600 * 1000, itens: [{ numero: 1 }] }));
  assert.equal(api.itensPncpGuardados({ numeroControlePNCP: "A" }), null);
});

test("falha do PNCP não fica guardada nem vira lista vazia", async () => {
  const { api, loja, guardado } = montar({ resposta: { erro: "PNCP fora", itens: [] } });
  assert.equal(await api.buscarItensPncp({ numeroControlePNCP: "A" }), null);
  assert.equal(guardado.size, 0);
  assert.equal(loja.size, 0);
});

test("pré-carga respeita o teto e não repete o mesmo edital", () => {
  const { api, pedidos } = montar({ resposta: { erro: null, itens: [{ numero: 1 }] } });
  for (let i = 0; i < api.PRE_CARGA_ITENS_MAX + 10; i += 1) api.preCarregarItensPncp({ numeroControlePNCP: `E${i}` });
  api.preCarregarItensPncp({ numeroControlePNCP: "E0" });
  assert.equal(pedidos.length, api.PRE_CARGA_ITENS_MAX);
});

test("o clique abre o painel antes de esperar a rede", () => {
  const corpo = html.slice(html.indexOf("async function alternarVerItens("), html.indexOf("function ligarAcoesBoletim("));
  assert.ok(corpo.indexOf('painel.style.display = "block";\n    botao.innerHTML') < corpo.indexOf("await buscarItensPncp"));
  assert.doesNotMatch(corpo, /Carregando\.\.\."/);
});
