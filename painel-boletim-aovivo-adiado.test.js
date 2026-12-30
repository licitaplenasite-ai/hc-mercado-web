// Lentidão 29/12: abrir o painel com a base do robô atrasada disparava 80+ buscas ao PNCP já no Dashboard.
// A busca automática agora só roda com o Boletim à vista, depois do load e com o navegador ocioso, 3 por vez, 1x por sessão.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const ini = html.indexOf("  let bolAoVivoPendente = false;");
const fim = html.indexOf("  async function gerarBoletim(", ini);
assert.ok(ini > 0 && fim > ini, "agendamento da busca ao vivo do boletim sumiu");

function montar({ visivel = false, carregada = true, marca = null } = {}) {
  const chamadas = [], ociosas = [], aoCarregar = [];
  const estado = { visivel };
  const ctx = {
    document: { readyState: carregada ? "complete" : "loading", getElementById: () => ({ classList: { contains: () => estado.visivel } }) },
    window: { requestIdleCallback: (fn) => ociosas.push(fn), addEventListener: (t, fn) => aoCarregar.push(fn) },
    BOL_FRESCOR_MS: 6 * 60 * 60 * 1000,
    sessionStorage: { getItem: () => marca },
    gerarBoletim: (op) => chamadas.push(op),
  };
  vm.runInNewContext(`${html.slice(ini, fim)}\nthis.agendar = agendarBoletimAoVivo; this.pender = () => { bolAoVivoPendente = true; }; this.jaBuscou = jaBuscouAoVivoNaSessao;`, ctx);
  return { ctx, chamadas, ociosas, aoCarregar, estado };
}

test("com o Dashboard à vista nada é buscado; abrir o Boletim agenda para o ocioso", () => {
  const { ctx, chamadas, ociosas, estado } = montar({ visivel: false });
  ctx.pender();
  ctx.agendar();
  assert.equal(ociosas.length, 0);
  estado.visivel = true;
  ctx.agendar();
  assert.equal(chamadas.length, 0, "não busca no mesmo instante do clique");
  ociosas.shift()();
  assert.equal(JSON.stringify(chamadas), JSON.stringify([{ aoVivoAdiado: true }]));
  ctx.agendar();
  assert.equal(ociosas.length, 0, "uma vez só");
});

test("página ainda carregando: espera o load", () => {
  const { ctx, ociosas, aoCarregar } = montar({ visivel: true, carregada: false });
  ctx.pender();
  ctx.agendar();
  assert.equal(ociosas.length, 0);
  aoCarregar.shift()();
  assert.equal(ociosas.length, 1);
});

test("saiu do Boletim antes do ocioso: fica pendente para a próxima abertura", () => {
  const { ctx, chamadas, ociosas, estado } = montar({ visivel: true });
  ctx.pender();
  ctx.agendar();
  estado.visivel = false;
  ociosas.shift()();
  assert.equal(chamadas.length, 0);
  estado.visivel = true;
  ctx.agendar();
  ociosas.shift()();
  assert.equal(chamadas.length, 1);
});

test("marca de sessão vale 6 h, só é gravada depois de busca que deu certo, e limite de 3 pedidos", () => {
  assert.equal(montar({ marca: String(Date.now() - 60000) }).ctx.jaBuscou("x"), true);
  assert.equal(montar({ marca: String(Date.now() - 7 * 36e5) }).ctx.jaBuscou("x"), false, "aba aberta de um dia para o outro volta a buscar");
  assert.equal(montar({ marca: "1" }).ctx.jaBuscou("x"), false, "marca antiga sem hora não trava");
  assert.equal(montar({ marca: null }).ctx.jaBuscou("x"), false);
  const busca = html.indexOf("const resp = await buscarOportunidadesAbertas(ufs, palavras, 4,");
  const grava = html.indexOf("sessionStorage.setItem(chaveAoVivoSessao(chaveEdicao)");
  assert.ok(busca > 0 && grava > busca, "a marca só é gravada depois da busca");
  assert.equal(html.indexOf("sessionStorage.setItem(chaveAoVivoSessao("), grava, "um ponto só grava a marca");
  assert.match(html.slice(busca, grava + 80), /if \(obsoleta\(\)\) return;\n[^\n]*\n\s*if \(!resp\.falhaConexao\) \{ try \{ sessionStorage\.setItem\(chaveAoVivoSessao\(chaveEdicao\), String\(Date\.now\(\)\)\)/);
  assert.match(html, /buscarOportunidadesAbertas\(ufs, palavras, 4, \{ signal: sinal, simultaneos: atualizarAoVivo \? undefined : 3 \}\)/);
  assert.match(html, /if \(!precisa \|\| !aoVivoAdiado \|\| jaBuscouAoVivoNaSessao\(chaveEdicao\)\)/);
});
