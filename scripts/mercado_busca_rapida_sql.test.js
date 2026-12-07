const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const { pg_trgm } = require("@electric-sql/pglite/contrib/pg_trgm");

// PGlite em memória roda supabase/mercado_busca_rapida.sql de verdade (2 vezes: idempotente). Prova a causa do aviso
// "Parte das compras já guardadas não carregou" (03/12, "caldeira"): sob RLS o ILIKE não entra no índice trigram; pela
// função security definer entra. E que a função segue a mesma regra de acesso da RLS (cliente_com_acesso()).
const COM = "00000000-0000-4000-8000-000000000001";
const SEM = "00000000-0000-4000-8000-000000000002";

async function banco() {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(`create extension pg_trgm; create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('teste.uid', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select 'authenticated' $$;
    create function public.cliente_com_acesso() returns boolean language sql stable as $$ select auth.uid() = '${COM}'::uuid $$;
    create table public.contratos (numero_controle_pncp text primary key, objeto text not null default '', uf text, data_assinatura date, dado jsonb not null);
    create table public.mercado_atas (numero_controle_pncp_ata text primary key, objeto text not null default '', uf_orgao text, dado jsonb not null);
    create table public.comprasgov_resultados (chave text primary key, descricao_item text not null default '', uf text, data_resultado date, dado jsonb not null);
    create index contratos_objeto_trgm_idx on public.contratos using gin (objeto gin_trgm_ops);
    insert into public.contratos select 'c' || g, 'material de expediente ' || g, 'SP', current_date - (g % 300), jsonb_build_object('id', 'c' || g) from generate_series(1, 3000) g;
    insert into public.contratos values
      ('k1', 'Manutenção de CALDEIRA a vapor', 'AM', current_date - 10, '{"id":"k1"}'),
      ('k2', 'Caldeira elétrica', 'SP', current_date - 400, '{"id":"k2"}'),
      ('k3', 'Peças de caldeira', 'AM', null, '{"id":"k3"}'),
      ('k4', 'Desconto de 100% na caldeira', 'AM', current_date - 5, '{"id":"k4"}'),
      ('k5', 'Desconto de 100 na caldeira', 'AM', current_date - 4, '{"id":"k5"}');
    insert into public.mercado_atas values ('a1', 'Ata de caldeira', 'AM', '{"id":"a1"}'), ('a2', 'Ata de papel', 'AM', '{"id":"a2"}');
    insert into public.comprasgov_resultados values ('r1', 'CALDEIRA 500 KG', 'AM', current_date - 3, '{"id":"r1"}'), ('r2', 'Caldeira antiga', 'AM', current_date - 900, '{"id":"r2"}');
    analyze;
    alter table public.contratos enable row level security; alter table public.mercado_atas enable row level security;
    alter table public.comprasgov_resultados enable row level security;
    create policy contratos_select_autenticado on public.contratos for select to authenticated using (auth.role() = 'authenticated');
    create policy contratos_select_acesso_plano on public.contratos as restrictive for select to authenticated using ((select public.cliente_com_acesso()));
    grant select on public.contratos, public.mercado_atas, public.comprasgov_resultados to authenticated;
    grant usage on schema auth to authenticated; grant execute on all functions in schema auth to authenticated;`);
  const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "mercado_busca_rapida.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql);
  return db;
}
const comoUsuario = async (db, uid, consulta, params) => {
  await db.exec(`set role authenticated; select set_config('teste.uid', '${uid}', false);`);
  try { return await db.query(consulta, params); } finally { await db.exec("reset role"); }
};
const ids = (r) => r.rows.map((x) => Object.values(x)[0].id);

test("mercado_busca_rapida.sql: sob RLS o ILIKE não usa o trigram; pela função usa", async () => {
  const db = await banco();
  try {
    await db.exec("set enable_seqscan = off");
    const plano = async (consulta) => (await comoUsuario(db, COM, `explain ${consulta}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(await plano("select dado from public.contratos where objeto ilike '%caldeira%'"), /Seq Scan/);
    assert.doesNotMatch(await plano("select dado from public.contratos where objeto ilike '%caldeira%'"), /contratos_objeto_trgm_idx/);
    // A mesma consulta sem RLS (o que a função faz por dentro) vai pelo índice.
    const semRls = (await db.query("explain select dado from public.contratos where objeto ilike '%caldeira%'")).rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(semRls, /contratos_objeto_trgm_idx/);
  } finally { await db.close(); }
});

test("mercado_buscar: mesmas linhas, ordem e filtros da consulta direta; % é letra; só quem tem acesso", async () => {
  const db = await banco();
  try {
    const desde = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
    const q = "select * from public.mercado_buscar($1, $2, $3, $4, $5)";
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["contratos", ["caldeira"], desde, null, 1000])), ["k5", "k4", "k1", "k3"]);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["contratos", ["caldeira"], desde, "SP", 1000])), []);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["contratos", ["caldeira"], null, null, 2])), ["k5", "k4"]);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["contratos", ["100% na"], null, null, 1000])), ["k4"]);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["atas", ["caldeira"], null, "AM", 1000])), ["a1"]);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["resultados", ["caldeira"], desde, null, 500])), ["r1"]);
    assert.deepEqual(ids(await comoUsuario(db, COM, q, ["contratos", ["papel", "caldeira"], desde, "AM", 1000])), ["k5", "k4", "k1", "k3"]);
    // Sem plano/teste no prazo: nada (a mesma regra da policy restritiva), e anon nem executa.
    assert.equal((await comoUsuario(db, SEM, q, ["contratos", ["caldeira"], null, null, 1000])).rows.length, 0);
    await db.exec("set role anon");
    await assert.rejects(db.query(q, ["contratos", ["caldeira"], null, null, 1000]), /permission denied/);
    await db.exec("reset role");
    await assert.rejects(comoUsuario(db, COM, q, ["contratos; drop table x", ["caldeira"], null, null, 1000]), /parâmetros inválidos/);
    await assert.rejects(comoUsuario(db, COM, q, ["contratos", ["caldeira"], null, "Sao Paulo", 1000]), /parâmetros inválidos/);
    await assert.rejects(comoUsuario(db, COM, q, ["contratos", ["caldeira"], null, null, 5000]), /parâmetros inválidos/);
    // Aspas na palavra não escapam do literal.
    assert.equal((await comoUsuario(db, COM, q, ["contratos", ["x' or '1'='1"], null, null, 1000])).rows.length, 0);
  } finally { await db.close(); }
});
