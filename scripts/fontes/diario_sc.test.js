// DOM/SC (dados abertos do CIGA): fixtures salvas em 30/11/2026 em scripts/fixtures/fontes/diario_sc/ (trecho da
// página do conjunto de 11/2026 e 8 publicações reais do ZIP de 30/11 00:00-11:59). Nenhum teste usa rede.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const ext = require("./diario_extracao");
const sc = require("./diario_sc");
const { montarLinha } = require("../coletar_diarios_am");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "diario_sc");
const PAGINA = fs.readFileSync(path.join(FIX, "conjunto_11_2026.html"), "utf8");
const JSON_AMOSTRA = fs.readFileSync(path.join(FIX, "publicacoes_2026_11_30_amostra.json"));

function zipDe(conteudo) {
  const zip = new AdmZip();
  zip.addFile("publicacoes_de_2026_11_30_0000_1159.json", Buffer.from(conteudo));
  return zip.toBuffer();
}

test("meses atravessam a virada do ano", () => {
  assert.deepEqual(sc.meses("2026-12-30", "2027-01-02"), ["2026-12", "2027-01"]);
  assert.deepEqual(sc.meses("2026-11-29", "2026-11-30"), ["2026-11"]);
  assert.equal(sc.urlConjunto("2026-11"), "https://dados.ciga.sc.gov.br/dataset/domsc-publicacoes-de-11-2026");
});

test("página do conjunto: ZIPs do CIGA, sem repetição, com o dia do turno", () => {
  const zips = sc.lerConjunto(PAGINA);
  assert.ok(zips.length >= 80);
  assert.equal(new Set(zips.map((z) => z.nome)).size, zips.length);
  assert.ok(zips.every((z) => z.url.startsWith("https://dados.ciga.sc.gov.br/dataset/") && !z.url.includes("/api/")));
  assert.deepEqual(zips.find((z) => z.nome === "cigadados_publicacoes_2026_11_30_0000_1159.zip").dia, "2026-11-30");
  assert.deepEqual(sc.lerConjunto("<a href=\"https://outro.site/x/download/cigadados_publicacoes_2026_11_30_0000_1159.zip\">"), []);
});

test("ZIP: classifica pelo título, texto só na oportunidade, sem a linha 'Emitido por'", () => {
  const pubs = sc.publicacoesDoZip(zipDe(JSON_AMOSTRA));
  const porId = Object.fromEntries(pubs.map((p) => [p.idExterno, p]));
  // Termo de convocação de processo seletivo não é compra.
  assert.equal(porId["9001370"], undefined);
  const gravatal = porId["9004271"];
  assert.equal(gravatal.tipo, "aviso");
  assert.deepEqual(gravatal.orgao, { nome: "Prefeitura municipal de Gravatal", municipio: "Gravatal", uf: "SC", esfera: "M", setor: "Licitações" });
  assert.equal(gravatal.publicacao, "2026-11-30");
  assert.equal(gravatal.linkOficial, "https://diariomunicipal.sc.gov.br/?q=id:9004271");
  assert.match(gravatal.texto, /14\s+de dezembro de 2026/);
  assert.doesNotMatch(gravatal.texto, /Emitido por/);
  assert.equal(porId["9004323"].tipo, "dispensa");
  assert.equal(porId["9004330"].tipo, "resultado");
  assert.equal(porId["9004330"].texto, null);
  // Consórcio sem município no JSON.
  assert.equal(porId["9004338"].orgao.municipio, null);
});

test("ZIP sem o formato esperado é erro claro", () => {
  assert.throws(() => sc.publicacoesDoZip(zipDe("{\"outra\":[]}")), /autopublicacoes/);
  // Turno vazio (ZIP real de 28/11/2026 16:00-23:59): lista vazia, não erro.
  assert.deepEqual(sc.publicacoesDoZip(zipDe("{\"autopublicacoes\":null,\"edicoes_ordinarias_exclusivas\":[null]}")), []);
  assert.throws(() => sc.publicacoesDoZip(new AdmZip().toBuffer()), /ZIP sem JSON|Invalid|END header/);
});

function clienteFalso({ falhaZip = false } = {}) {
  const pedidos = [];
  return {
    pedidos,
    async texto(url) {
      pedidos.push(url);
      if (url.endsWith("12-2026")) throw new Error(`HTTP 404 em ${url}`);
      return PAGINA;
    },
    async bytes(url) {
      pedidos.push(url);
      if (falhaZip) throw new Error(`HTTP 500 em ${url}`);
      return zipDe(JSON_AMOSTRA);
    },
  };
}

test("listar: só os ZIPs da janela ainda não lidos; mês sem conjunto (404) não é falha", async () => {
  const cliente = clienteFalso();
  const lidos = new Set(["cigadados_publicacoes_2026_11_29_0000_1159.zip"]);
  const r = await sc.listar({ cliente, desde: "2026-11-29", ate: "2026-12-01", lidos, tempoRestanteMs: () => Infinity, esperaCigaMs: 0 });
  assert.deepEqual(r.lidas, ["cigadados_publicacoes_2026_11_29_1600_2359.zip", "cigadados_publicacoes_2026_11_30_0000_1159.zip"]);
  assert.ok(cliente.pedidos.every((u) => u.startsWith("https://dados.ciga.sc.gov.br/") && !u.includes("/api/")));
  assert.ok(!cliente.pedidos.some((u) => u.includes("diariomunicipal.sc.gov.br")), "o site do diário (robots Disallow: /) não é lido");
  assert.ok(r.publicacoes.length > 0);
});

test("listar: todo ZIP falhando é falha da fonte", async () => {
  await assert.rejects(sc.listar({ cliente: clienteFalso({ falhaZip: true }), desde: "2026-11-30", ate: "2026-11-30", lidos: new Set(), tempoRestanteMs: () => Infinity, esperaCigaMs: 0 }), /HTTP 500/);
});

test("aviso de Gravatal vira linha fonte:diario-mun-sc com UF SC e data da sessão", () => {
  const pub = sc.publicacoesDoZip(zipDe(JSON_AMOSTRA)).find((p) => p.idExterno === "9004271");
  const campos = ext.extrairPorRegras(pub);
  const linha = montarLinha(sc.FONTE, pub, { ...campos, extraidoPor: "regras" });
  assert.equal(linha.chave, "fonte:diario-mun-sc:9004271");
  assert.equal(linha.uf, "SC");
  assert.equal(linha.dado.municipio, "Gravatal");
  assert.equal(linha.encerramento, "2026-12-14");
  assert.equal(linha.dado.numeroCompra, "018");
  assert.match(linha.dado.objeto, /banda marcial/i);
});
