const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// PGlite em memória roda supabase/diagnostico_mercado.sql de verdade (2 vezes: idempotente) e prova a RLS: só quem passa
// admin_planos_autorizado() (dono com 2 fatores, de planos_e_recursos.sql) lê e grava. Aqui a função é um esboço que lê
// um ajuste da sessão; a regra real dela já é testada em supabase/testar_planos.sql.
test("diagnostico_mercado.sql: idempotente e fechado para quem não é o dono com 2 fatores", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create function public.admin_planos_autorizado() returns boolean language sql stable as $$ select coalesce(current_setting('teste.dono', true), '') = 'sim' $$;
      grant usage on schema public to authenticated;`);
    const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "diagnostico_mercado.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.exec("insert into public.diagnosticos_mercado (cnpj, empresa, dados) values ('11222333000181', 'Antes', '{}')");

    const como = async (dono, comando) => {
      await db.exec(`set teste.dono = '${dono ? "sim" : "nao"}'; set role authenticated;`);
      try { return await db.query(comando); } finally { await db.exec("reset role"); }
    };
    assert.equal((await como(false, "select * from public.diagnosticos_mercado")).rows.length, 0, "cliente/equipe não vê o histórico");
    await assert.rejects(como(false, "insert into public.diagnostico_ramos (nome, termos) values ('Caldeiras', 'caldeira')"), /row-level security/);
    assert.equal((await como(true, "select empresa from public.diagnosticos_mercado")).rows[0].empresa, "Antes");
    await como(true, "insert into public.diagnostico_ramos (nome, termos, exclusoes) values ('Caldeiras', 'caldeira|lenha', 'panela')");
    assert.equal((await como(true, "select count(*)::int as n from public.diagnostico_ramos")).rows[0].n, 1);
    await assert.rejects(como(true, "insert into public.diagnosticos_mercado (cnpj, dados) values ('123', '{}')"), /check/);
    // Retenção de 180 dias: gravar um novo apaga o antigo; a limpeza manual é só do dono.
    await db.exec("insert into public.diagnosticos_mercado (cnpj, empresa, dados, criado_em) values ('11222333000181', 'Velho', '{}', now() - interval '181 days')");
    await como(true, "insert into public.diagnosticos_mercado (cnpj, empresa, dados) values ('11222333000181', 'Novo', '{}')");
    assert.deepEqual((await db.query("select empresa from public.diagnosticos_mercado order by empresa")).rows.map((r) => r.empresa), ["Antes", "Novo"]);
    await assert.rejects(como(false, "select public.diagnosticos_mercado_limpar()"), /não autorizado/);
    await db.exec("update public.diagnosticos_mercado set criado_em = now() - interval '200 days' where empresa = 'Antes'");
    assert.equal((await como(true, "select public.diagnosticos_mercado_limpar() as n")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});
