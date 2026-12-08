const test = require("node:test");
const assert = require("node:assert/strict");
const { validar, validarUfs, ufsDaBusca, juntarLotes, montarConsulta, montarBusca, handler, coberturaDoTipo } = require("../prospeccao");

const AGORA = Date.parse("2026-11-19T15:00:00Z"); // 12h em Brasília

test("validar: tipo obrigatório, UF e período fechados, CATMAT só dígitos", () => {
  assert.match(validar({}).erro, /tipo/);
  assert.match(validar({ tipo: "edital" }).erro, /tipo/);
  assert.match(validar({ tipo: "pca", uf: "XX" }).erro, /UF/);
  assert.match(validar({ tipo: "pca", dias: "999" }).erro, /Período/);
  assert.match(validar({ tipo: "pca", catmat: "12a" }).erro, /dígitos/);
  assert.deepEqual(validar({ tipo: "ata", uf: "am", catmat: "269941", dias: "90" }), { tipo: "ata", ufs: ["AM"], palavras: [], frases: [], catmat: "269941", dias: 90 });
});

test("validar: palavras sem acento e sem sintaxe do PostgREST; curtas e repetidas caem", () => {
  const f = validar({ tipo: "contrato", palavras: "Café, CAFE, ab, limpeza),or=(id.eq.1, papel A4*" });
  assert.deepEqual(f.palavras, ["cafe", "limpeza", "or id eq 1", "papel a4"]);
});

test("montarConsulta: janela hoje..hoje+dias por data_ref, filtros e limite+1", () => {
  const u = new URL(montarConsulta(validar({ tipo: "contrato", uf: "AM", dias: "180" }), AGORA));
  assert.equal(u.searchParams.get("tipo"), "eq.contrato");
  assert.equal(u.searchParams.get("uf"), "eq.AM");
  assert.deepEqual(u.searchParams.getAll("data_ref"), ["gte.2026-11-19", "lte.2027-05-18"]);
  assert.equal(u.searchParams.get("order"), "data_ref.asc,valor_total.desc.nullslast");
  assert.equal(u.searchParams.get("limit"), "201");
});

test("montarConsulta: ata vigente por mais 30 dias, sem teto; sem UF não filtra UF", () => {
  const u = new URL(montarConsulta(validar({ tipo: "ata", catmat: "269941" }), AGORA));
  assert.deepEqual(u.searchParams.getAll("data_ref"), ["gte.2026-12-19"]);
  assert.equal(u.searchParams.get("uf"), null);
  assert.equal(u.searchParams.get("catmat"), "eq.269941");
});

test("handler: sem sessão responde 401 sem tocar a tabela; método errado 405", async () => {
  const sem = await handler({ httpMethod: "GET", headers: {}, queryStringParameters: { tipo: "pca" } });
  assert.equal(sem.statusCode, 401);
  const post = await handler({ httpMethod: "POST", headers: {} });
  assert.equal(post.statusCode, 405);
});

test("handler: só cadastro aprovado lê a tabela (pendente 403), com o token do próprio usuário", async () => {
  const anterior = global.fetch;
  for (const [status, esperado] of [["pendente", 403], ["aprovado", 200]]) {
    const lidas = [];
    global.fetch = async (url, op = {}) => {
      const u = new URL(url);
      if (u.pathname === "/auth/v1/user") return Response.json({ id: "u1" });
      if (u.pathname === "/rest/v1/clientes") return Response.json([{ status }]);
      lidas.push(`${u.pathname} ${op.headers.Authorization}`);
      return Response.json([]);
    };
    try {
      const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer T" }, queryStringParameters: { tipo: "pca" } });
      assert.equal(r.statusCode, esperado);
      assert.deepEqual(lidas, esperado === 200 ? ["/rest/v1/prospeccao_itens Bearer T", "/rest/v1/dados_robo Bearer T"] : []);
    } finally { global.fetch = anterior; }
  }
});

test("montarBusca: argumentos da RPC buscar_prospeccao com a mesma janela, frases e nível", () => {
  assert.deepEqual(montarBusca(validar({ tipo: "ata", palavras: "papel a4, cafe" }), AGORA, "espec", 17), {
    p_tipo: "ata", p_uf: null, p_catmat: null, p_de: "2026-12-19", p_ate: null, p_frases: [["pape", "a4"], ["cafe"]], p_nivel: "espec", p_limite: 17,
  });
  const b = montarBusca(validar({ tipo: "pca", uf: "sp", catmat: "269941", palavras: "limpeza", dias: "180" }), AGORA);
  assert.deepEqual([b.p_uf, b.p_catmat, b.p_de, b.p_ate, b.p_nivel, b.p_limite], ["SP", "269941", "2026-11-19", "2027-05-18", "inicio", 201]);
});

test("handler: com palavras consulta nome antes da especificação, marca so_especificacao e respeita o limite", async () => {
  const anterior = global.fetch;
  const consultas = [];
  global.fetch = async (url, op = {}) => {
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "u1" });
    if (u.pathname === "/rest/v1/clientes") return Response.json([{ status: "aprovado" }]);
    if (u.pathname === "/rest/v1/dados_robo") return Response.json([]);
    // Com palavra a busca vai pela RPC (com o token do usuário), um nível por chamada.
    assert.equal(u.pathname, "/rest/v1/rpc/buscar_prospeccao");
    assert.equal(op.method, "POST");
    assert.equal(op.headers.Authorization, "Bearer T");
    assert.match(u.searchParams.get("select"), /^id,tipo,/);
    const { p_nivel: nivel, p_frases } = JSON.parse(op.body);
    assert.deepEqual(p_frases, [["pape", "a4"]]);
    consultas.push(nivel);
    return Response.json([{ id: `${nivel}1`, coletado_em: "2026-11-19" }]);
  };
  try {
    const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer T" }, queryStringParameters: { tipo: "ata", palavras: "papel a4" } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(consultas, ["inicio", "nome", "espec"]);
    const { linhas } = JSON.parse(r.body);
    assert.deepEqual(linhas.map((l) => [l.id, !!l.so_especificacao]), [["inicio1", false], ["nome1", false], ["espec1", true]]);
  } finally { global.fetch = anterior; }
});

test("handler: nível seguinte que estoura o tempo devolve o que já achou (parcial), primeiro nível falhando continua 503", async () => {
  const anterior = global.fetch;
  const rodar = async (falhaEm) => {
    global.fetch = async (url, op = {}) => {
      const u = new URL(url);
      if (u.pathname === "/auth/v1/user") return Response.json({ id: "u1" });
      if (u.pathname === "/rest/v1/clientes") return Response.json([{ status: "aprovado" }]);
      if (u.pathname === "/rest/v1/dados_robo") return Response.json([]);
      const { p_nivel: nivel } = JSON.parse(op.body);
      if (nivel === falhaEm) return new Response("{}", { status: 500 });
      return Response.json([{ id: `${nivel}1`, coletado_em: "2026-11-19" }]);
    };
    return handler({ httpMethod: "GET", headers: { authorization: "Bearer T" }, queryStringParameters: { tipo: "pca", palavras: "limpeza" } });
  };
  try {
    const r = await rodar("nome");
    assert.equal(r.statusCode, 200);
    const corpo = JSON.parse(r.body);
    assert.deepEqual(corpo.linhas.map((l) => l.id), ["inicio1"]);
    assert.equal(corpo.truncado, true);
    assert.equal((await rodar("inicio")).statusCode, 503);
  } finally { global.fetch = anterior; }
});

test("busca: acento, plural/singular e palavras fora de ordem viram o mesmo filtro", () => {
  const frases = (t) => validar({ tipo: "pca", palavras: t }).frases;
  assert.deepEqual(frases("construção"), [["construc"]]);
  assert.deepEqual(frases("CONSTRUÇÕES"), [["construc"]]);
  assert.deepEqual(frases("limpezas"), frases("limpeza"));
  assert.deepEqual(frases("papéis"), frases("papel"));
  assert.deepEqual(frases("materiais de expediente"), [["materia", "expediente"]]);
  assert.deepEqual(frases("computadores"), [["computador"]]);
  // Ordem não importa: cada palavra vira um ILIKE na função buscar_prospeccao e a frase é o AND delas.
  assert.deepEqual(frases("limpeza material"), [["limpeza", "materia"]]);
  assert.deepEqual(frases("material de limpeza"), [["materia", "limpeza"]]);
  // Número (CATMAT digitado na caixa de palavras) e palavra curta ficam como estão.
  assert.deepEqual(frases("papel a4 269941"), [["pape", "a4", "269941"]]);
});

test("coberturaDoTipo: junta os grupos do robô, só o tipo pedido; IRP vira BR", () => {
  const blobs = [
    { dado: { etapas: { "AM:pca": { concluidaEm: "2026-11-23T10:00:00Z", linhas: 12, emAndamento: false }, "AM:ata": { concluidaEm: "x" }, irp: { concluidaEm: "2026-11-23T09:00:00Z" } } } },
    { dado: { etapas: { "SP:pca": { concluidaEm: null, emAndamento: true }, "XX:pca": { concluidaEm: "y" } } } },
  ];
  assert.deepEqual(coberturaDoTipo(blobs, "pca"), {
    AM: { concluidaEm: "2026-11-23T10:00:00Z", emAndamento: false, linhas: 12 },
    SP: { concluidaEm: null, emAndamento: true, linhas: null },
  });
  assert.deepEqual(Object.keys(coberturaDoTipo(blobs, "irp")), ["BR"]);
  assert.deepEqual(coberturaDoTipo(null, "pca"), {});
});

test("handler: devolve a cobertura do tipo; sem ela (policy ausente) a busca segue com cobertura nula", async () => {
  const anterior = global.fetch;
  const casos = [
    [[{ dado: { etapas: { "AM:pca": { concluidaEm: "2026-11-23T10:00:00Z" } } } }], { AM: { concluidaEm: "2026-11-23T10:00:00Z", emAndamento: false, linhas: null } }],
    [null, null],
  ];
  for (const [resposta, esperado] of casos) {
    global.fetch = async (url) => {
      const u = new URL(url);
      if (u.pathname === "/auth/v1/user") return Response.json({ id: "u1" });
      if (u.pathname === "/rest/v1/clientes") return Response.json([{ status: "aprovado" }]);
      if (u.pathname === "/rest/v1/dados_robo") {
        assert.equal(u.searchParams.get("chave"), "like.prospeccao_cobertura_*");
        return resposta ? Response.json(resposta) : new Response("{}", { status: 401 });
      }
      return Response.json([]);
    };
    try {
      const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer T" }, queryStringParameters: { tipo: "pca", uf: "AM" } });
      assert.equal(r.statusCode, 200);
      assert.deepEqual(JSON.parse(r.body).cobertura, esperado);
    } finally { global.fetch = anterior; }
  }
});

test("validarUfs: lista válida, inválida, vazia, repetida e as 27", () => {
  assert.deepEqual(validarUfs("am, PA,rr"), ["AM", "PA", "RR"]);
  assert.deepEqual(validarUfs("AM,am,PA,AM"), ["AM", "PA"], "repetida conta uma vez");
  for (const vazio of [undefined, null, "", "  "]) assert.deepEqual(validarUfs(vazio), [], "vazio = todas");
  for (const ruim of ["XX", "AM,XX", "AM,", ",AM", "AM;PA", "AMPA", "AM,P", "AM),or=(id.eq.1", "AM,PA".repeat(40)]) assert.equal(validarUfs(ruim), null, ruim);
  const todas = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");
  assert.deepEqual(validarUfs(todas.join(",")), [], "as 27 = todas");
  assert.match(validar({ tipo: "pca", uf: "AM,XX" }).erro, /UF/);
  assert.deepEqual(validar({ tipo: "pca", uf: "am,pa" }).ufs, ["AM", "PA"]);
});

test("várias UFs: sem palavra vira in.(...) no PostgREST; com palavra, uma chamada por UF", () => {
  const f = validar({ tipo: "pca", uf: "AM,PA", palavras: "limpeza" });
  assert.equal(new URL(montarConsulta(f, AGORA)).searchParams.get("uf"), "in.(AM,PA)");
  assert.deepEqual(ufsDaBusca(f), ["AM", "PA"]);
  assert.equal(montarBusca(f, AGORA, "inicio", 201, "PA").p_uf, "PA");
  assert.deepEqual(ufsDaBusca(validar({ tipo: "pca", uf: "AM" })), ["AM"]);
  assert.deepEqual(ufsDaBusca(validar({ tipo: "pca" })), [null]);
  // Mais de 5 UFs: uma chamada só, sem UF (o handler descarta as não marcadas), para não multiplicar consultas no banco.
  const muitas = validar({ tipo: "pca", uf: "AC,AL,AM,AP,BA,CE,DF,ES,GO,MA,MG,MS,MT,PA,PB,PE,PI" });
  assert.deepEqual(ufsDaBusca(muitas), [null]);
  assert.equal(montarBusca(muitas, AGORA).p_uf, null);
});

test("juntarLotes: ordem do banco (data crescente, valor decrescente, nulo por último) e corte no limite", () => {
  const am = [{ id: 1, data_ref: "2026-12-01", valor_total: 10 }, { id: 2, data_ref: "2026-12-03", valor_total: null }];
  const pa = [{ id: 3, data_ref: "2026-12-01", valor_total: 50 }, { id: 4, data_ref: "2026-12-03", valor_total: 5 }];
  assert.deepEqual(juntarLotes([am, pa], 10).map((l) => l.id), [3, 1, 4, 2]);
  assert.deepEqual(juntarLotes([am, pa], 2).map((l) => l.id), [3, 1]);
});

test("handler: busca com palavra em duas UFs chama o banco uma vez por UF e por nível e junta o resultado", async () => {
  const anterior = global.fetch;
  const pedidos = [];
  global.fetch = async (url, opcoes) => {
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user") return Response.json({ id: "u1" });
    if (u.pathname === "/rest/v1/clientes") return Response.json([{ status: "aprovado" }]);
    if (u.pathname === "/rest/v1/dados_robo") return Response.json([]);
    const corpo = JSON.parse(opcoes.body);
    pedidos.push(`${corpo.p_nivel}:${corpo.p_uf}`);
    return Response.json(corpo.p_nivel === "inicio" ? [{ id: corpo.p_uf, uf: corpo.p_uf, data_ref: corpo.p_uf === "PA" ? "2026-12-01" : "2026-12-02", valor_total: 1, coletado_em: "2026-12-01" }] : []);
  };
  try {
    const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer T" }, queryStringParameters: { tipo: "pca", uf: "AM,PA", palavras: "limpeza" } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(pedidos.sort(), ["espec:AM", "espec:PA", "inicio:AM", "inicio:PA", "nome:AM", "nome:PA"]);
    assert.deepEqual(JSON.parse(r.body).linhas.map((l) => l.id), ["PA", "AM"]);
  } finally { global.fetch = anterior; }
});
