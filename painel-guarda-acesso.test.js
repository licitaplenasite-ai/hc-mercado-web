// Guarda de acesso do painel (<head> do painel.html). 27/12, dono: "volta no outro dia tem de abrir direto". Com o token
// renovado, o perfil aprovado guardado (< 24 h, mesmo usuário) libera as ferramentas sem esperar a consulta do perfil;
// a consulta segue e conta não aprovada esconde a tela e vai ao login. Roda o script de verdade, num vm.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync(require.resolve("./painel.html"), "utf8");
const inicio = html.indexOf("  // Guarda de acesso: só entra quem tiver login aprovado.");
const codigo = html.slice(inicio, html.indexOf("</script>", inicio));
const PERFIL = "lp_dados:perfil";

function armazem(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

// sessao: null = token inválido/vencido sem renovação. cliente: linha de clientes (null = sem cadastro).
async function rodar({ sessao, cliente, guardado }) {
  let soltarConsulta;
  const consulta = new Promise((ok) => { soltarConsulta = ok; });
  const eventos = [];
  const raiz = { style: { visibility: "" } };
  const ctx = {
    SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "k", console: { error() {} }, Promise, JSON, Date,
    localStorage: armazem(guardado ? { [PERFIL]: JSON.stringify(guardado) } : {}),
    document: { documentElement: raiz },
    location: { hash: "", pathname: "/painel", search: "", replace: (u) => eventos.push("login:" + u) },
    supabase: { createClient: () => ({
      auth: { getSession: async () => ({ data: { session: sessao } }), signOut: async () => { eventos.push("signOut"); } },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => consulta }) }) }),
    }) },
  };
  ctx.window = ctx;
  vm.runInNewContext(codigo, ctx);
  const pronto = ctx.__clientePronto.then((c) => { eventos.push("pronto"); return c; });
  const esperar = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  await esperar(); await esperar();
  const antesDaConsulta = { eventos: [...eventos], cliente: ctx.__clienteAtual };
  soltarConsulta({ data: cliente });
  const valor = await pronto;
  await esperar(); await esperar();
  return { antesDaConsulta, eventos, valor, ctx, raiz };
}

const sessao = { user: { id: "u1", email: "a@b.c" } };
const aprovado = { status: "aprovado", nome: "Novo" };
const agora = () => Date.now();

test("perfil aprovado guardado do mesmo usuário libera antes da consulta e é atualizado quando ela volta", async () => {
  const r = await rodar({ sessao, cliente: aprovado, guardado: { u: "u1", em: agora() - 3600000, c: { status: "aprovado", nome: "Antigo" } } });
  assert.deepEqual(r.antesDaConsulta.eventos, ["pronto"]);
  assert.equal(r.antesDaConsulta.cliente.nome, "Antigo");
  assert.equal(r.ctx.__clienteAtual.nome, "Novo");
  assert.equal(JSON.parse(r.ctx.localStorage.getItem(PERFIL)).c.nome, "Novo");
  assert.equal(r.raiz.style.visibility, "");
});

test("sem guardado, de outro usuário, vencido (24 h), do futuro ou não aprovado: espera a consulta", async () => {
  for (const g of [null, { u: "u2", em: agora(), c: aprovado }, { u: "u1", em: agora() - 24 * 3600000 - 1, c: aprovado },
    { u: "u1", em: agora() + 60000, c: aprovado }, { u: "u1", em: agora(), c: { status: "pendente" } }]) {
    const r = await rodar({ sessao, cliente: aprovado, guardado: g });
    assert.deepEqual(r.antesDaConsulta.eventos, [], JSON.stringify(g));
    assert.equal(r.valor.nome, "Novo");
    assert.equal(JSON.parse(r.ctx.localStorage.getItem(PERFIL)).u, "u1");
  }
});

test("liberado pelo guardado e a conta não está mais aprovada: esconde, apaga o guardado, sai e vai ao login", async () => {
  for (const cliente of [{ status: "bloqueado" }, { status: "pendente" }, null]) {
    const r = await rodar({ sessao, cliente, guardado: { u: "u1", em: agora(), c: aprovado } });
    assert.equal(r.raiz.style.visibility, "hidden");
    assert.equal(r.ctx.localStorage.getItem(PERFIL), null);
    assert.deepEqual(r.eventos.slice(-2), ["signOut", "login:login.html"]);
  }
});

test("sessão inválida (token não renovado) vai ao login sem liberar nada, mesmo com perfil guardado", async () => {
  const r = await rodar({ sessao: null, cliente: aprovado, guardado: { u: "u1", em: agora(), c: aprovado } });
  assert.equal(r.valor, null);
  assert.equal(r.ctx.__clienteAtual, undefined);
  assert.ok(r.eventos.includes("login:login.html"));
});
