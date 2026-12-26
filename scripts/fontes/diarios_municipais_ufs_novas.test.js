// UFs novas dos diários municipais (AMM-MT e FAMEM/MA), IA em lote com pré-filtro, fila de retomada e retenção.
// Fixtures salvas em 26/12/2026 em scripts/fixtures/fontes/diarios_municipais/. Nenhum teste usa rede.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ext = require("./diario_extracao");
const MT = require("./diario_amm_mt");
const FAMEM = require("./diario_famem");
const am = require("../coletar_diarios_am");
const { diariosPorUf, urlsRetencao, podarPendentes } = require("../coletar_diarios_municipais");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "diarios_municipais");
const ler = (nome) => fs.readFileSync(path.join(FIX, nome), "utf8");
const calado = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};
const ctxBase = (cliente) => ({ cliente, desde: "2026-12-23", ate: "2026-12-24", lidos: new Set(), tempoRestanteMs: () => 1e9 });

test("AMM-MT: lista com cursor da próxima página, data por extenso e município da entidade", () => {
  const { cartoes, proxima } = MT.lerLista(ler("amm-mt-busca.html"));
  assert.equal(cartoes.length, 10);
  const arenapolis = cartoes.find((c) => c.id === "1970597");
  assert.deepEqual([arenapolis.titulo, arenapolis.entidade, arenapolis.publicacao], ["AVISO DISPENSA DE LICITAÇÃO N° 034/2026", "Prefeitura Municipal de Arenápolis", "2026-12-23"]);
  assert.match(proxima, /^\/publicacoes\/\?dates=2026-12-23&sa=\d+%2C\d+&sb=$/, "cursor 'sa' da Próxima, não o 'sb' da anterior");
  assert.equal(MT.lerLista("<html></html>").proxima, null);
  assert.deepEqual(MT.dias("2026-12-30", "2027-01-01"), ["2026-12-30", "2026-12-31", "2027-01-01"]);
});

test("AMM-MT: listar lê a publicação de compra, a regra acha o objeto e a linha sai com chave diario-mun-amm-mt e UF MT", async () => {
  const pedidas = [];
  const cliente = {
    async texto(url) {
      pedidas.push(url);
      assert.ok(url.startsWith("https://amm.diariomunicipal.org/"), "só o diário da AMM-MT");
      if (url.includes("/publicacoes/?")) return url.includes("sa=") ? "<html></html>" : ler("amm-mt-busca.html");
      if (url.endsWith("/publicacao/1970597/")) return ler("amm-mt-materia-1970597.html");
      throw new Error("HTTP 404");
    },
  };
  const { publicacoes, lidas } = await calado(() => MT.listar(ctxBase(cliente)));
  assert.equal(pedidas[0], "https://amm.diariomunicipal.org/publicacoes/?dates=2026-12-23,2026-12-24");
  const pub = publicacoes.find((p) => p.idExterno === "1970597");
  assert.deepEqual([pub.tipo, pub.orgao.uf, pub.orgao.municipio, pub.linkOficial], ["dispensa", "MT", "Arenápolis", "https://amm.diariomunicipal.org/publicacao/1970597/"]);
  assert.ok(lidas.includes("1970597"));
  assert.match(pub.texto, /RAÇÃO DESTINADA À ALIMENTAÇÃO/);
  assert.doesNotMatch(pub.texto, /Voltar ao topo|publication-title|<a /, "sem o link do rodapé");
  const campos = ext.extrairPorRegras(pub);
  assert.equal(campos.abertura, "2026-12-29T13:00:00");
  const linha = am.montarLinha(MT.FONTE, pub, { ...campos, objeto: campos.objeto || "ração", extraidoPor: "regras" });
  assert.deepEqual([linha.chave, linha.uf], ["fonte:diario-mun-amm-mt:1970597", "MT"]);
});

test("FAMEM (MA): filtro pela sessão (POST), JSON do período e texto do detalhe", async () => {
  const pedidos = [];
  const cliente = {
    async texto(url, opcoes = {}) {
      pedidos.push([opcoes.method || "GET", url, opcoes.body]);
      if (url.endsWith("/todasPublicacoes/")) return "<html></html>";
      if (url.endsWith("/publicacoesDetalhes/720534")) return ler("famem-materia-720534.html");
      throw new Error("HTTP 404");
    },
    async json(url) {
      pedidos.push(["GET", url]);
      return JSON.parse(ler("famem-pesquisa.json"));
    },
  };
  const { publicacoes } = await calado(() => FAMEM.listar(ctxBase(cliente)));
  assert.deepEqual(pedidos[0], ["POST", "https://diariooficial.famem.org.br/dom/dom/todasPublicacoes/", "caxPesquisa=&caxDtInicio=23%2F12%2F2026&caxDtFim=24%2F12%2F2026"]);
  assert.equal(pedidos[1][1], "https://diariooficial.famem.org.br/dom/dom/pesquisaPublicacoes/");
  const tipos = Object.fromEntries(publicacoes.map((p) => [p.idExterno, p.tipo]));
  assert.equal(tipos["720534"], "aviso");
  assert.equal(tipos["720538"], undefined, "lei não entra");
  const cartoes = Object.fromEntries(JSON.parse(ler("famem-pesquisa.json")).data.map((r) => [r.TDC_ID, FAMEM.cartaoDe(r)]));
  assert.equal(cartoes["720509"].tipo, "dispensa", "aviso de contratação direta é dispensa com prazo");
  assert.equal(cartoes["720520"].tipo, "aviso");
  const pub = publicacoes.find((p) => p.idExterno === "720534");
  assert.deepEqual([pub.orgao.uf, pub.orgao.municipio, pub.publicacao, pub.edicao], ["MA", "São Pedro Dos Crentes", "2026-12-24", "4006"]);
  assert.match(pub.linkEdicao, /^https:\/\/painel\.siganet\.net\.br\/.+\.pdf$/);
  assert.doesNotMatch(pub.texto, /Certificado Digitalmente|Avenida dos Holandeses/, "sem o rodapé do site");
  const campos = ext.extrairPorRegras(pub);
  assert.match(campos.objeto, /combust[ií]veis/i);
  assert.equal(campos.abertura, "2027-01-08T09:00:00");
  assert.equal(am.montarLinha(FAMEM.FONTE, pub, { ...campos, extraidoPor: "regras" }).chave, "fonte:diario-mun-famem:720534");
  await assert.rejects(calado(() => FAMEM.listar(ctxBase({ texto: async () => "", json: async () => ({ erro: 1 }) }))), /site mudou/);
});

test("UFs novas entram no robô dos municípios com a UF certa", () => {
  const porUf = diariosPorUf(["amm-mt", "famem"]);
  assert.deepEqual(Object.keys(porUf).sort(), ["MA", "MT"]);
  assert.deepEqual(Object.keys(porUf.MT), ["diario-mun-amm-mt"]);
  assert.deepEqual(Object.keys(porUf.MA), ["diario-mun-famem"]);
});

test("R3: pela publicação só sai aviso sem data de abertura; com data, só depois que ela passa", () => {
  const [porAbertura, porPublicacao] = urlsRetencao("MT");
  assert.match(porAbertura, /&encerramento=lt\.\d{4}-\d{2}-\d{2}$/);
  assert.match(porPublicacao, /&publicacao=lt\.\d{4}-\d{2}-\d{2}&encerramento=is\.null$/);
});

test("pré-filtro: só texto com palavra de licitação vai para a IA", () => {
  assert.ok(ext.temCaraDeLicitacao("AVISO DE LICITAÇÃO - Pregão Eletrônico nº 5/2026"));
  assert.ok(ext.temCaraDeLicitacao("Chamada Pública para agricultura familiar"));
  assert.ok(!ext.temCaraDeLicitacao("PORTARIA Nº 12 - nomeia servidor para o cargo de motorista"));
  assert.ok(!ext.temCaraDeLicitacao(""));
});

// Gemini falso: devolve um item por publicação do lote, com objeto copiado do texto.
function geminiFalso(chamadas) {
  return async (url, init) => {
    const corpo = JSON.parse(init.body);
    const texto = corpo.contents[0].parts[0].text;
    chamadas.push(texto);
    const n = (texto.match(/=== PUBLICAÇÃO \d+/g) || []).length;
    const avisos = Array.from({ length: n }, (_, i) => ({ indice: i + 1, ehOportunidade: true, objeto: "merenda escolar para as escolas municipais", abertura: "" }));
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ avisos }) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } }) };
  };
}

const aviso = (id, texto) => ({ idExterno: id, titulo: "AVISO DE LICITAÇÃO", texto, publicacao: "2026-12-23", orgao: { nome: "Prefeitura" }, linkOficial: `x/${id}` });
// A regra não acha objeto aqui; a IA (falsa) copia "merenda escolar para as escolas municipais" do texto.
const SEM_OBJETO = "A Prefeitura torna público que realizará pregão eletrônico. Merenda escolar para as escolas municipais da rede.";
const COM_OBJETO = "Pregão. Objeto: aquisição de material de limpeza para as escolas municipais.";

test("IA em lote: uma chamada por lote, sem-objeto primeiro, e quem ficou sem IA é adiado (não perdido)", async () => {
  const chamadas = [];
  const ia = { apiKey: "x", restantes: 1, uso: { chamadas: 0, entrada: 0, saida: 0 }, reservas: [], fetchImpl: geminiFalso(chamadas) };
  const pubs = [
    aviso("c1", COM_OBJETO), aviso("c2", COM_OBJETO),
    ...Array.from({ length: 6 }, (_, i) => aviso(`s${i}`, SEM_OBJETO)),
    { ...aviso("fora", "Nomeia servidor para o cargo de motorista."), titulo: "AVISO" },
  ];
  const r = await calado(() => am.extrairEmLotes(pubs, ia));
  assert.equal(chamadas.length, 1, "orçamento de 1 chamada = 1 lote");
  assert.equal((chamadas[0].match(/=== PUBLICAÇÃO/g) || []).length, 5, "lote de 5");
  assert.doesNotMatch(chamadas[0], /material de limpeza/, "quem a regra já resolveu fica para depois dos sem-objeto");
  const por = Object.fromEntries(r.map((x) => [x.pub.idExterno, x]));
  assert.equal(["s0", "s1", "s2", "s3", "s4"].filter((id) => por[id].campos.extraidoPor === "regras+ia").length, 5);
  assert.equal(por.s5.adiado, true, "sem objeto e sem IA: volta na próxima rodada");
  assert.equal(por.c1.adiado, false, "com objeto pela regra entra mesmo sem IA");
  assert.equal(por.fora.adiado, false, "sem palavra de licitação nem pede IA");
  assert.deepEqual(ia.uso, { chamadas: 1, entrada: 100, saida: 10 });
  // Sem chave da IA não há retomada: só regras, como antes.
  const semChave = await am.extrairEmLotes([aviso("s9", SEM_OBJETO)], { apiKey: "", restantes: 5, uso: { chamadas: 0 } });
  assert.equal(semChave[0].adiado, false);
});

test("IA em lote: resposta casa pelo índice; item que faltou fica null; Gemini fora sem reserva = null", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ avisos: [{ indice: 2, objeto: "B" }] }) }] } }] }) });
  const r = await ext.chamarIaLote({ itens: [{ texto: "a" }, { texto: "b" }], apiKey: "x", modelos: ["m"], fetchImpl, reservas: [] });
  assert.deepEqual(r.saidas, [null, { indice: 2, objeto: "B" }]);
  const fora = await calado(() => ext.chamarIaLote({ itens: [{ texto: "a" }], apiKey: "x", modelos: ["m"], fetchImpl: async () => ({ ok: false, status: 429 }), reservas: [] }));
  assert.equal(fora, null);
});

test("retomada: aviso pendente volta na rodada seguinte; sem cota, continua pendente", async () => {
  const FONTE = { id: "diario-mun-famem", rotulo: "Diário FAMEM", portal: "FAMEM", paginaOficial: "x", uf: "MA" };
  const diarios = { "diario-mun-famem": { modulo: { FONTE, listar: async () => ({ publicacoes: [], lidas: [] }) }, dias: 2 } };
  const pendente = { ...aviso("P1", SEM_OBJETO), tipo: "aviso", orgao: { nome: "Prefeitura Municipal de Loreto", municipio: "Loreto", uf: "MA", esfera: "M" } };
  const semCota = await calado(() => am.lerDiarios(["diario-mun-famem"], {}, { apiKey: "x", restantes: 0, uso: { chamadas: 0 } }, diarios, { "diario-mun-famem": [pendente] }));
  assert.deepEqual(semCota.adiados["diario-mun-famem"].map((p) => p.idExterno), ["P1"]);
  const chamadas = [];
  const comCota = await calado(() => am.lerDiarios(["diario-mun-famem"], {}, { apiKey: "x", restantes: 5, uso: { chamadas: 0, entrada: 0, saida: 0 }, reservas: [], fetchImpl: geminiFalso(chamadas) }, diarios, { "diario-mun-famem": [pendente] }));
  assert.equal(comCota.adiados["diario-mun-famem"], undefined);
  assert.equal(comCota.novas.length, 1);
  assert.equal(comCota.novas[0].chave, "fonte:diario-mun-famem:P1");
});

test("fila de retomada no banco: só 7 dias, sem repetir, texto cortado e teto de 300", () => {
  const p = (id, publicacao, texto = "x") => ({ idExterno: id, publicacao, texto });
  const r = podarPendentes({ a: [p("1", "2026-12-20", "y".repeat(9000)), p("1", "2026-12-20"), p("2", "2026-12-01"), p("3", null)] }, "2026-12-19");
  assert.deepEqual(r.a.map((x) => x.idExterno), ["1"]);
  assert.equal(r.a[0].texto.length, 6000);
  const muitos = podarPendentes({ a: Array.from({ length: 400 }, (_, i) => p(String(i), "2026-12-20")) }, "2026-12-19");
  assert.equal(muitos.a.length, 300);
});
