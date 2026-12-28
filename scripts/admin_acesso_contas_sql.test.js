const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// supabase/admin_acesso_contas_20261228.sql: só a equipe com permissão de cadastros lê; devolve só as duas datas.
const SQL = fs.readFileSync(path.join(__dirname, "..", "supabase", "admin_acesso_contas_20261228.sql"), "utf8");

test("admin_acesso_contas: recusa quem não é admin, devolve só confirmação e último acesso dos clientes, idempotente", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, email text, encrypted_password text, email_confirmed_at timestamptz, last_sign_in_at timestamptz);
      create table public.clientes (id uuid primary key);
      create table public.libera (ok boolean);
      insert into public.libera values (false);
      create function public.pode_aprovar_cadastros() returns boolean language sql as $$ select ok from public.libera $$;
      insert into auth.users values ('00000000-0000-0000-0000-000000000001', 'a@x.invalid', 'segredo', '2026-12-01', '2026-12-20'),
        ('00000000-0000-0000-0000-000000000002', 'b@x.invalid', 'segredo', null, null),
        ('00000000-0000-0000-0000-000000000003', 'equipe@x.invalid', 'segredo', now(), now());
      insert into public.clientes values ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');`);
    await db.exec(SQL);
    await db.exec(SQL); // idempotente
    await assert.rejects(db.query("select public.admin_acesso_contas()"), /Acesso restrito/);
    await db.exec("update public.libera set ok = true");
    const r = (await db.query("select public.admin_acesso_contas() as r")).rows[0].r;
    assert.deepEqual(Object.keys(r).sort(), ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"]);
    assert.ok(r["00000000-0000-0000-0000-000000000001"].email_confirmado_em);
    assert.equal(r["00000000-0000-0000-0000-000000000002"].email_confirmado_em, null);
    assert.ok(!JSON.stringify(r).includes("segredo"), "nunca devolve senha");
    const anon = await db.query("select has_function_privilege('anon', 'public.admin_acesso_contas()', 'execute') as p");
    assert.equal(anon.rows[0].p, false);
  } finally {
    await db.close();
  }
});
