const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../_diagnostico_mercado");
const H = require("../diagnostico-mercado");

// 01/12/2026 12:00 em Brasília.
const AGORA = Date.parse("2026-12-01T15:00:00Z");
const CNPJ = "11222333000181";
const filtro = D.validarPedido({ cnpj: CNPJ, termos: "caldeira|lenha", exclusoes: "caldeirão", ufs: ["AM", "PA"], meses: 12, ramo: "Caldeiras" });

const contrato = (n, o) => ({ numero_controle_pncp: `00394452000103-2-${String(n).padStart(6, "0")}/2026`, objeto: "Manutenção de caldeira a vapor", uf: "AM",
  cnpj_fornecedor: "99888777000166", data_assinatura: "2026-06-01", orgao: "Hospital X", cnpj_orgao: "00394452000103", municipio: "Manaus",
  fornecedor: "Vapor Ltda", valor: "100000", ...o });

test("validarPedido: CNPJ, termos e UFs (padrão: UF da empresa + vizinhas)", () => {
  assert.equal(D.validarPedido({ cnpj: "11111111111111", termos: "caldeira", ufs: ["AM"] }).erro, "CNPJ inválido.");
  assert.match(D.validarPedido({ cnpj: CNPJ, termos: "ab", ufs: ["AM"] }).erro, /termo/);
  assert.match(D.validarPedido({ cnpj: CNPJ, termos: "caldeira", meses: 7, ufs: ["AM"] }).erro, /Período/);
  const f = D.validarPedido({ cnpj: CNPJ, termos: 'caldeira|"x),(or=1"|lenha', uf: "am" });
  assert.deepEqual(f.ufs, ["AM", "AC", "RO", "RR", "PA", "MT"]);
  assert.ok(f.termos.every((t) => !/["(),]/.test(t)), "termo não leva sintaxe do PostgREST");
  assert.equal(f.ramo, "caldeira");
});

test("consultas: filtros indexados, acento vira curinga e UF opcional", () => {
  const q = D.consultas(D.validarPedido({ cnpj: CNPJ, termos: "manutenção", ufs: ["AM"] }), AGORA);
  const nac = decodeURIComponent(q.contratos(null));
  assert.match(nac, /objeto\.ilike\."\*manuten__o\*"/);
  assert.match(nac, /data_assinatura=gte\.2025-12-01/);
  assert.doesNotMatch(nac, /uf=in/);
  assert.match(decodeURIComponent(q.editais(["AM", "PA"])), /uf=in\.\(AM,PA\).*|encerramento=gte\.2026-12-01/);
  assert.match(decodeURIComponent(q.pca(["AM"])), /busca\.like\."\*manutencao\*"/);
});

test("extenso: arredonda no texto como o lev_core (sem ',0')", () => {
  assert.equal(D.extenso(1542536), "R$ 1,5 milhão");
  assert.equal(D.extenso(9000000), "R$ 9 milhões");
  assert.equal(D.extenso(141046296), "R$ 141 milhões");
  assert.equal(D.extenso(799402), "R$ 799 mil");
  assert.equal(D.extenso(999600), "R$ 1 milhão");
  assert.equal(D.extenso(2400000000), "R$ 2,4 bilhões");
  assert.equal(D.extenso(850), "R$ 850");
  assert.equal(D.extenso(null), "R$ 0");
});

test("montarResumo: dedup de credenciamento e de edital republicado, ata nacional do MJ, exclusão e PCA interno", () => {
  const brutos = {
    contratos: [
      contrato(1), contrato(2), // credenciamento: mesmo órgão, objeto e valor -> 1
      contrato(3, { objeto: "Aquisição de lenha para caldeira", valor: "50000", uf: "SP", orgao: "Prefeitura Y", fornecedor: "Lenha SA" }),
      contrato(4, { objeto: "Compra de caldeirão industrial", valor: "999" }), // exclusão
      contrato(5, { objeto: "Serviço de limpeza", valor: "1" }), // fora do ramo
    ],
    editais: [
      { numero_controle_pncp: "04312401000101-1-000010/2026", objeto: "Caldeira a gás", uf: "AM", encerramento: "2026-12-10", fim: "2026-12-10T09:00:00", orgao: "Órgão A", valor: "300000" },
      { numero_controle_pncp: "04312401000101-1-000011/2026", objeto: "Caldeira a gás", uf: "AM", encerramento: "2026-12-15", fim: "2026-12-15T10:00:00", orgao: "Órgão A", valor: "300000" }, // republicado
      { numero_controle_pncp: "00394494000136-1-000020/2026", objeto: "Lenha", uf: "AM", encerramento: "2026-12-20", fim: "2026-12-20", orgao: "Ministério da Justiça", valor: "10" },
      { numero_controle_pncp: null, objeto: "Caldeira municipal", uf: "PA", encerramento: "2026-11-01", orgao: "Velho", valor: "1" }, // vencido
      { numero_controle_pncp: null, objeto: "Lenha para caldeira", uf: "PA", encerramento: "2026-12-12", orgao: "Fonte própria", link_oficial: "https://portal.exemplo/edital", valor: null },
    ],
    atas: [{ uf: "AM", orgao_cnpj: "00394494000136", orgao_nome: "MJ", objeto: "Ata de caldeira", descricao: "Caldeira", valor_unitario: 10, valor_total: 10, data_ref: "2027-01-01", link: "https://pncp.gov.br/app/atas/1" }],
    vigentes: [],
    pca: [
      { uf: "AM", orgao_nome: "SES", objeto: "Caldeira", valor_total: 1000, data_ref: "2026-12-20", link: "https://pncp.gov.br/app/pca/1" },
      { uf: "AM", orgao_nome: "SES", objeto: "Caldeira", valor_total: 777777, data_ref: "2027-03-01", link: "https://pncp.gov.br/app/pca/2" },
    ],
    precos: [{ descricao_item: "Lenha de eucalipto", uf: "PA", valor_unit: "120.5", unidade: "m3", data_resultado: "2026-10-01", fornecedor: "Lenha SA", numero_controle_pncp: "04312401000101-1-000030/2026" }],
  };
  const { resumo: R, linhas } = D.montarResumo({ filtro, brutos, agora: AGORA });
  assert.deepEqual(R.ct12, [2, 150000]);
  assert.deepEqual(R.ct12_foco, [1, 100000]);
  assert.deepEqual(R.orgaos_foco, [["Hospital X", "AM", 1, 100000]]);
  assert.deepEqual(R.orgaos_br[0], ["Hospital X", "AM", 1, 100000]);
  assert.deepEqual(R.forn_foco, [["VAPOR LTDA", 1, 100000]]);
  assert.deepEqual(R.pca.por_orgao, [["SES", "AM", 1, 1000]]);
  // Primeira linha que casa leva o item ("lenha para caldeira" fica em caldeira), como no lev_core.
  assert.deepEqual(R.cat.caldeira, [2, 150000, 2]);
  assert.deepEqual(R.cat.lenha, [0, 0, 1]);
  // Republicado: fica o prazo mais novo; MJ conta como nacional (BR), fora do foco; vencido sai; fonte própria fica com link https.
  assert.equal(R.ed[0], 3);
  assert.equal(R.editais.filter((e) => e[1] === "Órgão A").length, 1);
  const ed1 = R.editais.find((e) => e[1] === "Órgão A");
  assert.equal(R.editais[0][1], "Fonte própria", "foco primeiro, depois o prazo mais curto");
  assert.equal(ed1[0], "2026-12-15T09:00", "10:00 em Brasília = 09:00 em Manaus");
  assert.equal(ed1[7], "https://pncp.gov.br/app/editais/04312401000101/2026/11");
  assert.equal(R.editais.find((e) => e[1] === "Ministério da Justiça")[3], "BR");
  assert.equal(R.editais.find((e) => e[1] === "Fonte própria")[7], "https://portal.exemplo/edital");
  assert.equal(R.ed_foco[0], 2);
  assert.equal(R.atas, 1);
  assert.equal(R.atas_foco, 0, "ata nacional do MJ não conta no estado");
  // PCA do ano seguinte: só em pca_interno, marcado como interno, fora da planilha.
  assert.deepEqual(R.pca.total, [1, 1000]);
  assert.equal(R.pca_interno.interno, true);
  assert.deepEqual(R.pca_interno.total, [1, 777777]);
  assert.equal(linhas.pca.length, 1);
  assert.deepEqual(R.precos.stats.find((s) => s[0] === "lenha"), ["lenha", "m3", 1, 120.5, 120.5, 120.5]);
  assert.ok(R.precos.itens.some((p) => p[8] === "Ata vigente (registro de preços)"), "preço da ata entra na lista");
  assert.match(R.textos.headline, /^R\$ 150 mil em contratos públicos de Caldeiras/);
  assert.ok(JSON.stringify({ resumo: R, linhas }).length < 300000);
});

test("vendasDaEmpresa: junta as duas fontes sem repetir e marca contrato recente", () => {
  const v = D.vendasDaEmpresa([contrato(1, { data_assinatura: "2026-11-01" })],
    [{ numero_controle_pncp: contrato(1).numero_controle_pncp, valor_global: 1 }, { numero_controle_pncp: "x", orgao_nome: "Outro", valor_global: 5, data_assinatura: "2024-01-01", link_pncp: "https://pncp.gov.br/app/contratos/1/2024/1" }], 3, AGORA);
  assert.equal(v.n, 2);
  assert.equal(v.valor, 100005);
  assert.equal(v.recente90, true);
  assert.equal(v.participacoes, 3);
  assert.equal(D.vendasDaEmpresa([], [], 0, AGORA).ja_vende, false);
});

test("qualificar: perfis da hc-prospeccao e ofertas do Radar", () => {
  const base = { cadastro: { porte: "MICRO EMPRESA", cnae_principal: { codigo: "4120400" } } };
  assert.equal(D.qualificar({ ...base, empresa: null }).perfil, "desconhecido");
  const ini = D.qualificar({ ...base, empresa: { ja_vende: false, participacoes: 0 } });
  assert.equal(ini.perfil, "iniciante");
  assert.deepEqual(ini.ofertas.map((o) => o.codigo), ["curso_infoproduto", "assessoria"]);
  const part = D.qualificar({ ...base, empresa: { ja_vende: true, recente90: true, valor: 10, n: 1, ultimo: "2026-11-01" } });
  assert.equal(part.perfil, "participante");
  assert.deepEqual(part.ofertas.map((o) => o.codigo), ["seguro_garantia", "gestao_contratos", "licitaplena"], "CNAE 41 de obra exige garantia");
  assert.deepEqual(D.ofertasRadar({ vende: true, recente90: false, valor: 600000, micro: false, cnae: "4711301" }), ["licitaplena", "seguro_garantia"]);
  assert.deepEqual(D.ofertasRadar({ vende: false, micro: false }), ["assessoria", "licitaplena"]);
});

test("validarValoresIA: só aceita R$ que existe no resumo, na precisão escrita", () => {
  const R = { ct12: [10, 9123456], cat: { x: [1, 839400, 0] }, precos: { itens: [["a", "un", 120.5]] }, pca_interno: { interno: true, total: [1, 5e6] } };
  assert.equal(D.validarValoresIA("Foram R$ 9,1 milhões e R$ 839 mil; item a R$ 120,50.", R).ok, true);
  assert.equal(D.validarValoresIA("Foram R$ 9 milhões.", R).ok, true);
  const ruim = D.validarValoresIA("Mercado de R$ 12 milhões e R$ 5 milhões no PCA do ano que vem.", R);
  assert.equal(ruim.ok, false);
  assert.deepEqual(ruim.invalidos, ["R$ 12 milhões", "R$ 5 milhões"], "PCA interno não pode ser citado");
  assert.equal(D.validarValoresIA("Sem valores.", R).ok, true);
});

test("filtrarSugestoesRuido: termo precisa aparecer na amostra", () => {
  const s = D.filtrarSugestoesRuido([{ termo: "panela", motivo: "cozinha", exemplos: [0, 9] }, { termo: "inventado", motivo: "?" }], ["Compra de panela de pressão"]);
  assert.deepEqual(s, [{ termo: "panela", motivo: "cozinha", exemplos: [0] }]);
});

// ---------- Trava do dono ----------
const jwt = (payload) => `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;
const evento = (token, corpo = { acao: "verificar" }) => ({ httpMethod: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(corpo) });
const sessaoOk = async () => ({ ok: true, userId: "u1", email: "dono@x.com" });
const admins = (role) => async (url) => {
  assert.match(String(url), /\/rest\/v1\/admins\?email=eq\.dono%40x\.com/);
  return { ok: true, json: async () => (role ? [{ role }] : []) };
};
const env = { SUPABASE_SERVICE_ROLE_KEY: "chave" };

test("trava: sem login, sem 2 fatores, sem chave, não admin e admin da equipe são recusados", async () => {
  const semLogin = await H.tratar(evento(""), { validarSessao: async () => ({ ok: false, status: 401, erro: "login" }), env });
  assert.equal(semLogin.statusCode, 401);
  const aal1 = await H.tratar(evento(jwt({ aal: "aal1" })), { validarSessao: sessaoOk, env, fetchImpl: admins("owner") });
  assert.equal(aal1.statusCode, 403);
  const semChave = await H.tratar(evento(jwt({ aal: "aal2" })), { validarSessao: sessaoOk, env: {}, fetchImpl: admins("owner") });
  assert.equal(semChave.statusCode, 503);
  const cliente = await H.tratar(evento(jwt({ aal: "aal2" })), { validarSessao: sessaoOk, env, fetchImpl: admins(null) });
  assert.equal(cliente.statusCode, 403);
  const equipe = await H.tratar(evento(jwt({ aal: "aal2" })), { validarSessao: sessaoOk, env, fetchImpl: admins("suporte") });
  assert.equal(equipe.statusCode, 403);
  const quebrado = await H.tratar(evento(jwt({ aal: "aal2" })), { validarSessao: sessaoOk, env, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(quebrado.statusCode, 503);
  const dono = await H.tratar(evento(jwt({ aal: "aal2" })), { validarSessao: sessaoOk, env, fetchImpl: admins("owner") });
  assert.equal(dono.statusCode, 200);
  assert.equal(dono.headers["Cache-Control"], "no-store");
});

test("gerar (fixture, sem banco): monta o resumo e cai para as UFs quando a leitura nacional falha", async () => {
  const fetchImpl = async (url) => {
    const u = decodeURIComponent(String(url));
    const ok = (corpo, extra = {}) => ({ ok: true, json: async () => corpo, headers: { get: () => extra.range || null } });
    if (/\/admins\?/.test(u)) return ok([{ role: "owner" }]);
    if (/empresas_cadastro/.test(u)) return ok([{ cnpj: CNPJ, razao_social: "Empresa Teste", uf: "AM", porte: "DEMAIS", cnae_principal: { codigo: "3314710" } }]);
    if (/\/contratos\?.*cnpj_fornecedor=eq/.test(u)) return ok([]);
    if (/\/contratos\?/.test(u)) return /uf=in/.test(u) ? ok([contrato(1)]) : { ok: false, status: 500 };
    if (/historico_contratos_fornecedor/.test(u)) return { ok: false, status: 404 };
    if (/comprasgov_resultados.*cnpj_fornecedor=eq/.test(u)) return ok([], { range: "0-0/0" });
    return ok([]);
  };
  const r = await H.tratar(evento(jwt({ aal: "aal2" }), { acao: "gerar", cnpj: CNPJ, termos: "caldeira", ufs: ["AM"] }),
    { validarSessao: sessaoOk, env, fetchImpl, agora: AGORA });
  assert.equal(r.statusCode, 200, r.body);
  const j = JSON.parse(r.body);
  assert.deepEqual(j.resumo.ct12, [1, 100000]);
  assert.equal(j.resumo.cadastro.razao_social, "Empresa Teste");
  assert.equal(j.resumo.empresa.ja_vende, false);
  assert.equal(j.qualificacao.perfil, "iniciante");
  assert.ok(j.resumo.avisos.some((a) => /Contratos: a busca no Brasil inteiro demorou/.test(a)));
  const ruim = await H.tratar(evento(jwt({ aal: "aal2" }), { acao: "gerar", cnpj: CNPJ, termos: "x", ufs: ["AM"] }), { validarSessao: sessaoOk, env, fetchImpl });
  assert.equal(ruim.statusCode, 400);
});

test("agente de IA: valor inventado é recusado; ruído só com termo real", async () => {
  const { resumo } = D.montarResumo({ filtro, brutos: { contratos: [contrato(1)] }, agora: AGORA });
  const antes = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "teste";
  try {
    const responder = (texto) => async () => ({ ok: true, texto });
    const inventado = await H.agenteIA({ modo: "leitura", resumo }, { responder: responder('{"headline":"R$ 50 milhões em caldeiras","achados":[],"leitura":[]}') });
    assert.equal(inventado.status, 422);
    const certo = await H.agenteIA({ modo: "leitura", resumo }, { responder: responder('```json\n{"headline":"R$ 100 mil em caldeiras","achados":["<b>Hospital X</b>: R$ 100 mil"],"leitura":["ok"]}\n```') });
    assert.equal(certo.status, 200);
    assert.equal(certo.body.headline, "R$ 100 mil em caldeiras");
    const ruido = await H.agenteIA({ modo: "ruido", resumo, amostra: ["Manutenção de caldeira a vapor"] }, { responder: responder('{"exclusoes":[{"termo":"vapor","motivo":"x"},{"termo":"nada disso","motivo":"y"}]}') });
    assert.deepEqual(ruido.body.exclusoes.map((s) => s.termo), ["vapor"]);
    assert.equal((await H.agenteIA({ modo: "outro", resumo }, { responder: responder("{}") })).status, 400);
  } finally {
    if (antes === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = antes;
  }
});

test("mensagensIA: proíbe inventar e nunca leva o PCA interno", () => {
  const { resumo } = D.montarResumo({ filtro, brutos: { pca: [{ uf: "AM", orgao_nome: "SES", objeto: "Caldeira", valor_total: 777777, data_ref: "2027-03-01", link: "https://pncp.gov.br/x" }] }, agora: AGORA });
  const m = D.mensagensIA("email", resumo, { contato: "Ana" });
  assert.match(m[0].content, /APENAS os números/);
  assert.doesNotMatch(m[1].content, /777777/);
});
