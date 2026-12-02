const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// PGlite em memória roda supabase/seguranca_aal2_20261202.sql de verdade (2 vezes: idempotente) e prova o A1 da
// auditoria de 02/12: o dono só com a senha (aal1) não aprova cadastros nem mexe em convites ou cotas; com 2 etapas
// (aal2) continua podendo. auth.uid()/auth.jwt() leem request.jwt.claims, como no Supabase.
const DONO = "00000000-0000-4000-8000-0000000000d0";
const CLIENTE = "00000000-0000-4000-8000-0000000000c1";

test("seguranca_aal2_20261202.sql: funções do dono exigem 2 etapas (aal2)", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
      create table auth.users (id uuid primary key, email text);
      create table public.admins (email text, role text);
      create function public.eh_owner_admin_operacao(p uuid) returns boolean language sql stable as $$
        select exists (select 1 from auth.users u join public.admins a on lower(a.email) = lower(u.email) where u.id = p and a.role = 'owner') $$;
      create table public.clientes (id uuid primary key, nome text, status text);
      create table public.operacao_empresas (id uuid primary key, organizacao_id uuid, razao_social text, cnpj text, ativo boolean default true);
      create table public.operacao_membros (organizacao_id uuid, usuario_id uuid, papel text, empresa_id uuid);
      create table public.operacao_convites_empresa (id uuid primary key default gen_random_uuid(), organizacao_id uuid, empresa_id uuid,
        email text, nome text, criado_por uuid, token uuid default gen_random_uuid(), expira_em timestamptz default now() + interval '7 days',
        aceito_em timestamptz, revogado_em timestamptz, criado_em timestamptz default now());
      create table public.operacao_limites_cnpj (usuario_id uuid primary key, limite integer, atualizado_em timestamptz);
      grant usage on schema public, auth to authenticated;
      insert into auth.users values ('${DONO}', 'dono@exemplo.com'), ('${CLIENTE}', 'cliente@exemplo.com');
      insert into public.admins values ('dono@exemplo.com', 'owner');
      insert into public.clientes values ('${CLIENTE}', 'Cliente', 'aprovado');
      insert into public.operacao_empresas values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000a1', 'Empresa A', '11222333000181');`);
    const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "seguranca_aal2_20261202.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);

    const como = async (sub, aal, comando) => {
      await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify({ sub, aal })}', false); set role authenticated;`);
      try { return await db.query(comando); } finally { await db.exec("reset role"); }
    };
    const pode = async (sub, aal) => (await como(sub, aal, "select public.pode_aprovar_cadastros() as v")).rows[0].v;

    assert.equal(await pode(DONO, "aal1"), false, "só a senha do dono não aprova cadastros");
    assert.equal(await pode(DONO, "aal2"), true, "dono com 2 etapas aprova");
    assert.equal(await pode(CLIENTE, "aal2"), false, "cliente com 2 etapas não vira admin");

    for (const chamada of ["select * from public.listar_empresas_convite_operacao()", "select * from public.listar_convites_empresa_operacao()",
      "select * from public.listar_acessos_empresa_operacao()", `select public.consultar_limite_cnpjs_cliente('${CLIENTE}')`,
      `select public.configurar_limite_cnpjs_cliente('${CLIENTE}', 2)`, `select public.revogar_acesso_empresa_operacao('${CLIENTE}')`,
      "select public.revogar_convite_empresa_operacao(gen_random_uuid())",
      "select public.criar_convite_empresa_operacao('00000000-0000-4000-8000-0000000000e1', 'x@exemplo.com', 'Fulano')"]) {
      await assert.rejects(como(DONO, "aal1", chamada), /proprietário administrativo/, `aal1 barrado: ${chamada}`);
      await assert.rejects(como(CLIENTE, "aal2", chamada), /proprietário administrativo/, `cliente barrado: ${chamada}`);
    }

    assert.equal((await como(DONO, "aal2", "select razao_social from public.listar_empresas_convite_operacao()")).rows[0].razao_social, "Empresa A");
    assert.equal((await como(DONO, "aal2", `select public.configurar_limite_cnpjs_cliente('${CLIENTE}', 2) as v`)).rows[0].v, 2);
    assert.equal((await como(DONO, "aal2", `select public.consultar_limite_cnpjs_cliente('${CLIENTE}') as v`)).rows[0].v, 2);
    const convite = await como(DONO, "aal2", "select public.criar_convite_empresa_operacao('00000000-0000-4000-8000-0000000000e1', 'x@exemplo.com', 'Fulano') as c");
    assert.ok(convite.rows[0].c.id, "dono com 2 etapas cria convite");
  } finally {
    await db.close();
  }
});
