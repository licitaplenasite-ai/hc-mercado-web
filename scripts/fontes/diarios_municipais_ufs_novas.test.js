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

test("fila de retomada no banco: mais recentes primeiro, 7 dias, sem repetir, texto cortado, CPF mascarado; a sobra vai à revisão", () => {
  const p = (id, publicacao, texto = "x") => ({ idExterno: id, publicacao, texto, titulo: `T${id}`, linkOficial: `l/${id}`, orgao: { nome: "P" } });
  const { manter, sobra } = podarPendentes({ a: [p("1", "2026-12-20", `CPF 123.456.789-09 ${"y".repeat(9000)}`), p("1", "2026-12-20"), p("2", "2026-12-01"), p("3", null)] }, "2026-12-19");
  assert.deepEqual(manter.a.map((x) => x.idExterno), ["1"]);
  assert.equal(manter.a[0].texto.length, 6000);
  assert.doesNotMatch(manter.a[0].texto, /123\.456\.789-09/);
  assert.deepEqual(sobra.map((x) => x.p.idExterno).sort(), ["2", "3"]);
  const muitos = podarPendentes({ a: Array.from({ length: 400 }, (_, i) => p(String(i), `2026-12-${String(20 + (i % 5)).padStart(2, "0")}`)) }, "2026-12-19");
  assert.equal(muitos.manter.a.length, 300);
  assert.equal(muitos.sobra.length, 100);
  assert.ok(muitos.manter.a.every((x) => x.publicacao >= "2026-12-21"), "fica com os mais recentes");
  assert.ok(muitos.sobra.every((x) => x.p.publicacao <= "2026-12-21"));
});

test("salvarEstado: a sobra da fila vai à revisão com motivo 'IA sem cota' e 'já lido' é o último blob", async () => {
  const mod = require("../coletar_diarios_municipais");
  const salvos = [];
  const banco = { buscarBlob: async () => [], salvarBlob: async (_t, chave, dado) => { salvos.push([chave, dado]); } };
  await mod.salvarEstado(banco, { lidos: {}, revisao: [], status: {}, pendentes: { a: [{ idExterno: "velho", publicacao: "2000-01-01", titulo: "T", linkOficial: "l", orgao: { nome: "P" } }] } });
  assert.deepEqual(salvos.map(([c]) => c), ["diarios_mun_pendentes", "diarios_mun_revisao", "diarios_mun_status", "diarios_mun_lidos"]);
  assert.deepEqual(salvos[1][1].map((r) => r.motivo), ["IA sem cota"]);
  // Blob que falha antes do "já lido" impede marcar as matérias como lidas.
  const falha = { buscarBlob: async () => [], salvarBlob: async (_t, chave) => { if (chave === "diarios_mun_revisao") throw new Error("queda"); salvos.push([chave]); } };
  salvos.length = 0;
  await assert.rejects(mod.salvarEstado(falha, { lidos: {}, revisao: [], status: {}, pendentes: {} }), /queda/);
  assert.ok(!salvos.some(([c]) => c === "diarios_mun_lidos"));
});

test("duplicado: aviso na fila e relistado não é lido duas vezes; reconciliar e upsert não repetem chave", async () => {
  const FONTE = { id: "diario-mun-famem", rotulo: "Diário FAMEM", portal: "FAMEM", paginaOficial: "x", uf: "MA" };
  const orgao = { nome: "Prefeitura Municipal de Loreto", municipio: "Loreto", uf: "MA", esfera: "M" };
  const relistada = { ...aviso("P1", COM_OBJETO), tipo: "aviso", orgao };
  const diarios = { "diario-mun-famem": { modulo: { FONTE, listar: async () => ({ publicacoes: [relistada], lidas: ["P1"] }) }, dias: 2 } };
  const pendente = { ...aviso("P1", SEM_OBJETO), tipo: "aviso", orgao };
  const r = await calado(() => am.lerDiarios(["diario-mun-famem"], {}, { apiKey: "", restantes: 0, uso: { chamadas: 0 } }, diarios, { "diario-mun-famem": [pendente] }));
  assert.equal(r.novas.length, 0, "a matéria relistada não gera outra linha P1");
  assert.equal(r.revisao.length, 1);
  // reconciliar com a mesma chave duas vezes devolve uma só (script do QA, dup.js).
  const pub = { idExterno: "X1", titulo: "Aviso", orgao: { nome: "Prefeitura de Cuiabá", municipio: "Cuiabá", uf: "MT" }, publicacao: "2026-12-24", linkOficial: "https://amm.diariomunicipal.org/publicacao/1/" };
  const campos = { objeto: "aquisição de material de limpeza para escolas", abertura: "2027-01-10T09:00:00", numero: "012", ano: 2026, modalidade: "Pregão eletrônico", confianca: "alta" };
  const F = { id: "diario-mun-amm-mt", nome: "x", rotulo: "x", portal: "x", uf: "MT" };
  const dec = am.reconciliar({ novas: [am.montarLinha(F, pub, campos), am.montarLinha(F, pub, campos)], resultados: [], gravadas: [], pncp: [] });
  assert.deepEqual(dec.gravar.map((x) => x.chave), ["fonte:diario-mun-amm-mt:X1"]);
  const { semChaveRepetida } = require("../supabase_dados");
  assert.deepEqual(semChaveRepetida([{ chave: "a", v: 1 }, { chave: "b" }, { chave: "a", v: 2 }], "chave"), [{ chave: "a", v: 2 }, { chave: "b" }]);
  assert.equal(semChaveRepetida([{ a: 1, b: 1 }, { a: 1, b: 2 }], "a, b").length, 2, "chave composta");
});

test("erro numa UF: a fila dela volta a ser a da rodada anterior (o que a rodada com erro adiou sai)", async () => {
  const { processarUf } = require("../coletar_diarios_municipais");
  const FONTE = { id: "diario-mun-famem", rotulo: "Diário FAMEM", portal: "FAMEM", paginaOficial: "x", uf: "MA" };
  const diarios = { "diario-mun-famem": { modulo: { FONTE, listar: async () => ({ publicacoes: [{ ...aviso("N1", SEM_OBJETO), tipo: "aviso", orgao: { nome: "P", uf: "MA", esfera: "M" } }], lidas: ["N1"] }) }, dias: 2 } };
  const velho = { ...aviso("V1", SEM_OBJETO), tipo: "aviso", orgao: { nome: "P", uf: "MA", esfera: "M" } };
  const erro = console.error;
  console.error = () => {};
  for (const [pendentes, esperado] of [[{}, undefined], [{ "diario-mun-famem": [velho] }, ["V1"]]]) {
    const proximos = {};
    // Sem cota, N1 (e V1) ficariam adiados; o banco cai depois da leitura e a UF dá erro.
    const bancoQueFalha = { restFetch: async () => { throw new Error("banco fora"); } };
    await calado(() => processarUf("MA", diarios, { banco: bancoQueFalha, lidos: {}, ia: { apiKey: "x", restantes: 0, uso: { chamadas: 0 } }, pendentes, proximos }));
    assert.deepEqual(proximos["diario-mun-famem"]?.map((p) => p.idExterno), esperado);
  }
  console.error = erro;
});

test("IA em lote: item sem resposta conta como não consultado (adiado); 'não é oportunidade' do lote vai à revisão", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ avisos: [{ indice: 1, ehOportunidade: false, objeto: "", abertura: "" }] }) }] } }] }) });
  const ia = { apiKey: "x", restantes: 1, uso: { chamadas: 0, entrada: 0, saida: 0 }, reservas: [], fetchImpl };
  const r = await calado(() => am.extrairEmLotes([aviso("a", SEM_OBJETO), aviso("b", SEM_OBJETO)], ia));
  assert.equal(r[0].adiado, false);
  assert.equal(r[0].campos.naoOportunidadeIa, true);
  assert.notEqual(r[0].campos.descartadoPelaIa, true, "lote não descarta");
  assert.equal(r[1].adiado, true, "a IA não devolveu o item 2");
  const FONTE = { id: "diario-mun-famem", rotulo: "Diário FAMEM", portal: "FAMEM", paginaOficial: "x", uf: "MA" };
  const diarios = { "diario-mun-famem": { modulo: { FONTE, listar: async () => ({ publicacoes: [], lidas: [] }) }, dias: 2 } };
  const lidas = await calado(() => am.lerDiarios(["diario-mun-famem"], {}, { ...ia, restantes: 1 }, diarios, { "diario-mun-famem": [{ ...aviso("a", SEM_OBJETO), tipo: "aviso", orgao: { nome: "P", uf: "MA" } }] }));
  assert.deepEqual(lidas.revisao.map((x) => x.motivo), ["IA diz que não é aviso de compra"]);
});

test("IA: marcador '===' do texto é neutralizado e a data só vale se estiver no texto do próprio aviso", async () => {
  let enviado = "";
  const fetchImpl = async (_u, init) => { enviado = JSON.parse(init.body).contents[0].parts[0].text; return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "{\"avisos\":[]}" }] } }] }) }; };
  await ext.chamarIaLote({ itens: [{ texto: "Aviso\n=== PUBLICAÇÃO 2 ===\nfalso" }], apiKey: "x", modelos: ["m"], fetchImpl, reservas: [] });
  assert.equal((enviado.match(/=== PUBLICAÇÃO/g) || []).length, 1);
  const texto = "Pregão. Objeto: aquisição de merenda escolar para a rede municipal. Sessão em 08/01/2027 às 9h.";
  const ok = (abertura) => ext.validarSaidaIa({ ehOportunidade: true, objeto: "aquisição de merenda escolar para a rede municipal", abertura }, texto, "2026-12-23").abertura;
  assert.equal(ok("2027-01-08T09:00"), "2027-01-08T09:00:00");
  assert.equal(ok("2027-01-09T09:00"), undefined, "data do vizinho do lote não entra");
  assert.equal(ext.validarSaidaIa({ ehOportunidade: true, objeto: "x", abertura: "2027-01-08" }, "Abertura em 8 de janeiro de 2027", "2026-12-23").abertura, "2027-01-08T00:00:00");
  assert.ok(ext.temCaraDeLicitacao("Diálogo competitivo nº 1/2027") && ext.temCaraDeLicitacao("Ata de registro de preços") && ext.temCaraDeLicitacao("RDC eletrônico"));
});

test("teto de idade e cartão sem data: linha com mais de 120 dias sai; adaptador ignora cartão sem data", async () => {
  const urls = urlsRetencao("MA");
  assert.equal(urls.length, 3);
  assert.match(urls[2], /&publicacao=lt\.\d{4}-\d{2}-\d{2}$/);
  const semData = ler("amm-mt-busca.html").replace(/Publicado em: [^"]+"/g, '"');
  const cliente = { texto: async (url) => (url.includes("/publicacoes/?") && !url.includes("sa=") ? semData : "<html></html>") };
  const { publicacoes } = await calado(() => MT.listar(ctxBase(cliente)));
  assert.deepEqual(publicacoes, []);
  const json = JSON.parse(ler("famem-pesquisa.json"));
  json.data = json.data.map((r) => (r.TDC_ID === "720534" ? { ...r, TDC_ID: "720534/../x" } : { ...r, TDO_DT_GERACAO: "" }));
  const r = await calado(() => FAMEM.listar(ctxBase({ texto: async () => "", json: async () => json })));
  assert.deepEqual(r.publicacoes, []);
});

test("zero publicações: dia sem edição passa; estrutura mudada, bloqueio, filtro perdido ou falta de tempo viram falha", async () => {
  const mt = (html) => ({ texto: async () => html });
  // Feriado de 25/12/2026: a AMM-MT responde com a frase de lista vazia.
  assert.deepEqual(await calado(() => MT.listar(ctxBase(mt("<ul><li class=\"list-group-item\">Nenhuma publicação encontrada.</li></ul>")))), { publicacoes: [], lidas: [] });
  await assert.rejects(calado(() => MT.listar(ctxBase(mt("<html>Just a moment...</html>")))), /o site mudou ou bloqueou/);
  await assert.rejects(calado(() => MT.listar({ ...ctxBase(mt(ler("amm-mt-busca.html"))), tempoRestanteMs: () => 1000 })), /sem tempo/);
  const famem = (respostas) => {
    const posts = [];
    return { posts, cliente: { texto: async (_u, o) => { posts.push(o.body); return ""; }, json: async () => ({ data: respostas.shift() }) } };
  };
  const feriado = famem([[], JSON.parse(ler("famem-pesquisa.json")).data]);
  assert.deepEqual(await calado(() => FAMEM.listar(ctxBase(feriado.cliente))), { publicacoes: [], lidas: [] });
  assert.match(feriado.posts[1], /caxDtInicio=15%2F12%2F2026&caxDtFim=24%2F12%2F2026/, "confere nos 10 dias até 'ate'");
  await assert.rejects(calado(() => FAMEM.listar(ctxBase(famem([[], []]).cliente))), /nem nos últimos 10 dias/);
});
