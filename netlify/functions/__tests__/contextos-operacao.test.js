// Catálogo do sistema CRM: só devolve o que o token do usuário permite, recusa sem token e não aprovado.
// O REST fictício imita a RLS: cada token só enxerga linhas da própria organização.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { handler, situacaoCertidao, diasDoPrazo, diaBrasilia, idDoToken } = require("../contextos-operacao");

const U = "11111111-1111-4111-8111-111111111111";
const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001", ORG_B = "bbbbbbbb-0000-4000-8000-000000000001";
const EMP_A = "aaaaaaaa-0000-4000-8000-000000000002", EMP_A2 = "aaaaaaaa-0000-4000-8000-000000000003";
const EMP_B = "bbbbbbbb-0000-4000-8000-000000000002";
const PROC_A = "aaaaaaaa-0000-4000-8000-000000000004", PROC_A2 = "aaaaaaaa-0000-4000-8000-000000000005";
const PROC_B = "bbbbbbbb-0000-4000-8000-000000000004";

function banco() {
  return {
    clientes: [{ id: U, status: "aprovado" }],
    operacao_membros: [{ usuario_id: U, organizacao_id: ORG_A, empresa_id: EMP_A, papel: "operador" }],
    operacao_empresas: [
      { id: EMP_A, organizacao_id: ORG_A, razao_social: "A", ativo: true },
      { id: EMP_A2, organizacao_id: ORG_A, razao_social: "A2", ativo: true },
      { id: EMP_B, organizacao_id: ORG_B, razao_social: "B", ativo: true },
    ],
    operacao_processos: [
      { id: PROC_A, empresa_id: EMP_A, organizacao_id: ORG_A, numero: "10/2026", objeto: "Papel A4", status: "triagem", data_sessao: "2026-12-01T13:00:00+00:00" },
      { id: PROC_A2, empresa_id: EMP_A2, organizacao_id: ORG_A, numero: null, objeto: "Toner", status: "preparacao", data_sessao: null },
      { id: PROC_B, empresa_id: EMP_B, organizacao_id: ORG_B, numero: "99/2026", objeto: "Segredo B", status: "triagem", data_sessao: null },
    ],
    operacao_documentos: [],
    operacao_prazos_processo: [],
    operacao_agenda: [],
    operacao_contratos_publicos: [],
  };
}

function filtrar(linhas, sp) {
  let r = linhas;
  for (const [k, v] of sp) {
    if (k === "select" || k === "order") continue;
    if (v.startsWith("eq.")) r = r.filter((l) => String(l[k]) === v.slice(3));
    else if (v.startsWith("neq.")) r = r.filter((l) => String(l[k]) !== v.slice(4));
    else if (v.startsWith("in.(")) { const lista = v.slice(4, -1).split(","); r = r.filter((l) => lista.includes(String(l[k]))); }
    else if (v === "is.null") r = r.filter((l) => l[k] === null || l[k] === undefined);
    // Faixas de data (gte/lt/lte) podem repetir a coluna: o laço recebe cada uma.
    else if (/^(gte|lt|lte)\./.test(v)) {
      const [op, valor] = [v.slice(0, v.indexOf(".")), v.slice(v.indexOf(".") + 1)];
      const d = (l) => Date.parse(l[k]) - Date.parse(valor);
      r = r.filter((l) => (op === "gte" ? d(l) >= 0 : op === "lt" ? d(l) < 0 : d(l) <= 0));
    }
  }
  return r;
}

// RLS fictícia: org do usuário via membros; cada tabela só mostra linhas dessa org.
function instalarFetch(b, { linhas } = {}) {
  const chamadas = [];
  global.fetch = async (url, op = {}) => {
    const u = new URL(url), h = op.headers || {};
    chamadas.push({ caminho: u.pathname, auth: h.Authorization, apikey: h.apikey });
    if (u.pathname === "/auth/v1/user") return h.Authorization === "Bearer TOKEN-U" ? Response.json({ id: U }) : new Response("{}", { status: 401 });
    if (h.Authorization !== "Bearer TOKEN-U") return new Response("[]", { status: 401 });
    const tabela = u.pathname.replace("/rest/v1/", "");
    const orgs = b.operacao_membros.filter((m) => m.usuario_id === U).map((m) => m.organizacao_id);
    const visiveis = tabela === "clientes" ? b.clientes.filter((c) => c.id === U)
      : tabela === "operacao_membros" ? b.operacao_membros.filter((m) => m.usuario_id === U)
      : b[tabela].filter((l) => orgs.includes(l.organizacao_id));
    if (linhas && tabela === "operacao_processos") return Response.json(Array.from({ length: linhas }, () => b.operacao_processos[0]));
    return Response.json(filtrar(visiveis, u.searchParams));
  };
  return chamadas;
}

const evento = (headers = { authorization: "Bearer TOKEN-U" }, httpMethod = "GET") => ({ httpMethod, headers });

async function comFetch(fn) {
  const anterior = global.fetch;
  try { return await fn(); } finally { global.fetch = anterior; }
}

test("devolve só a empresa do vínculo e seus processos, lendo com o token do usuário", () => comFetch(async () => {
  const chamadas = instalarFetch(banco());
  const r = await handler(evento());
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Cache-Control"], "no-store");
  const corpo = JSON.parse(r.body);
  assert.deepEqual(corpo, { userId: U, empresas: [{ empresaId: EMP_A, razaoSocial: "A" }], contextos: [{ empresaId: EMP_A, processoId: PROC_A, numero: "10/2026", objeto: "Papel A4", status: "triagem", prazo: "2026-12-01T13:00:00+00:00", orgao: "", controle: "" }], certidoes: [], prazos: [], sancoes: [], contratos: [], tarefas: [], parados: [] });
  for (const c of chamadas.filter((x) => x.caminho.startsWith("/rest/"))) {
    assert.equal(c.auth, "Bearer TOKEN-U");
    assert.match(c.apikey, /^sb_publishable_/);
  }
}));

test("membro da organização inteira vê todas as empresas dela, nunca a de outra organização", () => comFetch(async () => {
  const b = banco();
  b.operacao_membros[0].empresa_id = null;
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.empresas.map((e) => e.empresaId).sort(), [EMP_A, EMP_A2].sort());
  assert.deepEqual(corpo.contextos.map((c) => c.processoId).sort(), [PROC_A, PROC_A2].sort());
}));

test("papel leitura ou sem vínculo: lista vazia", () => comFetch(async () => {
  const b = banco();
  b.operacao_membros[0].papel = "leitura";
  instalarFetch(b);
  assert.deepEqual(JSON.parse((await handler(evento())).body), { userId: U, empresas: [], contextos: [], certidoes: [], prazos: [] });
}));

test("sem token recusa com 401 antes de ler o banco; token inválido também", () => comFetch(async () => {
  const chamadas = instalarFetch(banco());
  assert.equal((await handler(evento({}))).statusCode, 401);
  assert.equal(chamadas.length, 0);
  assert.equal((await handler(evento({ authorization: "Bearer OUTRO" }))).statusCode, 401);
  assert.equal(chamadas.some((c) => c.caminho.startsWith("/rest/")), false);
}));

test("cadastro não aprovado recebe 403 sem catálogo", () => comFetch(async () => {
  const b = banco();
  b.clientes[0].status = "pendente";
  const chamadas = instalarFetch(b);
  const r = await handler(evento());
  assert.equal(r.statusCode, 403);
  // Vínculos e empresas saem junto com o cadastro (velocidade), com o token do próprio usuário; o que importa é que
  // nada disso chega na resposta e que a segunda ida (processos, documentos, prazos) nem acontece.
  assert.deepEqual(JSON.parse(r.body), { erro: "Acesso não autorizado." });
  assert.equal(chamadas.some((c) => /operacao_(processos|documentos|prazos_processo|agenda|contratos_publicos)/.test(c.caminho)), false);
}));

// Velocidade (07/12): eram 13 leituras em fila (5 s no ar). Com token JWT de verdade são duas idas ao Supabase.
// Cada "ida" do REST fictício só responde depois que todas as leituras disparadas juntas já saíram.
const jwt = (sub) => "Bearer x." + Buffer.from(JSON.stringify({ sub })).toString("base64url") + ".y";
function contarIdas(b, dono = U) {
  instalarFetch(b);
  const rls = global.fetch;
  const estado = { idas: 0, chamadas: 0 };
  let fila = null;
  global.fetch = (url, op = {}) => {
    estado.chamadas++;
    if (!fila) { fila = []; const minha = fila; globalThis.setImmediate(() => { fila = null; estado.idas++; minha.forEach((f) => f()); }); }
    const aceito = op.headers.Authorization === jwt(dono);
    return new Promise((ok) => fila.push(() => ok(rls(url, { ...op, headers: { ...op.headers, Authorization: aceito ? "Bearer TOKEN-U" : "Bearer OUTRO" } }))));
  };
  return estado;
}

test("velocidade: com token JWT o catálogo inteiro sai em duas idas ao Supabase, com o mesmo resultado", () => comFetch(async () => {
  const b = banco();
  b.operacao_membros[0].empresa_id = null;
  const estado = contarIdas(b);
  const r = await handler(evento({ authorization: jwt(U) }));
  assert.equal(r.statusCode, 200);
  const corpo = JSON.parse(r.body);
  assert.deepEqual(corpo.empresas.map((e) => e.empresaId).sort(), [EMP_A, EMP_A2].sort(), "empresa de outra organização não entra");
  assert.deepEqual(corpo.contextos.map((c) => c.processoId).sort(), [PROC_A, PROC_A2].sort());
  assert.equal(estado.idas, 2);
  assert.equal(idDoToken("Bearer TOKEN-U"), null);
}));

test("velocidade: id forjado no token não adianta nada; sessão inválida recebe 401 e id diferente do validado é ignorado", () => comFetch(async () => {
  const OUTRO = "22222222-2222-4222-8222-222222222222";
  // Token que o Supabase recusa: 401, sem catálogo.
  contarIdas(banco(), OUTRO);
  const recusado = await handler(evento({ authorization: jwt(U) }));
  assert.equal(recusado.statusCode, 401);
  assert.equal(JSON.parse(recusado.body).contextos, undefined);
  // Token aceito cujo "sub" não é o usuário validado: as leituras adiantadas são descartadas e refeitas com o id validado.
  instalarFetch(banco());
  const rls = global.fetch;
  const pedidos = [];
  global.fetch = (url, op = {}) => { pedidos.push(String(url)); return rls(url, { ...op, headers: { ...op.headers, Authorization: "Bearer TOKEN-U" } }); };
  const corpo = JSON.parse((await handler(evento({ authorization: jwt(OUTRO) }))).body);
  assert.equal(corpo.userId, U);
  assert.deepEqual(corpo.empresas.map((e) => e.empresaId), [EMP_A]);
  assert.ok(pedidos.some((p) => p.includes(`clientes?id=eq.${U}`)), "cadastro conferido com o id validado");
}));

test("fonte no limite de linhas falha fechado (503), sem lista truncada; método errado é 405", () => comFetch(async () => {
  instalarFetch(banco(), { linhas: 1000 });
  const r = await handler(evento());
  assert.equal(r.statusCode, 503);
  assert.equal(JSON.parse(r.body).contextos, undefined);
  assert.equal((await handler(evento(undefined, "POST"))).statusCode, 405);
}));

test("processo arquivado não entra no catálogo, nem se a fonte ignorar o filtro", () => comFetch(async () => {
  const b = banco();
  b.operacao_membros[0].empresa_id = null;
  b.operacao_processos[1].status = "arquivado";
  const chamadas = instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.contextos.map((c) => c.processoId), [PROC_A]);
  assert.ok(chamadas.some((c) => c.caminho === "/rest/v1/operacao_processos"));
  // Fonte que devolve o arquivado mesmo assim: o handler descarta de novo.
  const rls = global.fetch;
  global.fetch = async (url, op) => (new URL(url).pathname === "/rest/v1/operacao_processos" ? Response.json([{ ...b.operacao_processos[1] }]) : rls(url, op));
  assert.deepEqual(JSON.parse((await handler(evento())).body).contextos, []);
}));

test("campos de exibição são sempre string e com tamanho limitado", () => comFetch(async () => {
  const b = banco();
  Object.assign(b.operacao_processos[0], { numero: 123, objeto: "x".repeat(900), status: { a: 1 }, data_sessao: undefined });
  instalarFetch(b);
  const [c] = JSON.parse((await handler(evento())).body).contextos;
  assert.deepEqual({ ...c, objeto: c.objeto.length }, { empresaId: EMP_A, processoId: PROC_A, numero: "", objeto: 500, status: "", prazo: "", orgao: "", controle: "" });
}));

// ---- Certidões vencendo e próximos prazos ----
// 18/11/2026 às 23:30 em Brasília (02:30 UTC do dia 19): o "hoje" é o dia 18 de Brasília, não o do UTC.
const AGORA = Date.parse("2026-11-18T23:30:00-03:00");
const HOJE = diaBrasilia(AGORA);
const DOC = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function comRelogio(fn) {
  const anterior = Date.now;
  Date.now = () => AGORA;
  try { return await comFetch(fn); } finally { Date.now = anterior; }
}

test("certidão: vencida, até 30 dias e mais de 30 dias, pelo dia de Brasília", () => {
  assert.deepEqual(situacaoCertidao("2026-11-17", HOJE), { dias: -1, situacao: "vencido" });
  assert.deepEqual(situacaoCertidao("2026-11-18", HOJE), { dias: 0, situacao: "vencendo" }, "vence hoje em Brasília, embora em UTC já seja dia 19");
  assert.deepEqual(situacaoCertidao("2026-12-18", HOJE), { dias: 30, situacao: "vencendo" });
  assert.equal(situacaoCertidao("2026-12-19", HOJE), null, "31 dias fica fora");
  for (const v of [null, undefined, "", "18/11/2026", "2026-11-18T10:00:00Z"]) assert.equal(situacaoCertidao(v, HOJE), null);
});

test("prazo: janela de 30 dias atrás até 7 dias, contada pelo dia de Brasília", () => {
  assert.equal(diasDoPrazo("2026-11-18T03:00:00Z", HOJE), 0, "meia-noite de Brasília já é hoje");
  assert.equal(diasDoPrazo("2026-11-18T02:59:00Z", HOJE), -1, "23h59 de ontem em Brasília já é atrasado");
  assert.equal(diasDoPrazo("2026-10-19T12:00:00-03:00", HOJE), -30);
  assert.equal(diasDoPrazo("2026-10-18T12:00:00-03:00", HOJE), null, "vencido há 31 dias fica fora");
  assert.equal(diasDoPrazo("2026-11-19T02:45:00Z", HOJE), 0, "02h45 UTC do dia 19 ainda é dia 18 em Brasília");
  assert.equal(diasDoPrazo("2026-11-25T10:00:00-03:00", HOJE), 7);
  assert.equal(diasDoPrazo("2026-11-26T03:00:00Z", HOJE), null, "dia 8 fica fora");
  assert.equal(diasDoPrazo("sem data", HOJE), null);
});

function bancoComAlertas() {
  const b = banco();
  b.operacao_membros[0].empresa_id = null; // organização A inteira
  b.operacao_documentos = [
    { id: DOC(1), empresa_id: EMP_A, organizacao_id: ORG_A, tipo: "CND Federal", titulo: null, vencimento: "2026-11-10" },
    { id: DOC(2), empresa_id: EMP_A2, organizacao_id: ORG_A, tipo: "FGTS", titulo: "CRF", vencimento: "2026-12-01" },
    { id: DOC(3), empresa_id: EMP_A, organizacao_id: ORG_A, tipo: "Trabalhista", titulo: null, vencimento: "2027-03-01" },
    { id: DOC(4), empresa_id: EMP_B, organizacao_id: ORG_B, tipo: "Segredo B", titulo: null, vencimento: "2026-11-20" },
  ];
  b.operacao_prazos_processo = [
    { id: DOC(10), organizacao_id: ORG_A, processo_id: PROC_A, categoria: "proposta", titulo: "Prazo de propostas", vencimento: "2026-11-20T13:00:00+00:00", concluido_em: null },
    { id: DOC(11), organizacao_id: ORG_A, processo_id: PROC_A, categoria: "sessao", titulo: "Concluído", vencimento: "2026-11-21T13:00:00+00:00", concluido_em: "2026-11-01T00:00:00+00:00" },
    { id: DOC(12), organizacao_id: ORG_A, processo_id: PROC_A, categoria: "recurso", titulo: "Longe", vencimento: "2026-12-30T13:00:00+00:00", concluido_em: null },
    { id: DOC(13), organizacao_id: ORG_B, processo_id: PROC_B, categoria: "proposta", titulo: "Segredo B", vencimento: "2026-11-20T13:00:00+00:00", concluido_em: null },
  ];
  b.operacao_agenda = [
    { id: DOC(20), organizacao_id: ORG_A, empresa_id: null, categoria: "renovacao", titulo: "Renovar alvará", vencimento: "2026-11-19T12:00:00+00:00", concluido_em: null },
    { id: DOC(21), organizacao_id: ORG_A, empresa_id: EMP_A2, categoria: "entrega", titulo: "Entrega A2", vencimento: "2026-11-22T12:00:00+00:00", concluido_em: null },
    { id: DOC(22), organizacao_id: ORG_B, empresa_id: EMP_B, categoria: "entrega", titulo: "Segredo B", vencimento: "2026-11-19T12:00:00+00:00", concluido_em: null },
  ];
  return b;
}

// Fonte que devolve a tabela inteira (ignora filtros e RLS) para as três tabelas novas.
function fonteSemFiltro(b, trocar = {}) {
  instalarFetch(b);
  const rls = global.fetch;
  global.fetch = async (url, op) => {
    const tabela = new URL(url).pathname.replace("/rest/v1/", "");
    if (trocar[tabela]) return trocar[tabela]();
    if (["operacao_documentos", "operacao_prazos_processo", "operacao_agenda"].includes(tabela)) return Response.json(b[tabela]);
    return rls(url, op);
  };
}

test("certidões e prazos: só da organização do usuário, na janela e em ordem de vencimento", () => comRelogio(async () => {
  instalarFetch(bancoComAlertas());
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.certidoes, [
    { empresaId: EMP_A, tipo: "CND Federal", titulo: "", vencimento: "2026-11-10", dias: -8, situacao: "vencido" },
    { empresaId: EMP_A2, tipo: "FGTS", titulo: "CRF", vencimento: "2026-12-01", dias: 13, situacao: "vencendo" },
  ]);
  assert.deepEqual(corpo.prazos.map((p) => [p.id, p.origem, p.titulo, p.dias, p.processoId]), [
    [DOC(20), "agenda", "Renovar alvará", 1, null],
    [DOC(10), "processo", "Prazo de propostas", 2, PROC_A],
    [DOC(21), "agenda", "Entrega A2", 4, null],
  ]);
  assert.equal(JSON.stringify(corpo).includes("Segredo B"), false);
}));

test("membro de uma empresa só vê certidões e prazos dela, nem a agenda geral da organização", () => comRelogio(async () => {
  const b = bancoComAlertas();
  b.operacao_membros[0].empresa_id = EMP_A2;
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.certidoes.map((c) => c.empresaId), [EMP_A2]);
  assert.deepEqual(corpo.prazos.map((p) => p.titulo), ["Entrega A2"], "prazo do processo da empresa A e agenda sem empresa ficam fora");
}));

test("fonte que ignora filtros não vaza: outra organização, concluído ou fora da janela é descartado", () => comRelogio(async () => {
  fonteSemFiltro(bancoComAlertas());
  const corpo = JSON.parse((await handler(evento())).body);
  assert.equal(JSON.stringify(corpo).includes("Segredo B"), false);
  assert.equal(corpo.prazos.some((p) => p.titulo === "Concluído" || p.titulo === "Longe"), false);
  assert.equal(corpo.certidoes.some((c) => c.tipo === "Trabalhista"), false);
}));

test("bloco no limite de linhas ou com erro vira null; o catálogo continua", () => comRelogio(async () => {
  const b = bancoComAlertas();
  fonteSemFiltro(b, {
    operacao_documentos: () => Response.json(Array.from({ length: 1000 }, () => b.operacao_documentos[0])),
    operacao_agenda: () => new Response("{}", { status: 500 }),
  });
  const r = await handler(evento());
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Cache-Control"], "no-store");
  const corpo = JSON.parse(r.body);
  assert.equal(corpo.certidoes, null);
  assert.equal(corpo.prazos, null);
  assert.equal(corpo.contextos.length, 2);
}));

test("textos de certidão e prazo são string com tamanho limitado", () => comRelogio(async () => {
  const b = bancoComAlertas();
  Object.assign(b.operacao_documentos[0], { tipo: "x".repeat(500), titulo: { a: 1 } });
  Object.assign(b.operacao_agenda[0], { titulo: "y".repeat(900), categoria: 7 });
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.equal(corpo.certidoes[0].tipo.length, 120);
  assert.equal(corpo.certidoes[0].titulo, "");
  assert.equal(corpo.prazos[0].titulo.length, 200);
  assert.equal(corpo.prazos[0].categoria, "");
}));

test("prazo ou compromisso com id que não é uuid fica fora (o id vira UID do .ics no Hoje)", () => comRelogio(async () => {
  const b = bancoComAlertas();
  b.operacao_prazos_processo[0].id = "1; DROP";
  b.operacao_agenda[0].id = 42;
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.prazos.map((p) => p.id), [DOC(21)]);
}));

// Sanções (sancoes_empresas é pública para autenticado: a fonte fictícia devolve o que casa com o filtro).
function fonteSancoes(b, sancoes, status = 200) {
  instalarFetch(b);
  const rls = global.fetch;
  global.fetch = async (url, op) => {
    const u = new URL(url);
    if (u.pathname !== "/rest/v1/sancoes_empresas") return rls(url, op);
    if (status !== 200) return new Response("{}", { status });
    return Response.json(filtrar(sancoes, u.searchParams));
  };
}
const SANCOES = [
  { cadastro: "CEIS", cnpj: "11222333000181", tipo_sancao: "Suspensão", data_inicio: "2025-07-18", data_fim: "2027-07-18", fora_da_lista: false },
  { cadastro: "CEIS", cnpj: "11222333000181", tipo_sancao: "Suspensão", data_inicio: "2020-01-01", data_fim: "2021-01-01", fora_da_lista: false },
  { cadastro: "CNEP", cnpj: "11222333000181", tipo_sancao: "Multa", data_inicio: "2025-01-01", data_fim: null, fora_da_lista: true },
  { cadastro: "CEIS", cnpj: "99888777000166", tipo_sancao: "Inidoneidade", data_inicio: "2025-01-01", data_fim: null, fora_da_lista: false },
];

test("sanções: só vigentes das empresas autorizadas, pelo CNPJ (com máscara), com o texto do selo", () => comRelogio(async () => {
  const b = banco();
  b.operacao_empresas[0].cnpj = "11.222.333/0001-81";
  b.operacao_empresas[2].cnpj = "99888777000166"; // empresa de outra organização sancionada: não aparece
  fonteSancoes(b, SANCOES);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.sancoes, [{ empresaId: EMP_A, cadastro: "CEIS", tipo: "Suspensão", dataFim: "2027-07-18",
    texto: "Empresa com sanção vigente (CEIS) — impedida de contratar até 18/07/2027" }]);
  assert.equal("cnpj" in corpo.empresas[0], false, "CNPJ não volta no catálogo");
}));

test("sanções: sem CNPJ é lista vazia; tabela ausente omite o bloco; outra falha vira null", () => comRelogio(async () => {
  fonteSancoes(banco(), SANCOES);
  assert.deepEqual(JSON.parse((await handler(evento())).body).sancoes, []);
  const b = banco(); b.operacao_empresas[0].cnpj = "11222333000181";
  fonteSancoes(b, SANCOES, 404);
  const semTabela = JSON.parse((await handler(evento())).body);
  assert.equal("sancoes" in semTabela, false);
  assert.ok(Array.isArray(semTabela.contextos) && semTabela.contextos.length > 0, "catálogo continua");
  fonteSancoes(b, SANCOES, 500);
  assert.equal(JSON.parse((await handler(evento())).body).sancoes, null);
}));

// ---- Contratos e pagamentos (etapa 8 da esteira) ----
const CT = (extra) => ({ empresa_id: EMP_A, organizacao_id: ORG_A, processo_id: PROC_A, tipo: "contrato", numero: "00001/2026", vigencia_fim: "2027-01-30",
  valor_global: 1000, valor_empenhado: 500, a_pagar: null, liquidado_sem_pagamento_desde: null, ...extra });
function fonteContratos(b, linhas, status = 200) {
  instalarFetch(b);
  const rls = global.fetch;
  global.fetch = async (url, op) => {
    const u = new URL(url);
    if (u.pathname !== "/rest/v1/operacao_contratos_publicos") return rls(url, op);
    return status === 200 ? Response.json(linhas) : new Response("{}", { status });
  };
}

test("contratos: vence em até 90 dias e pagamento atrasado (mais de 30 dias) viram alerta; o resto não", () => comRelogio(async () => {
  // Hoje em Brasília: 2026-11-18. 2027-01-30 = 73 dias (faixa de 90); 2027-06-01 fora; encerrado não alerta.
  fonteContratos(banco(), [CT({}), CT({ numero: "2", vigencia_fim: "2027-06-01" }), CT({ numero: "3", vigencia_fim: "2026-11-01" }),
    CT({ numero: "4", vigencia_fim: "2027-06-01", a_pagar: 90, liquidado_sem_pagamento_desde: "2026-10-01" }),
    CT({ numero: "5", vigencia_fim: "2027-06-01", a_pagar: 90, liquidado_sem_pagamento_desde: "2026-11-10" }),
    CT({ numero: "6", tipo: "empenho", vigencia_fim: "2026-12-31" }),
    CT({ numero: "7", processo_id: PROC_B, empresa_id: EMP_B })]);
  const { contratos } = JSON.parse((await handler(evento())).body);
  assert.deepEqual(contratos.map((c) => [c.numero, c.tipo, c.dias, c.nivel ?? null]), [["4", "pagamento", 48, null], ["00001/2026", "vencimento", 73, 90]]);
}));

test("contratos: tabela ausente omite o bloco; outra falha vira null e o catálogo segue", () => comRelogio(async () => {
  fonteContratos(banco(), [], 404);
  assert.equal("contratos" in JSON.parse((await handler(evento())).body), false);
  fonteContratos(banco(), [], 500);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.equal(corpo.contratos, null);
  assert.ok(corpo.contextos.length > 0);
}));

// ---- Meu dia: tarefas do cartão do Funil e cartões parados ----
// Fonte que responde 400 (coluna ainda não criada) só na leitura que pede essas colunas.
function fonteSemColuna(b, coluna) {
  instalarFetch(b);
  const rls = global.fetch;
  global.fetch = async (url, op) => (new URL(url).searchParams.get("select")?.includes(coluna) ? new Response("{}", { status: 400 }) : rls(url, op));
}

test("tarefas do Funil: só abertas com data na janela, sem repetir esclarecimento/impugnação/disputa automáticos", () => comRelogio(async () => {
  const b = banco();
  Object.assign(b.operacao_processos[0], { data_resultado: "2026-11-16", tarefas_card: { secoes: [{ id: "s", nome: "Prazos", tarefas: [
    { id: "impugnacao", titulo: "Impugnar", auto: "impugnacao" },
    { id: "recurso", titulo: "Razões do recurso", auto: "recurso" },
    { id: "amostra", titulo: "Levar amostra", quando: "2026-11-20T10:00", responsavel: "Ana" },
    { id: "feita", titulo: "Já feita", quando: "2026-11-19T10:00", feita_em: "2026-11-18T10:00:00Z" },
    { id: "longe", titulo: "Longe", quando: "2026-12-30T10:00" },
  ] }] } });
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  // Ata 16/11 (segunda) + 3 dias úteis = 19/11, às 17h (funil-tarefas-ui.js).
  assert.deepEqual(corpo.tarefas, [
    { id: `${PROC_A}:recurso`, empresaId: EMP_A, processoId: PROC_A, titulo: "Razões do recurso", inicio: "2026-11-19T17:00", dias: 1, responsavel: "" },
    { id: `${PROC_A}:amostra`, empresaId: EMP_A, processoId: PROC_A, titulo: "Levar amostra", inicio: "2026-11-20T10:00", dias: 2, responsavel: "Ana" },
  ]);
  fonteSemColuna(b, "tarefas_card,data_sessao");
  const sem = JSON.parse((await handler(evento())).body);
  assert.equal("tarefas" in sem, false, "coluna ausente omite o bloco");
  assert.equal(sem.contextos.length, 1);
}));

test("cartões parados: passa do limite da etapa (padrão do estágio ou da etapa); sem as colunas do funil_crm.sql omite", () => comRelogio(async () => {
  const b = banco();
  b.operacao_membros[0].empresa_id = null;
  const ETAPA = "aaaaaaaa-0000-4000-8000-000000000009";
  b.operacao_funil_etapas = [{ id: ETAPA, organizacao_id: ORG_A, status_sistema: "preparacao", limite_parado_dias: 2 }];
  Object.assign(b.operacao_processos[0], { etapa_desde: "2026-11-08T10:00:00-03:00" }); // triagem: limite 7, parado há 10 dias
  Object.assign(b.operacao_processos[1], { etapa_id: ETAPA, etapa_desde: "2026-11-15T10:00:00-03:00" }); // etapa com limite 2: 3 dias
  instalarFetch(b);
  const corpo = JSON.parse((await handler(evento())).body);
  assert.deepEqual(corpo.parados, [
    { empresaId: EMP_A, processoId: PROC_A, dias: 10, limite: 7, aproximada: false },
    { empresaId: EMP_A2, processoId: PROC_A2, dias: 3, limite: 2, aproximada: false },
  ]);
  b.operacao_processos[0].etapa_desde = "2026-11-17T10:00:00-03:00";
  instalarFetch(b);
  assert.deepEqual(JSON.parse((await handler(evento())).body).parados.map((p) => p.processoId), [PROC_A2], "dentro do limite não acende");
  // Sem funil_crm.sql: conta da última atualização, marcado aproximado.
  Object.assign(b.operacao_processos[0], { etapa_desde: undefined, atualizado_em: "2026-11-08T10:00:00-03:00" });
  fonteSemColuna(b, "etapa_desde");
  assert.deepEqual(JSON.parse((await handler(evento())).body).parados.find((p) => p.processoId === PROC_A), { empresaId: EMP_A, processoId: PROC_A, dias: 10, limite: 7, aproximada: true });
  fonteSemColuna(b, "checklist_funil");
  assert.equal("parados" in JSON.parse((await handler(evento())).body), false, "sem as colunas do Funil o bloco some");
}));
