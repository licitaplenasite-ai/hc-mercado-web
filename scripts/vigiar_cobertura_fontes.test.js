const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("./vigiar_cobertura_fontes.js");

const TEXTOS = {
  "coletar_fontes_extras.js": `const ADAPTADORES = {\n  aadc: require("./fontes/aadc"),\n  fiemg: require("./fontes/paradigma_wbc").fiemg,\n  correios: require("./fontes/correios"),\n};`,
  "coletar_diarios_am.js": `const DIARIOS = {\n  "diario-aam": { modulo: require("./fontes/diario_aam"), dias: 3 },\n};`,
  "coletar_diarios_oficiais.js": `const ADAPTADORES = { dou: require("./fontes/dou"), qd: require("./fontes/querido_diario") };`,
  "coletar_diarios_municipais.js": `const ASSOCIACOES = [\n  ["amupe", "PE", "AMUPE"],\n];\nconst DIARIOS_PROPRIOS = { sc: DIARIO_SC, "amm-mt": DIARIO_AMM_MT };`,
  "bll.js": `paginaOficial: "https://www.bll.org.br/" // https://github.com/x e https://api.queridodiario.org.br/x`,
};
const WORKFLOWS = [`env:\n          FONTES_PULAR: "correios,sest_senat"\n`, `          DIARIOS_PULAR: "diario-dom-manaus"\n`, `          BASES_PULAR: "SEINFRA-CE"\n`];

test("inventário: lê os adaptadores, os diários, os hosts (sem www e sem os ignorados) e os pulados", () => {
  const inv = V.inventario(TEXTOS, WORKFLOWS);
  assert.deepEqual(inv.ids, ["aadc", "amm-mt", "amupe", "correios", "diario-aam", "dou", "fiemg", "qd", "sc"]);
  assert.deepEqual(inv.hosts, ["api.queridodiario.org.br", "bll.org.br"]);
  assert.deepEqual(inv.pulados, ["correios", "diario-dom-manaus", "sest_senat"]);
});

test("inventário real do repositório acha os robôs que já existem", () => {
  const inv = V.lerInventario();
  for (const id of ["bll", "tce_ce", "dou", "diario-aam", "amupe", "sc"]) assert.ok(inv.ids.includes(id), id);
  assert.ok(inv.pulados.includes("correios"));
});

test("status: robô no código = coletando; todo pulado = bloqueada por geobloqueio; sem robô = a fazer; bloqueio fixo vence", () => {
  const inv = { ids: ["bll", "correios"], pulados: ["correios"], hosts: [] };
  assert.equal(V.statusDaFonte({ adaptadores: ["bll"] }, inv).status, "coletando");
  assert.match(V.statusDaFonte({ adaptadores: ["correios"] }, inv).motivo, /geobloqueio/);
  assert.equal(V.statusDaFonte({ adaptadores: ["nao_existe"] }, inv).status, "a fazer");
  assert.equal(V.statusDaFonte({ pelo: "PNCP" }, inv).status, "coletando");
  assert.equal(V.statusDaFonte({ bloqueio: "captcha", adaptadores: ["bll"] }, inv).status, "bloqueada");
});

test("robots.txt: respeita Disallow só do grupo *", () => {
  const robots = "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\n";
  assert.equal(V.robotsPermite(robots, "/portais-aviso-de-licitacao/"), true);
  assert.equal(V.robotsPermite(robots, "/admin/x"), false);
  assert.equal(V.robotsPermite("User-agent: *\nDisallow: /\n", "/qualquer"), false);
  assert.equal(V.robotsPermite("User-agent: *\nAllow: /\n", "/qualquer"), true);
  assert.equal(V.robotsPermite("", "/x"), true);
});

test("lista da Effecti: separa por grupo, decodifica e tira repetidos", () => {
  const html = `<h2 id="grupo-portais-federais">F</h2><table><tr><td></td><td>Licitanet</td></tr><tr><td></td><td>Licitanet</td></tr><tr><td></td><td>A &amp; B</td></tr></table>
    <h2 id="grupo-portais-municipais">M</h2><table><tr><td></td><td>Prefeitura de X - PR</td></tr></table>`;
  assert.deepEqual(V.lerEffecti(html), { federais: ["Licitanet", "A & B"], estaduais: [], municipais: ["Prefeitura de X - PR"] });
});

test("hosts do PNCP: conta por host, ignora link vazio ou inválido", () => {
  const c = V.contarHosts(["https://www.bnc.org.br/a", "https://bnc.org.br/b", null, "", "lixo", "https://novo.com.br/x"]);
  assert.deepEqual([...c], [["bnc.org.br", 2], ["novo.com.br", 1]]);
});

test("lê os links do PNCP página por página, pela chave, sem as linhas das nossas fontes", async () => {
  const pedidos = [];
  // Página curta no meio (menos que o limite) não encerra: só a vazia.
  const lotes = [Array.from({ length: 1000 }, (_, i) => ({ chave: `k${String(i).padStart(4, "0")}`, link: "https://a.com.br" })), [{ chave: "z", link: null }], []];
  const rest = async (url) => { pedidos.push(url); return { json: async () => lotes[pedidos.length - 1] }; };
  const r = await V.lerLinksPncp(rest, 10);
  assert.equal(r.links.length, 1001);
  assert.equal(r.completo, true);
  assert.equal(pedidos.length, 3);
  assert.match(pedidos[0], /chave=not\.like\.fonte:\*/);
  assert.match(pedidos[1], /chave=gt\.k0999/);
  assert.match(pedidos[2], /chave=gt\.z/);
  const curto = await V.lerLinksPncp(async () => ({ json: async () => lotes[0] }), 2);
  assert.equal(curto.completo, false);
});

const FONTES = [
  { id: "bll", nome: "BLL", nomes: /^BLL\b/i, hosts: ["bll.org.br"], adaptadores: ["bll"] },
  { id: "bnc", nome: "BNC", nomes: /\bBNC\b/i, hosts: ["bnc.org.br"], bloqueio: "reCAPTCHA" },
  { id: "bec", nome: "BEC-SP", nomes: /\bBEC\b/i, hosts: ["bec.sp.gov.br"], prioridade: "alta", acao: "dispensa" },
  { id: "pe", nome: "PE Integrado", nomes: /PE Integrado/i, hosts: ["peintegrado.pe.gov.br"], prioridade: "media", acao: "ver" },
  { id: "banpara", nome: "Banpará", nomes: /Banpar/i, prioridade: "baixa", acao: "ver" },
];
const INV = { ids: ["bll"], pulados: [], hosts: ["bll.org.br", "api.coberto.com.br"] };

test("priorização: volume do PNCP soma na fonte curada e passa na frente do peso fixo", () => {
  const hostsPncp = new Map([["www.peintegrado.pe.gov.br", 0], ["peintegrado.pe.gov.br", 250], ["bec.sp.gov.br", 4]]);
  const r = V.priorizar({ inv: INV, effecti: { ok: false }, hostsPncp, fontes: FONTES });
  assert.deepEqual(r.afazer.map((i) => i.id), ["pe", "bec", "banpara"]);
  assert.equal(r.afazer[0].volume, 250);
  assert.equal(r.afazer[0].prioridade, "alta");
  assert.deepEqual(r.afazer[0].origem, ["lista curada", "PNCP"]);
  assert.equal(r.afazer[2].prioridade, "baixa");
});

test("priorização: bloqueada nunca volta como a fazer, nem pelo PNCP nem pela Effecti", () => {
  const hostsPncp = new Map([["bnc.org.br", 900]]);
  const effecti = { ok: true, grupos: { federais: ["BNC - Bolsa Nacional de Compras"], estaduais: [], municipais: [] } };
  const r = V.priorizar({ inv: INV, effecti, hostsPncp, fontes: FONTES });
  assert.ok(!r.afazer.some((i) => i.id === "bnc" || /bnc/.test(i.nome)));
  assert.equal(r.bloqueadas[0].id, "bnc");
  assert.equal(r.bloqueadas[0].volume, 900);
  assert.equal(r.bloqueadas[0].motivo, "reCAPTCHA");
});

test("priorização: host novo do PNCP entra só com volume mínimo e se não for coberto; Effecti sem par vai para avaliar", () => {
  const hostsPncp = new Map([["portal-novo.com.br", 40], ["raro.com.br", 1], ["coberto.com.br", 99], ["bll.org.br", 70]]);
  const effecti = { ok: true, grupos: { federais: ["BLL - Bolsa", "UNESCO"], estaduais: ["BEC/SP"], municipais: ["Prefeitura de Y - SC", "Prefeitura de Z - SC", "Câmara W"] } };
  const r = V.priorizar({ inv: INV, effecti, hostsPncp, fontes: FONTES });
  const novo = r.afazer.find((i) => i.id === "host:portal-novo.com.br");
  assert.equal(novo.volume, 40);
  assert.equal(novo.prioridade, "media");
  assert.ok(!r.afazer.some((i) => i.id === "host:raro.com.br" || i.id === "host:coberto.com.br"));
  assert.equal(r.coletando.find((i) => i.id === "bll").volume, 70);
  assert.deepEqual(r.afazer.find((i) => i.id === "bec").effecti, ["BEC/SP"]);
  assert.deepEqual(r.avaliar, [{ nome: "UNESCO", grupo: "federais" }]);
  assert.deepEqual(r.municipaisPorUf, { SC: 2, "?": 1 });
});

test("lista curada: ids únicos, toda bloqueada tem motivo e toda a fazer tem o que fazer", () => {
  const ids = V.FONTES.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const f of V.FONTES) if (!f.bloqueio && !f.adaptadores && !f.pelo) assert.ok(f.acao && f.prioridade, f.id);
});

test("rodada em SIMULAR-like: Effecti fora do ar não derruba, PNCP com erro vira aviso e salva o resultado", async () => {
  let salvo = null;
  const estado = await V.rodar({ agora: Date.parse("2026-12-26T12:00:00Z"), buscar: async () => { throw new Error("rede"); },
    rest: async () => { throw new Error("HTTP 500"); }, salvar: async (e) => { salvo = e; }, lerAnterior: async () => null, inv: INV });
  assert.equal(estado.effecti.ok, false);
  assert.equal(estado.pncp.ok, false);
  assert.ok(salvo.afazer.length > 0);
  assert.equal(salvo.em, "2026-12-26T12:00:00.000Z");
});

test("PNCP: timeout repete a página com metade do tamanho; segundo timeout ou outro erro sobem", async () => {
  const pedidos = [];
  let falhas = 1;
  const rest = async (url) => {
    pedidos.push(url);
    if (falhas-- > 0) throw new Error("Supabase REST -> HTTP 500: canceling statement due to statement timeout (57014)");
    return { json: async () => (pedidos.length === 2 ? [{ chave: "a", link: "https://x.com.br" }] : []) };
  };
  const r = await V.lerLinksPncp(rest, 10);
  assert.equal(r.links.length, 1);
  assert.match(pedidos[0], /limit=1000$/);
  assert.match(pedidos[1], /limit=500$/);
  assert.match(pedidos[2], /limit=500$/);
  await assert.rejects(V.lerLinksPncp(async () => { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }, 10), /timeout/);
  let chamadas = 0;
  await assert.rejects(V.lerLinksPncp(async () => { chamadas += 1; throw new Error("HTTP 401"); }, 10), /401/);
  assert.equal(chamadas, 1);
});

test("Effecti: robots proíbe ou responde 5xx = não busca a página; 404 segue", async () => {
  const resposta = (status, texto = "") => ({ ok: status < 300, status, text: async () => texto });
  const rodarCom = async (robots) => {
    let effectiPedida = 0;
    const estado = await V.rodar({ buscar: async (url) => {
      if (String(url).endsWith("/robots.txt")) return robots;
      effectiPedida += 1;
      return resposta(200, '<h2 id="grupo-portais-federais">F</h2><tr><td></td><td>UNESCO</td></tr>');
    }, rest: null, salvar: null, inv: INV });
    return { estado, effectiPedida };
  };
  const proibido = await rodarCom(resposta(200, "User-agent: *\nDisallow: /portais-aviso-de-licitacao/\n"));
  assert.equal(proibido.effectiPedida, 0);
  assert.match(proibido.estado.effecti.erro, /não permite/);
  const fora = await rodarCom(resposta(503));
  assert.equal(fora.effectiPedida, 0);
  assert.match(fora.estado.effecti.erro, /HTTP 503/);
  const semRobots = await rodarCom(resposta(404));
  assert.equal(semRobots.effectiPedida, 1);
  assert.equal(semRobots.estado.effecti.ok, true);
});

test("PNCP falhou: mantém o bloco e o volume do registro anterior em vez de gravar zerado", async () => {
  const anterior = { em: "2026-11-02T09:23:00.000Z", pncp: { ok: true, editais: 900, hosts: 1, completo: true, porHost: { "bbmnet.com.br": 120 } } };
  const estado = await V.rodar({ buscar: async () => { throw new Error("rede"); }, rest: async () => { throw new Error("HTTP 401"); },
    salvar: null, lerAnterior: async () => anterior, inv: INV });
  assert.equal(estado.pncp.editais, 900);
  assert.equal(estado.pncp.reaproveitadoDe, "2026-11-02T09:23:00.000Z");
  assert.match(estado.pncp.erroAgora, /401/);
  assert.equal(estado.afazer.find((i) => i.id === "bbmnet").volume, 120);
  const semAnterior = await V.rodar({ buscar: async () => { throw new Error("rede"); }, rest: async () => { throw new Error("HTTP 401"); },
    salvar: null, lerAnterior: async () => null, inv: INV });
  assert.equal(semAnterior.pncp.ok, false);
});
