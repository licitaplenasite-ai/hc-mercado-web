// Regressão 26/12: registros antigos do blob `convenios` não tinham `numero` e o link "Publicação" caía na
// tela de pesquisa do Portal. O robô completa o número pelo id (/convenios/id) sem quebrar os demais campos.
const test = require("node:test");
const assert = require("node:assert/strict");
const { completarNumeros } = require("./scripts/coletar_convenios");

function simularApi(respostas) {
  const chamadas = [];
  global.fetch = async (url) => {
    chamadas.push(url);
    const id = /[?&]id=([^&]+)/.exec(url)[1];
    const corpo = respostas[id];
    if (corpo === undefined) return { ok: false, status: 404, text: async () => "" };
    if (corpo === 500) return { ok: false, status: 500, text: async () => "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(corpo) };
  };
  return chamadas;
}

test("completa o número só de quem tem id e ainda não tem número", async () => {
  const chamadas = simularApi({ 11: { id: 11, dimConvenio: { numero: 945123 } } });
  const registros = [
    { id: 11, numeroProcesso: "473672023", convenente: "X" },
    { id: 22, numero: "111", numeroProcesso: "p" },
    { numeroProcesso: "sem id" },
  ];
  assert.equal(await completarNumeros(registros, 0), 1);
  assert.deepEqual(registros[0], { id: 11, numero: "945123", numeroProcesso: "473672023", convenente: "X" });
  assert.equal(registros[1].numero, "111");
  assert.equal(chamadas.length, 1);
  assert.match(chamadas[0], /\/api-de-dados\/convenios\/id\?id=11$/);
});

test("para depois de 3 falhas seguidas (API fora) sem apagar nada", async () => {
  const chamadas = simularApi({ 1: 500, 2: 500, 3: 500, 4: 500, 5: 500 });
  const registros = [1, 2, 3, 4, 5].map((id) => ({ id }));
  assert.equal(await completarNumeros(registros, 0), 0);
  assert.equal(chamadas.length, 3);
  assert.ok(registros.every((r) => !("numero" in r)));
});

test("resposta sem número marca tentado e não trava a fila nos mesmos registros", async () => {
  const chamadas = simularApi({ 1: { id: 1 }, 2: { id: 2, dimConvenio: {} }, 3: { id: 3 }, 4: { id: 4, dimConvenio: { numero: 77 } } });
  const registros = [1, 2, 3, 4].map((id) => ({ id }));
  assert.equal(await completarNumeros(registros, 0), 1);
  assert.equal(registros[3].numero, "77");
  assert.ok(registros.slice(0, 3).every((r) => typeof r.numeroTentadoEm === "string"));
  assert.equal(await completarNumeros(registros, 0), 0);
  assert.equal(chamadas.length, 4);
});

test("id que sumiu do Portal (404) vira tentado e não trava a fila", async () => {
  const chamadas = simularApi({ 4: { id: 4, dimConvenio: { numero: 88 } } });
  const registros = [1, 2, 3, 4].map((id) => ({ id }));
  assert.equal(await completarNumeros(registros, 0), 1);
  assert.equal(registros[3].numero, "88");
  assert.ok(registros.slice(0, 3).every((r) => typeof r.numeroTentadoEm === "string"));
  assert.equal(chamadas.length, 4);
});

// Regressão 26/12: de 30/09 a 26/12 o robô terminou verde com "0 pagina(s)". Agora isso derruba o job.
const { deveFalhar, diasUteis, paraIso } = require("./scripts/coletar_convenios");

test("falha alto quando a janela tem dia útil e nenhuma página veio", () => {
  assert.match(deveFalhar({ paginas: 0, diasUteisJanela: 32, respostasOk: 45, respostasFalha: 0 }), /0 pagina/);
  assert.match(deveFalhar({ paginas: 3, diasUteisJanela: 32, respostasOk: 0, respostasFalha: 3 }), /erro/);
  assert.equal(deveFalhar({ paginas: 0, diasUteisJanela: 1, respostasOk: 2, respostasFalha: 0 }), null);
  assert.equal(deveFalhar({ paginas: 12, diasUteisJanela: 32, respostasOk: 40, respostasFalha: 2 }), null);
});

test("conta só segunda a sexta e lê data BR ou ISO", () => {
  assert.equal(diasUteis(new Date(2026, 11, 19), new Date(2026, 11, 26)), 5); // sáb 19 a sáb 26
  assert.equal(diasUteis(new Date(2026, 11, 26), new Date(2026, 11, 27)), 0);
  assert.equal(paraIso("11/12/2026"), "2026-12-11");
  assert.equal(paraIso("2026-12-11"), "2026-12-11");
  assert.equal(paraIso("lixo"), null);
});

test("loga o status HTTP sem vazar o token", async () => {
  process.env.TRANSPARENCIA_TOKEN = "segredo-teste";
  const erros = [];
  const original = console.error;
  console.error = (m) => erros.push(String(m));
  global.fetch = async () => ({ ok: false, status: 403, text: async () => "" });
  try {
    await completarNumeros([{ id: 9 }], 0);
  } finally {
    console.error = original;
  }
  assert.ok(erros.some((m) => m.includes("HTTP 403")));
  assert.ok(erros.every((m) => !m.includes("segredo-teste")));
});

test("200 sem corpo em /convenios/id vira tentado e não para a fila", async () => {
  global.fetch = async (url) => {
    const id = /[?&]id=([^&]+)/.exec(url)[1];
    if (id === "9") return { ok: true, status: 200, text: async () => JSON.stringify({ id: 9, dimConvenio: { numero: 5 } }) };
    return { ok: true, status: 200, text: async () => "" };
  };
  const registros = [1, 2, 3, 9].map((id) => ({ id }));
  assert.equal(await completarNumeros(registros, 0), 1);
  assert.equal(registros[3].numero, "5");
  assert.ok(registros.slice(0, 3).every((r) => typeof r.numeroTentadoEm === "string"));
});

// Revisão 26/12 (run 52005440029: 1500 lidos = 100 páginas × 15, um dia no teto).
const { coletarDia, varrerJanela } = require("./scripts/coletar_convenios");

function pagina(n, prefixo) {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefixo}-${i}` }));
}

test("marca de tentativa vence em 7 dias; marca antiga permanente é refeita", async () => {
  const chamadas = simularApi({ 2: { id: 2, dimConvenio: { numero: 42 } } });
  const agora = Date.parse("2026-12-26T12:00:00Z");
  const registros = [
    { id: 1, numeroTentadoEm: "2026-12-22T12:00:00Z" }, // 4 dias: pula
    { id: 2, numeroTentadoEm: "2026-12-18T12:00:00Z" }, // 8 dias: tenta de novo
    { id: 3, numeroTentado: true }, // marca antiga sem data: tenta de novo
  ];
  assert.equal(await completarNumeros(registros, 0, agora), 1);
  assert.equal(chamadas.length, 2);
  assert.equal(registros[1].numero, "42");
  assert.ok(!("numeroTentadoEm" in registros[1]));
  assert.equal(registros[2].numeroTentado, undefined);
  assert.equal(registros[2].numeroTentadoEm, "2026-12-26T12:00:00.000Z");
});

test("página com menos de 15 encerra o dia; com 15 segue para a próxima", async () => {
  const urls = [];
  global.fetch = async (url) => {
    urls.push(url);
    const p = Number(/pagina=(\d+)/.exec(url)[1]);
    const corpo = p === 1 ? pagina(15, "a") : pagina(12, "b");
    return { ok: true, status: 200, text: async () => JSON.stringify(corpo) };
  };
  const r = await coletarDia("11/12/2026", 0);
  assert.equal(r.paginas, 2);
  assert.equal(r.itens.length, 27);
  assert.equal(urls.length, 2);
});

test("dia que bate no teto de 100 páginas é refeito pelas 27 UFs", async () => {
  const urls = [];
  global.fetch = async (url) => {
    urls.push(url);
    const uf = /&uf=([A-Z]{2})/.exec(url);
    const corpo = uf ? (uf[1] === "SP" ? pagina(15, "sp") : pagina(3, uf[1])) : pagina(15, "g");
    return { ok: true, status: 200, text: async () => JSON.stringify(corpo) };
  };
  const avisos = [];
  const original = console.warn;
  console.warn = (m) => avisos.push(String(m));
  try {
    const r = await coletarDia("11/12/2026", 0);
    assert.equal(r.noTeto, true);
    assert.deepEqual(r.ufsNoTeto, ["SP"]);
    assert.equal(urls.filter((u) => !u.includes("&uf=")).length, 100);
    assert.equal(new Set(urls.map((u) => (/&uf=([A-Z]{2})/.exec(u) || [])[1]).filter(Boolean)).size, 27);
    assert.equal(r.paginas, 100 + 100 + 26);
  } finally {
    console.warn = original;
  }
  assert.ok(avisos.some((m) => m.includes("refazendo por UF")));
});

test("varre de hoje para trás e um null pula só aquele dia", async () => {
  const dias = [];
  global.fetch = async (url) => {
    const dia = /dataInicial=([\d/]+)/.exec(url)[1];
    dias.push(dia);
    if (dia === "25/12/2026") return { ok: false, status: 500, text: async () => "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(pagina(2, dia)) };
  };
  const original = console.error;
  console.error = () => {};
  try {
    const r = await varrerJanela(new Date(2026, 11, 26), 3, 0);
    assert.deepEqual(dias, ["26/12/2026", "25/12/2026", "24/12/2026", "23/12/2026"]);
    assert.equal(r.paginas, 3);
    assert.equal(r.parcial, true);
    assert.deepEqual(r.diasComFalha, ["25/12/2026"]);
    assert.equal(r.diasVarridos, 4);
  } finally {
    console.error = original;
  }
});
