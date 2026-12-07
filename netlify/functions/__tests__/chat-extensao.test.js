const test = require("node:test");
const assert = require("node:assert/strict");
const { validar, mudancas, processosDoUsuario, processosDaCompra, semRepetidas } = require("../chat-extensao");

const LINK = "https://bllcompras.com/Process/ProcessView?param1=abc";
const msg = (autor, texto, data_hora = "2026-12-03T10:00:00") => ({ autor, texto, data_hora });

test("validar: só host oficial da plataforma, https; licitante descartado; CPF mascarado; data obrigatória", () => {
  const ok = validar({ plataforma: "bll", link: `${LINK}#x`, mensagens: [msg("Pregoeiro", "Envie a proposta. CPF 123.456.789-09"), msg("EMPRESA X LTDA", "ok")] });
  assert.equal(ok.dados.link, LINK);
  assert.deepEqual(ok.dados.mensagens.map((m) => m.autor), ["Pregoeiro"]);
  assert.match(ok.dados.mensagens[0].texto, /\*\*\*\.\*\*\*\.\*\*\*-\*\*/);
  for (const ruim of [
    { plataforma: "xyz", link: LINK, mensagens: [msg("Pregoeiro", "a")] },
    { plataforma: "bll", link: "https://bllcompras.com.evil.com/x", mensagens: [msg("Pregoeiro", "a")] },
    { plataforma: "bll", link: "http://bllcompras.com/x", mensagens: [msg("Pregoeiro", "a")] },
    { plataforma: "bnc", link: LINK, mensagens: [msg("Pregoeiro", "a")] }, // host de outra plataforma
    { plataforma: "bll", link: LINK, mensagens: [] },
    { plataforma: "bll", link: LINK, mensagens: [msg("Pregoeiro", "a", "03/12/2026 10:00")] },
    { plataforma: "bll", link: LINK, mensagens: Array.from({ length: 101 }, () => msg("Pregoeiro", "a")) },
    null, [],
  ]) assert.ok(validar(ruim).erro, JSON.stringify(ruim)?.slice(0, 80));
});

test("mudancas: pregoeiro alerta; Sistema só quando muda o rumo; antiga não alerta; chave estável; cita CNPJ", () => {
  const processo = { id: "p1", organizacao_id: "o1", empresa_id: "e1", operacao_empresas: { cnpj: "11222333000181" } };
  const agora = Date.parse("2026-12-03T10:10:00-03:00");
  const [a, b, c, d, e] = mudancas([msg("Pregoeiro", "Bom dia"), msg("Sistema", "Lote 2 aberto"), msg("Sistema", "Sessão suspensa"),
    msg("Pregoeiro", "velha", "2026-12-03T09:00:00"), msg("Sistema", "Empresa 11.222.333/0001-81 arrematante")], { processo, link: LINK, agora });
  assert.deepEqual([a.alerta, b.alerta, c.alerta, d.alerta, e.alerta], [true, false, true, false, true]);
  assert.equal(e.detalhe.cita_cnpj, true);
  assert.equal(a.fonte, "extensao");
  assert.equal(a.chave, mudancas([msg("Pregoeiro", "Bom dia")], { processo, link: LINK, agora }).at(0).chave);
});

test("processosDoUsuario: só organizações do usuário, empresa restrita respeitada e link exato", async () => {
  const consultas = [];
  const ler = async (c) => {
    consultas.push(c);
    if (c.startsWith("operacao_membros")) return [{ organizacao_id: "o1", empresa_id: null }, { organizacao_id: "o2", empresa_id: "e2" }];
    return [
      { id: "p1", organizacao_id: "o1", empresa_id: "e1", url_origem: LINK },
      { id: "p2", organizacao_id: "o2", empresa_id: "e9", url_origem: LINK }, // empresa fora do papel do usuário
      { id: "p3", organizacao_id: "o2", empresa_id: "e2", url_origem: ` ${LINK} ` },
      { id: "p4", organizacao_id: "o1", empresa_id: "e1", url_origem: `${LINK}x` },
      { id: "p5", organizacao_id: "o3", empresa_id: "e1", url_origem: LINK }, // organização de outro cliente
    ];
  };
  const r = await processosDoUsuario("u1", LINK, ler);
  assert.deepEqual(r.map((p) => p.id), ["p1", "p3"]);
  assert.match(consultas[1], /organizacao_id=in\.\(o1,o2\)/);
  assert.deepEqual(await processosDoUsuario("u2", LINK, async () => []), []);
  // Membro só de leitura não grava nem dispara aviso, mesmo se a consulta devolver a linha dele.
  const soLeitura = async (c) => c.startsWith("operacao_membros")
    ? [{ organizacao_id: "o1", empresa_id: null, papel: "leitura" }]
    : [{ id: "p1", organizacao_id: "o1", empresa_id: "e1", url_origem: LINK }];
  assert.deepEqual(await processosDoUsuario("u3", LINK, soLeitura), []);
  assert.match(consultas[0], /papel=neq\.leitura/);
});

test("validar comprasgov: só o host oficial com compra de 17 dígitos; link vira o da página de acompanhamento", () => {
  const COMPRA = "19302805900082025";
  const ok = validar({ plataforma: "comprasgov", link: `https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/seguro/fornecedor/disputa?compra=${COMPRA}&x=1#chat`, mensagens: [msg("Pregoeiro", "Bom dia")] });
  assert.equal(ok.dados.idCompra, COMPRA);
  assert.equal(ok.dados.link, `https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=${COMPRA}`);
  for (const link of [
    `https://cnetmobile.estaleiro.serpro.gov.br.evil.com/x?compra=${COMPRA}`,
    `http://cnetmobile.estaleiro.serpro.gov.br/x?compra=${COMPRA}`,
    "https://cnetmobile.estaleiro.serpro.gov.br/x?compra=123",
    `https://cnetmobile.estaleiro.serpro.gov.br/x?compra=${COMPRA}&compra=${COMPRA}`,
    `https://cnetmobile.estaleiro.serpro.gov.br/x?compra=${COMPRA}),id.neq.(0`,
  ]) assert.ok(validar({ plataforma: "comprasgov", link, mensagens: [msg("Pregoeiro", "a")] }).erro, link);
});

test("processosDaCompra: acha pelo monitor ou pelo link do CRM, só nas organizações e empresa do usuário, nunca leitura", async () => {
  const consultas = [];
  const ler = async (c) => {
    consultas.push(c);
    if (c.startsWith("operacao_membros")) return [{ organizacao_id: "o1", empresa_id: "e1" }];
    if (c.startsWith("operacao_monitor_processos")) return [{ processo_id: "p1" }];
    return [{ id: "p1", organizacao_id: "o1", empresa_id: "e1" }, { id: "p2", organizacao_id: "o1", empresa_id: "e9" }, { id: "p3", organizacao_id: "o3", empresa_id: "e1" },
      { id: "p4", organizacao_id: "o1", empresa_id: "e1", url_origem: " https://www.gov.br/compras/pt-br/x?compra=19302805900082025 " },
      { id: "p5", organizacao_id: "o1", empresa_id: "e1", url_origem: "https://cnetmobile.estaleiro.serpro.gov.br/x?compra=193028059000820259" }, // dígito a mais = outra compra
      { id: "p6", organizacao_id: "o1", empresa_id: "e1", url_origem: "https://gov.br.evil.com/x?compra=19302805900082025" },
      { id: "p7", organizacao_id: "o1", empresa_id: "e1", url_origem: "https://x.gov.br/y?q=1&outracompra=19302805900082025" }];
  };
  assert.deepEqual((await processosDaCompra("u1", "19302805900082025", ler)).map((p) => p.id), ["p1", "p4"]);
  assert.match(consultas[1], /id_compra=eq\.19302805900082025&organizacao_id=in\.\(o1\)/);
  assert.match(consultas[2], /or=\(id\.in\.\(p1\),url_origem\.like\.\*compra%3D19302805900082025\*\)/);
  const soLeitura = async (c) => (c.startsWith("operacao_membros") ? [{ organizacao_id: "o1", empresa_id: null, papel: "leitura" }] : [{ id: "p1", organizacao_id: "o1", empresa_id: "e1" }]);
  assert.deepEqual(await processosDaCompra("u3", "19302805900082025", soLeitura), []);
});

test("semRepetidas: mensagem que o robô (Serpro ou monitor) já gravou não entra de novo; a da própria extensão não conta", async () => {
  const longa = `Senhores licitantes, ${"a".repeat(200)}`;
  const ja = [
    { chave: "sp:123", ocorrido_em: "2026-12-03T13:01:00.000Z", resumo: `Mensagem no chat do pregão: "${longa.slice(0, 150)}…"` },
    { chave: "abcdef0123", ocorrido_em: "2026-12-03T13:00:00.000Z", resumo: 'Pregoeiro no chat: "Bom dia a todos"' }, // gravada pela extensão: o banco barra pela chave
    { chave: "sp:124", ocorrido_em: "2026-12-03T13:00:30.000Z", resumo: 'Mensagem no chat do pregão: "Boa tarde, convoco a empresa X"' },
    { chave: "sp:125", ocorrido_em: "2026-12-03T09:00:00.000Z", resumo: 'Mensagem no chat do pregão: "Aguardem"' }, // mesma frase, 4 h antes
    { chave: "sp:126", ocorrido_em: "2026-12-03T13:01:30.000Z", resumo: 'Mensagem no chat do pregão: "Sessão suspensa"' },
    { chave: "sp:127", ocorrido_em: null, resumo: 'Mensagem no chat do pregão: "Sem hora"' },
  ];
  const r = await semRepetidas([msg("Pregoeiro", longa), msg("Pregoeiro", "Bom dia a todos"), msg("Pregoeiro", "Nova"), msg("Pregoeiro", "Boa tarde"),
    msg("Pregoeiro", "Aguardem"), msg("Pregoeiro", "Sessão suspensa"), msg("Pregoeiro", "Sem hora")], "p1", async () => ja);
  assert.deepEqual(r.map((m) => m.texto), ["Bom dia a todos", "Nova", "Boa tarde", "Aguardem", "Sem hora"]);
  assert.equal((await semRepetidas([msg("Pregoeiro", "x")], "p1", async () => null)).length, 1);
});

test("mudancas naHora: marca a linha para os robôs não avisarem a mesma mensagem", () => {
  const processo = { id: "p1", organizacao_id: "o1", empresa_id: "e1" };
  assert.equal(mudancas([msg("Pregoeiro", "oi")], { processo, link: LINK, naHora: true })[0].detalhe.na_hora, true);
  assert.equal("na_hora" in mudancas([msg("Pregoeiro", "oi")], { processo, link: LINK })[0].detalhe, false);
});

test("rota Cloudflare: /api/chat-extensao chega ao handler do chat-extensao", async () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  let fonte = fs.readFileSync(require.resolve("../../../functions/api/[nome].js"), "utf8");
  assert.match(fonte, /import \* as chatExtensao from "\.\.\/\.\.\/netlify\/functions\/chat-extensao\.js";/);
  let chamado = 0;
  const escopo = { Response, process: { env: {} }, executarHandler: async (h) => h() };
  for (const m of fonte.matchAll(/import \* as (\w+) from "([^"]+)";/g)) escopo[m[1]] = m[1] === "chatExtensao" ? { handler: () => { chamado++; return new Response("ok"); } } : {};
  fonte = fonte.replace(/^import .*;$/gm, "").replace("export async function onRequest", "async function onRequest");
  vm.createContext(escopo);
  vm.runInContext(fonte, escopo);
  const r = await escopo.onRequest({ params: { nome: "chat-extensao" }, env: {}, request: new Request("https://x.test/api/chat-extensao") });
  assert.equal(await r.text(), "ok");
  assert.equal(chamado, 1);
});

// Handler inteiro com a rede trocada: login, cadastro e plano aprovados; o banco responde por tabela.
async function comHandler(rodar, { porMinuto = 1 } = {}) {
  const original = { fetch: global.fetch, chave: process.env.SUPABASE_SERVICE_ROLE_KEY, vapid: process.env.VAPID_CHAVE_PUBLICA, zepto: process.env.ZEPTOMAIL_TOKEN };
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-teste";
  delete process.env.VAPID_CHAVE_PUBLICA; delete process.env.ZEPTOMAIL_TOKEN;
  const pedidos = [];
  global.fetch = async (url, o = {}) => {
    const u = String(url); pedidos.push(u);
    const json = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.includes("/auth/v1/user")) return json({ id: "u1", email: "a@exemplo.test" });
    if (u.includes("/rpc/incrementar_uso_ip")) return json(JSON.parse(o.body).p_funcao.startsWith("chat-extensao@") ? porMinuto : 1);
    if (u.includes("/rpc/")) return json(u.includes("consumir_uso_plano") ? { permitido: true, ok: true, usado: 1 } : 1);
    if (u.includes("/clientes?")) return json([{ id: "u1", status: "aprovado", plano: "empresa", teste_ate: null, acesso_ate: "2099-01-01" }]);
    if (u.includes("operacao_membros")) return json([{ organizacao_id: "o1", usuario_id: "u1", empresa_id: null, papel: "dono" }]);
    if (u.includes("operacao_monitor_processos")) return json([{ processo_id: "p1" }]);
    if (u.includes("operacao_monitor_mudancas") && o.method === "POST") return json(JSON.parse(o.body).map((l, i) => ({ id: `m${i}`, ...l })));
    if (u.includes("operacao_monitor_mudancas")) return json([]);
    if (u.includes("operacao_processos")) return json([{ id: "p1", organizacao_id: "o1", empresa_id: "e1", criado_por: "u1" }]);
    return json([]);
  };
  try { return await rodar(pedidos); } finally {
    global.fetch = original.fetch;
    for (const [k, v] of [["SUPABASE_SERVICE_ROLE_KEY", original.chave], ["VAPID_CHAVE_PUBLICA", original.vapid], ["ZEPTOMAIL_TOKEN", original.zepto]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const pedidoGov = () => { const d = new Date(Date.now() - 3 * 3600000 - 60000).toISOString().slice(0, 19); // 1 min atrás, hora de Brasília
  return { httpMethod: "POST", headers: { authorization: "Bearer t", origin: "https://licitaplena.com.br" },
    body: JSON.stringify({ plataforma: "comprasgov", link: "https://cnetmobile.estaleiro.serpro.gov.br/x?compra=19302805900082025", mensagens: [msg("Pregoeiro", "Convoco a empresa", d)] }) }; };

test("handler: com waitUntil (Cloudflare) responde logo depois de gravar e o aviso segue ao fundo; sem ele espera o aviso", async () => {
  const { handler } = require("../chat-extensao");
  await comHandler(async () => {
    const fundo = [];
    const r = await handler(pedidoGov(), { waitUntil: (p) => fundo.push(p) });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(JSON.parse(r.body), { ok: true, processos: 1, novas: 1 });
    assert.equal(fundo.length, 1, "o aviso foi entregue ao waitUntil");
    assert.deepEqual(await fundo[0], { push: 0, email: 0 });
    const semFundo = JSON.parse((await handler(pedidoGov())).body);
    assert.deepEqual(semFundo, { ok: true, processos: 1, novas: 1, avisos: { push: 0, email: 0 } });
  });
});

test("handler: mais de 20 chamadas por minuto da mesma conta recebe 429 e nada é gravado", async () => {
  const { handler } = require("../chat-extensao");
  await comHandler(async (pedidos) => {
    const r = await handler(pedidoGov(), {});
    assert.equal(r.statusCode, 429);
    assert.ok(!pedidos.some((u) => u.includes("operacao_monitor_mudancas")));
  }, { porMinuto: 21 });
});
