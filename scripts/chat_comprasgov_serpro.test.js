// Testes do robô do Compras.gov pelo Integra Compras (scripts/chat_comprasgov_serpro.js). Sem rede: fetch e banco falsos.
// As mensagens imitam o formato visto na demonstração do Serpro em 03/12/2026 (dataHora sem fuso, categoria em texto).
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { criarCliente, mudancasDoSerpro, naJanela, liberarNoMes, rodar } = require("./chat_comprasgov_serpro");

const ID = "92500105900012026";
const CNPJ = "12345678000190";
const msg = (n, extra = {}) => ({ chaveCompra: { numeroUasg: 925001, idModalidade: 5, numero: 90001, ano: 2026 },
  chaveMensagem: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, texto: `mensagem ${n}`, categoria: "9",
  dataHora: `2026-12-03 10:${String(n).padStart(2, "0")}:00.000`, tipoRemetente: "3", ...extra });
const resp = (status, corpo, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Map(Object.entries(headers)),
  json: async () => corpo, text: async () => JSON.stringify(corpo) });
const semEspera = { esperar: async () => {} };

test("cliente: token guardado até vencer, renovado quando vence e no 401; segredo nunca na URL", async () => {
  let t = 0, tokens = 0;
  const urls = [];
  const fetchImpl = async (url, op) => {
    urls.push(url);
    if (url.endsWith("/token")) {
      tokens += 1;
      assert.equal(op.headers.Authorization, `Basic ${Buffer.from("k:s").toString("base64")}`);
      assert.equal(op.body, "grant_type=client_credentials");
      return resp(200, { access_token: `tok${tokens}`, expires_in: 3600 });
    }
    if (op.headers.Authorization === "Bearer tok2" && tokens === 2 && urls.filter((u) => !u.endsWith("/token")).length === 3) return resp(401, {});
    return resp(404, null);
  };
  const cli = criarCliente({ key: "k", secret: "s", fetchImpl, agora: () => t, ...semEspera });
  await cli.mensagens(ID, "chat");
  await cli.mensagens(ID, "chat");
  assert.equal(tokens, 1, "token reaproveitado dentro da hora");
  t = 3600 * 1000; // venceu
  await cli.mensagens(ID, "chat"); // token 2 -> 401 -> token 3
  assert.equal(tokens, 3);
  assert.ok(urls.every((u) => !u.includes("k:s") && !/[?&](key|secret)=/.test(u)));
});

test("cliente: segue as páginas pelo cabeçalho pages-count, 404 = sem mensagem, 429 pede pausa", async () => {
  const pedidas = [];
  const fetchImpl = async (url) => {
    if (url.endsWith("/token")) return resp(200, { access_token: "x", expires_in: 3600 });
    const u = new URL(url);
    pedidas.push(u.searchParams.get("page"));
    assert.equal(u.searchParams.get("ordem"), "asc");
    assert.equal(u.searchParams.get("desde"), "2026-12-03T10:00:00.000");
    const p = Number(u.searchParams.get("page"));
    return resp(p < 2 ? 206 : 200, [msg(p * 2 + 1), msg(p * 2 + 2)], { "pages-count": "3" });
  };
  const cli = criarCliente({ key: "k", secret: "s", fetchImpl, ...semEspera });
  const todas = await cli.mensagens(ID, "chat", "2026-12-03T10:00:00.000");
  assert.deepEqual(pedidas, ["0", "1", "2"]);
  assert.equal(todas.length, 6);
  const cli404 = criarCliente({ key: "k", secret: "s", ...semEspera,
    fetchImpl: async (url) => (url.endsWith("/token") ? resp(200, { access_token: "x" }) : resp(404, null)) });
  assert.deepEqual(await cli404.mensagens(ID, "diligencia"), []);
  const cli429 = criarCliente({ key: "k", secret: "s", ...semEspera,
    fetchImpl: async (url) => (url.endsWith("/token") ? resp(200, { access_token: "x" }) : resp(429, {})) });
  await assert.rejects(cli429.mensagens(ID, "chat"), (e) => e.pausa === true);
});

test("mudancasDoSerpro: só órgão e sistema, sem CPF, citação do CNPJ e do nome; pregoeiro para outro licitante avisa e diz", () => {
  const agora = Date.parse("2026-12-03T10:20:00-03:00");
  const lidas = [
    msg(1, { tipoRemetente: "1", texto: "lance do concorrente" }), // fornecedor: nunca entra
    msg(2, { texto: "Sr. fornecedor, CPF 123.456.789-09, envie a proposta", identificadorRemetente: "11122233344" }),
    msg(3, { tipoRemetente: "0", categoria: "2", texto: "O item 1 foi aberto. Solicitamos o envio de lances." }),
    msg(4, { tipoRemetente: "0", categoria: "8", texto: "uma nova diligência foi aberta", identificadorDestinatario: CNPJ }),
    msg(5, { tipoRemetente: "3", texto: "Convoco a outra empresa", identificadorDestinatario: "99999999000199" }),
    msg(6, { texto: "A empresa Alfa Comercio de Alimentos Ltda deve enviar o anexo" }),
  ];
  const r = mudancasDoSerpro(lidas, { idCompra: ID, servico: "diligencia", cnpj: CNPJ, empresa: "ALFA COMERCIO DE ALIMENTOS LTDA", agora });
  assert.equal(r.length, 5);
  assert.ok(r.every((m) => m.fonte === "comprasgov" && m.chave.startsWith("chat|sp:")));
  assert.ok(!JSON.stringify(r).includes("123.456.789-09") && !JSON.stringify(r).includes("11122233344"));
  const [pregoeiro, aberto, paraMim, paraOutro, peloNome] = r;
  assert.equal(pregoeiro.alerta, true);
  assert.equal(pregoeiro.ocorrido_em, "2026-12-03T13:02:00.000Z"); // dataHora sem fuso = Brasília
  assert.match(pregoeiro.resumo, /diligência/);
  assert.equal(aberto.alerta, false, "item aberto para lances é ruído");
  assert.equal(paraMim.detalhe.cita_cnpj, true);
  assert.equal(paraMim.alerta, true);
  assert.equal(paraOutro.alerta, true, "decisão do dono (03/12): toda mensagem do pregoeiro avisa");
  assert.match(paraOutro.resumo, /\(para outro licitante\): "Convoco a outra empresa"/);
  // Mensagem do SISTEMA para outra empresa continua sem aviso.
  const sistemaOutro = mudancasDoSerpro([msg(7, { tipoRemetente: "0", categoria: "8", texto: "uma nova diligência foi aberta", identificadorDestinatario: "99999999000199" })],
    { idCompra: ID, cnpj: CNPJ, agora })[0];
  assert.equal(sistemaOutro.alerta, false);
  assert.equal(peloNome.detalhe.cita_empresa, true);
  assert.match(peloNome.detalhe.link, new RegExp(`compra=${ID}$`));
});

test("mudancasDoSerpro: na 1ª leitura só o recente alerta (histórico entra calado), depois toda novidade que importa", () => {
  const agora = Date.parse("2026-12-03T12:00:00-03:00");
  const velha = [msg(1)]; // 10:01, quase 2 h antes
  assert.equal(mudancasDoSerpro(velha, { idCompra: ID, primeira: true, agora })[0].alerta, false);
  assert.equal(mudancasDoSerpro(velha, { idCompra: ID, primeira: false, agora })[0].alerta, true);
  const futura = [msg(1, { dataHora: "2026-12-03 14:59:00.000" })]; // se a API mandar UTC, parece futuro: não é "recente"
  assert.equal(mudancasDoSerpro(futura, { idCompra: ID, primeira: true, agora })[0].alerta, false);
});

test("naJanela: modalidade aceita, sessão começando, sem compra encerrada, para depois de N horas sem novidade", () => {
  const inicio = Date.parse("2026-12-03T09:00:00-03:00");
  const l = { id_compra: ID, encerramento_propostas: new Date(inicio).toISOString(), situacao: "Divulgada no PNCP" };
  assert.equal(naJanela(l, null, inicio - 5 * 60000), true);
  assert.equal(naJanela(l, null, inicio - 30 * 60000), false, "cedo demais");
  assert.equal(naJanela({ ...l, id_compra: "92500101900012026" }, null, inicio), false, "modalidade 01 fora da API");
  assert.equal(naJanela({ ...l, situacao: "Revogada" }, null, inicio), false);
  assert.equal(naJanela({ ...l, itens: { 1: "Homologado", 2: "Deserto" } }, null, inicio), false, "todos os itens com resultado final");
  assert.equal(naJanela({ ...l, itens: { 1: "Homologado", 2: "Em Andamento" } }, null, inicio), true, "item ainda em disputa");
  assert.equal(naJanela(l, null, inicio + 73 * 3600000), true, "fim de semana parado não tira o pregão da leitura");
  assert.equal(naJanela(l, null, inicio + 16 * 24 * 3600000), false, "15 dias depois da sessão");
  assert.equal(naJanela(l, { visto_em: new Date(inicio + 70 * 3600000).toISOString() }, inicio + 73 * 3600000), true);
  assert.equal(naJanela({ ...l, encerramento_propostas: null }, null, inicio), false);
});

test("liberarNoMes: conta compra distinta, respeita o teto, compra já contada segue livre, zera na virada do mês", () => {
  const e = { mes: null, compras: {}, cursores: {} };
  const dez = Date.parse("2026-12-03T12:00:00-03:00");
  assert.deepEqual(liberarNoMes(e, ["a", "b"], dez, 2), { liberadas: ["a", "b"], barradas: [] });
  assert.deepEqual(liberarNoMes(e, ["a", "c"], dez, 2), { liberadas: ["a"], barradas: ["c"] });
  assert.equal(Object.keys(e.compras).length, 2);
  const jan = Date.parse("2027-01-01T00:30:00-03:00");
  assert.deepEqual(liberarNoMes(e, ["c"], jan, 2), { liberadas: ["c"], barradas: [] });
  assert.deepEqual(e.historico, { "2026-12": 2 });
  assert.equal(e.mes, "2027-01");
});

// Banco falso: devolve o monitor e os processos e guarda o que foi gravado.
function bancoFalso(monitor, procs) {
  const gravadas = [], patches = [];
  const vistas = new Set();
  const rest = async (caminho, op = {}) => {
    if (caminho.startsWith("operacao_monitor_processos?select")) return { json: async () => monitor };
    if (caminho.startsWith("operacao_processos?")) return { json: async () => procs };
    if (caminho.startsWith("operacao_monitor_mudancas")) {
      const novas = JSON.parse(op.body).filter((m) => !vistas.has(`${m.processo_id}|${m.chave}`));
      novas.forEach((m) => vistas.add(`${m.processo_id}|${m.chave}`));
      gravadas.push(...novas);
      return { json: async () => novas };
    }
    if (op.method === "PATCH") { patches.push(JSON.parse(op.body)); return {}; }
    throw new Error(`inesperado: ${caminho}`);
  };
  return { rest, gravadas, patches };
}

test("rodar: vários clientes no mesmo pregão = 1 consulta por volta; teto barra compra nova e avisa 1 vez", async () => {
  const agora = Date.parse("2026-12-03T10:20:00-03:00");
  const sessao = new Date(agora - 3600000).toISOString();
  const monitor = [
    { processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", id_compra: ID, encerramento_propostas: sessao },
    { processo_id: "p2", organizacao_id: "o2", empresa_id: "e2", id_compra: ID, encerramento_propostas: sessao },
    { processo_id: "p3", organizacao_id: "o3", empresa_id: "e3", id_compra: "15800005000072026", encerramento_propostas: sessao },
  ];
  const procs = ["p1", "p2", "p3"].map((id, i) => ({ id, criado_por: `u${i}`, operacao_empresas: { cnpj: i === 0 ? CNPJ : null, razao_social: "X" } }));
  const { rest, gravadas } = bancoFalso(monitor, procs);
  const consultas = [];
  const cliente = { chamadas: 0, mensagens: async (id, servico, desde) => { consultas.push(`${id}/${servico}/${desde || ""}`);
    return servico === "chat" ? [msg(19, { identificadorDestinatario: CNPJ, texto: "envie a proposta" })] : []; } };
  let estado = null;
  const avisos = [];
  const deps = { rest, cliente, agora: () => agora, maxMes: 1, lerEstado: async () => estado,
    salvarEstado: async (e) => { estado = JSON.parse(JSON.stringify(e)); }, avisarTeto: async (m) => avisos.push(m) };
  const c = await rodar(deps);
  assert.deepEqual(consultas, [`${ID}/chat/`, `${ID}/diligencia/`], "1 compra, 2 serviços, 1 vez só");
  assert.equal(c.barradas, 1);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /teto de 1 compras/);
  assert.deepEqual(gravadas.map((g) => g.processo_id), ["p1", "p2"]);
  assert.ok(gravadas.every((g) => g.tipo === "chat" && g.fonte === "comprasgov"));
  assert.equal(gravadas[0].alerta, true, "cita o CNPJ do cliente p1 e é recente");
  assert.equal(gravadas[1].alerta, true, "para p2 é do pregoeiro a outra empresa: avisa, e o texto diz");
  assert.match(gravadas[1].resumo, /para outro licitante/);
  assert.equal(estado.cursores[ID].chat, "2026-12-03T10:19:00.000");
  assert.deepEqual(Object.keys(estado.compras), [ID]);

  // Segunda volta: lê desde o cursor, mensagem repetida não grava de novo, teto não avisa de novo.
  const c2 = await rodar(deps);
  assert.equal(consultas[2], `${ID}/chat/2026-12-03T10:19:00.000`);
  assert.equal(c2.novas, 0);
  assert.equal(gravadas.length, 2);
  assert.equal(avisos.length, 1);
});

test("sem as chaves do Serpro o robô avisa e sai sem erro", () => {
  const env = { ...process.env, SERPRO_INTEGRA_COMPRAS_KEY: "", SERPRO_INTEGRA_COMPRAS_SECRET: "" };
  const saida = execFileSync(process.execPath, [path.join(__dirname, "chat_comprasgov_serpro.js"), "--vigia", "1"], { env, encoding: "utf8" });
  assert.match(saida, /::warning::Integra Compras sem SERPRO_INTEGRA_COMPRAS_KEY/);
});

// Regressão do pente fino de 03/12: falha na diligência (429) depois de ler o chat não pode avançar o cursor do chat,
// senão as mensagens entre o cursor antigo e a última somem na rodada seguinte.
test("falha no meio da compra não avança o cursor salvo", async () => {
  const S = require("./chat_comprasgov_serpro");
  const agora = Date.parse("2026-12-03T14:00:00Z");
  const id = "15800105000012026";
  let estado = { mes: "2026-12", compras: { [id]: "x" }, cursores: { [id]: { chat: "2026-12-03T10:00:00", lido_em: "2026-12-03T13:55:00Z", visto_em: "2026-12-03T13:55:00Z" } } };
  const rest = async (url) => ({ json: async () => {
    if (url.startsWith("operacao_monitor_processos?select")) return [{ processo_id: "p1", organizacao_id: "o", empresa_id: "e", id_compra: id, situacao: "", encerramento_propostas: "2026-12-03T12:00:00Z" }];
    if (url.startsWith("operacao_processos")) return [{ id: "p1", criado_por: "u", operacao_empresas: { cnpj: "11222333000181", razao_social: "X" } }];
    return [];
  } });
  const cliente = { chamadas: 0, mensagens: async (c, servico) => {
    if (servico === "chat") return [{ chaveMensagem: "m1", tipoRemetente: "3", texto: "Empresa X convocada", dataHora: "2026-12-03 10:55:00.000" }];
    throw Object.assign(new Error("429"), { pausa: true });
  } };
  const c = await S.rodar({ rest, cliente, agora: () => agora, lerEstado: async () => estado,
    salvarEstado: async (e) => { estado = JSON.parse(JSON.stringify(e)); }, avisarTeto: async () => {} });
  assert.equal(c.falhas, 1);
  assert.equal(estado.cursores[id].chat, "2026-12-03T10:00:00");
});

// Regressão do teste ao vivo de 03/12 (TRE-AM, Concorrência): o PNCP trazia 27/11 (fim das propostas) e a sessão era
// 03/12 15h, digitada em Processos. O vigia ignorava a compra até a data ser trocada à mão no monitor.
test("sessão do CRM mais tarde que a do PNCP: a compra entra na janela e o log não mostra compra, CNPJ nem texto", async () => {
  const S = require("./chat_comprasgov_serpro");
  const agora = Date.parse("2026-12-03T15:05:00-03:00");
  const id = "07000303003232026";
  const caminhos = [];
  const rest = async (url, op = {}) => {
    caminhos.push(url);
    return { json: async () => {
      if (url.includes("data_sessao=lte.")) return [{ id: "p1" }];
      if (url.startsWith("operacao_monitor_processos?select")) return [{ processo_id: "p1", organizacao_id: "o", empresa_id: "e", id_compra: id, situacao: "", encerramento_propostas: "2026-11-27T12:00:00+00:00" }];
      if (url.startsWith("operacao_processos")) return [{ id: "p1", criado_por: "u", data_sessao: "2026-12-03T18:00:00+00:00", operacao_empresas: { cnpj: CNPJ, razao_social: "Tendencia Teste Ltda" } }];
      if (url.startsWith("operacao_monitor_mudancas")) return JSON.parse(op.body);
      return [];
    } };
  };
  const cliente = { chamadas: 0, mensagens: async (c, servico) => (servico === "chat"
    ? [{ chaveMensagem: "m1", tipoRemetente: "3", texto: `Segredo do pregão para ${CNPJ}`, dataHora: "2026-12-03 15:03:00.000" }] : []) };
  const logs = [];
  const original = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  let c;
  try {
    c = await S.rodar({ rest, cliente, agora: () => agora, lerEstado: async () => null, salvarEstado: async () => {}, avisarTeto: async () => {} });
  } finally { console.log = original; }
  assert.equal(c.lidos, 1, "a sessão de hoje (CRM) vale mais que o 27/11 do PNCP");
  assert.equal(c.novas, 1);
  assert.ok(caminhos.some((u) => u.includes("processo_id.in.(p1)")), "o processo do CRM entra no filtro do monitor");
  const tudo = logs.join("\n");
  assert.ok(!tudo.includes(id) && !tudo.includes(CNPJ) && !tudo.includes("Segredo") && !tudo.includes("Tendencia"), tudo);

  // Sem a sessão do CRM, a mesma compra com PNCP de mais de 15 dias atrás fica de fora.
  assert.equal(naJanela({ id_compra: id, encerramento_propostas: "2026-11-10T12:00:00+00:00" }, null, agora), false);
  assert.equal(naJanela({ id_compra: id, encerramento_propostas: "2026-11-27T12:00:00+00:00", data_sessao: "2026-12-03T18:00:00+00:00" }, null, agora), true);
});

test("horarioDePregao: dias úteis das 7h às 20h de Brasília", () => {
  const { horarioDePregao } = require("./chat_comprasgov_serpro");
  assert.equal(horarioDePregao(Date.parse("2026-12-07T10:00:00-03:00")), true, "segunda de manhã");
  assert.equal(horarioDePregao(Date.parse("2026-12-07T06:59:00-03:00")), false);
  assert.equal(horarioDePregao(Date.parse("2026-12-07T20:00:00-03:00")), false);
  assert.equal(horarioDePregao(Date.parse("2026-12-05T10:00:00-03:00")), false, "sábado");
  assert.equal(horarioDePregao(Date.parse("2026-12-06T10:00:00-03:00")), false, "domingo");
});
