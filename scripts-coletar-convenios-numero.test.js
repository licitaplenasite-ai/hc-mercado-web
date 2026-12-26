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


// 26/12: a "data de referência" da API é a data de CARGA (run 52007160492: cadastro inteiro em 11/12).
// O robô passou a ler o ZIP diário da CGU e filtrar pela DATA PUBLICAÇÃO.
const AdmZip = require("adm-zip");
const { Buffer } = require("node:buffer");
const { deveFalhar, paraIso, lerConvenios, csvConveniosDoZip, blocosDeLinhas, fundirEPodar, baixarUltimoZip } = require("./scripts/coletar_convenios");

const CAB = ["NÚMERO CONVÊNIO", "UF", "CÓDIGO SIAFI MUNICÍPIO", "NOME MUNICÍPIO", "SITUAÇÃO CONVÊNIO", "NÚMERO ORIGINAL", "NÚMERO PROCESSO DO CONVÊNIO", "OBJETO DO CONVÊNIO", "CÓDIGO ÓRGÃO SUPERIOR", "NOME ÓRGÃO SUPERIOR", "CÓDIGO ÓRGÃO CONCEDENTE", "NOME ÓRGÃO CONCEDENTE", "CÓDIGO UG CONCEDENTE", "NOME UG CONCEDENTE", "CÓDIGO CONVENENTE", "TIPO CONVENENTE", "NOME CONVENENTE", "TIPO ENTE CONVENENTE", "TIPO INSTRUMENTO", "VALOR CONVÊNIO", "VALOR LIBERADO", "DATA PUBLICAÇÃO", "DATA INÍCIO VIGÊNCIA", "DATA FINAL VIGÊNCIA", "VALOR CONTRAPARTIDA", "DATA ÚLTIMA LIBERAÇÃO", "VALOR ÚLTIMA LIBERAÇÃO"];
function linha(numero, publicacao, objeto = "OBRA DE PAVIMENTAÇÃO") {
  const v = Object.fromEntries(CAB.map((c) => [c, ""]));
  Object.assign(v, { "NÚMERO CONVÊNIO": numero, UF: "AM", "NOME MUNICÍPIO": "MANAUS", "SITUAÇÃO CONVÊNIO": "EM EXECUÇÃO", "OBJETO DO CONVÊNIO": objeto, "NOME ÓRGÃO CONCEDENTE": "Ministério das Cidades", "NOME CONVENENTE": "MUNICIPIO DE MANAUS", "TIPO INSTRUMENTO": "CONVENIO", "VALOR CONVÊNIO": "1.200.000,50", "VALOR LIBERADO": "300000,00", "DATA PUBLICAÇÃO": publicacao, "DATA INÍCIO VIGÊNCIA": "01/11/2026" });
  return CAB.map((c) => `"${String(v[c]).replaceAll('"', '""')}"`).join(";");
}
function csvLatin1(linhas) {
  return Buffer.from([CAB.map((c) => `"${c}"`).join(";"), ...linhas].join("\r\n") + "\r\n", "latin1");
}

test("lê só convênios publicados na janela, com acento (Windows-1252) e valor BR", () => {
  const csv = csvLatin1([linha("900001", "05/12/2026"), linha("900002", "26/10/2026"), linha("900003", "12/1996"), linha("900004", "27/10/2026", 'TEXTO COM ; E "ASPAS"')]);
  const { registros, total, invalidas } = lerConvenios(csv, "2026-10-27");
  assert.equal(total, 4);
  assert.equal(invalidas, 0);
  assert.deepEqual(registros.map((r) => r.numero), ["900001", "900004"]);
  assert.equal(registros[0].valor, 1200000.5);
  assert.equal(registros[0].situacao, "EM EXECUÇÃO");
  assert.equal(registros[0].dataPublicacao, "2026-12-05");
  assert.equal(registros[1].objeto, 'TEXTO COM ; E "ASPAS"');
});

test("blocos cortam no fim de linha: CSV grande lido em pedaços dá o mesmo resultado", () => {
  const csv = csvLatin1(Array.from({ length: 50 }, (_, i) => linha(String(800000 + i), "01/12/2026")));
  const blocos = [...blocosDeLinhas(csv, 100)];
  assert.ok(blocos.length > 10);
  assert.ok(blocos.slice(0, -1).every((b) => b[b.length - 1] === 0x0a));
  assert.equal(Buffer.concat(blocos).length, csv.length);
});

test("ZIP com dois CSV: usa o *_Convenios.csv; layout mudado falha alto", () => {
  const zip = new AdmZip();
  zip.addFile("20261211_Convenios_OrdensBancarias.csv", Buffer.from("x"));
  zip.addFile("20261211_Convenios.csv", csvLatin1([linha("1", "01/12/2026")]));
  assert.equal(lerConvenios(csvConveniosDoZip(zip.toBuffer()), "2026-11-01").registros.length, 1);
  assert.throws(() => lerConvenios(Buffer.from('"OUTRA"\r\n"1"\r\n'), "2026-11-01"), /layout/);
  assert.throws(() => csvConveniosDoZip(Buffer.from("<html>")), /nao e ZIP/);
});

test("poda pela data de publicação; sem data sai; mesmo número do ZIP e da API vira um só", () => {
  const hoje = new Date("2026-12-26T12:00:00Z");
  const existentes = [
    { id: 1, numero: "777", dataPublicacao: "2026-11-30", numeroTentadoEm: "x" },
    { id: 2, dataPublicacao: null }, // carga de 11/12 pela API, sem publicação
    { id: 3, numero: "555", dataPublicacao: "1996-03-28" }, // cadastro antigo
    { id: 4, numero: "444", dataPublicacao: "2025-01-10" },
  ];
  const novos = [{ id: null, numero: "777", dataPublicacao: "2026-11-30", objeto: "novo" }, { id: null, numero: "888", dataPublicacao: "2026-12-01" }];
  const { registros, podados } = fundirEPodar(existentes, novos, hoje, 730);
  assert.deepEqual(registros.map((r) => r.numero).sort(), ["444", "777", "888"]);
  assert.equal(podados, 2);
  const r777 = registros.find((r) => r.numero === "777");
  assert.equal(r777.id, 1);
  assert.equal(r777.objeto, "novo");
});

test("procura o ZIP de hoje para trás e usa o primeiro que existe", async () => {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    if (!url.includes("/convenios/20261223_Convenios.zip")) return { status: 403, ok: false };
    return { status: 200, ok: true, headers: { get: () => "3" }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  };
  const r = await baixarUltimoZip(new Date("2026-12-26T15:00:00Z"), 10, { fetch, tentativas: 1, pausaMs: 0 });
  assert.equal(r.dia, "20261223");
  assert.equal(urls.length, 4);
  assert.match(urls[0], /\/convenios\/20261226_Convenios\.zip$/);
  assert.equal((await baixarUltimoZip(new Date("2026-12-26T15:00:00Z"), 2, { fetch, tentativas: 1, pausaMs: 0 })).dia, null);
});

test("falha alto: sem arquivo, CSV vazio ou nada publicado na janela", () => {
  assert.match(deveFalhar({ dataArquivo: null, linhasLidas: 0, naJanela: 0 }), /nenhum ZIP/);
  assert.match(deveFalhar({ dataArquivo: "20261211", linhasLidas: 0, naJanela: 0 }), /sem nenhuma linha/);
  assert.match(deveFalhar({ dataArquivo: "20261211", linhasLidas: 625723, naJanela: 0 }), /nenhum convenio publicado/);
  assert.equal(deveFalhar({ dataArquivo: "20261211", linhasLidas: 625723, naJanela: 1905 }), null);
  assert.equal(paraIso("11/12/2026"), "2026-12-11");
  assert.equal(paraIso("2026-12-11"), "2026-12-11");
});
