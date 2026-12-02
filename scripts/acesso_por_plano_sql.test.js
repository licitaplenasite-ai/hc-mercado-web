const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// PGlite em memória roda supabase/acesso_por_plano_20261202.sql de verdade (2 vezes: idempotente) e prova o M1 da
// auditoria de 02/12: teste/plano vencido não lê a base de mercado; aprovado no prazo, membro da organização e admin
// leem; a chave de serviço (robôs) não é afetada. plano_efetivo_titular é um esboço que lê a tabela "bloqueio"; a
// regra real dele (vencimento, carência, teste) já é testada em supabase/testar_planos.sql.
const ATIVO = "00000000-0000-4000-8000-000000000001";
const VENCIDO = "00000000-0000-4000-8000-000000000002";
const PENDENTE = "00000000-0000-4000-8000-000000000003";
const ADMIN = "00000000-0000-4000-8000-000000000004";
const MEMBRO_DO_VENCIDO = "00000000-0000-4000-8000-000000000005";

test("acesso_por_plano_20261202.sql: base de mercado só para quem tem plano ou teste no prazo", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('teste.uid', true), '')::uuid $$;
      create table public.clientes (id uuid primary key, status text);
      create table public.bloqueio (titular uuid primary key, bloqueado boolean);
      create table public.membros (usuario uuid primary key, titular uuid);
      create function public.cliente_aprovado() returns boolean language sql stable security definer as $$
        select exists (select 1 from public.clientes where id = auth.uid() and status = 'aprovado') $$;
      create function public.pode_aprovar_cadastros() returns boolean language sql stable as $$ select auth.uid() = '${ADMIN}'::uuid $$;
      create function public.titular_do_usuario(p uuid) returns uuid language sql stable as $$
        select coalesce((select titular from public.membros where usuario = p), p) $$;
      create function public.plano_efetivo_titular(p uuid) returns jsonb language sql stable as $$
        select jsonb_build_object('bloqueado', b.bloqueado) from public.bloqueio b where b.titular = p $$;
      create table public.contratos (id int primary key);
      create table public.mercado_atas (id int primary key);
      create table public.filtros_do_cliente (id int primary key);
      insert into public.contratos values (1), (2); insert into public.mercado_atas values (1); insert into public.filtros_do_cliente values (1);
      alter table public.contratos enable row level security; alter table public.mercado_atas enable row level security;
      alter table public.filtros_do_cliente enable row level security;
      create policy contratos_select_autenticado on public.contratos for select to authenticated using (public.cliente_aprovado());
      create policy mercado_atas_select_autenticado on public.mercado_atas for select to authenticated using (public.cliente_aprovado());
      create policy filtros_select on public.filtros_do_cliente for select to authenticated using (true);
      grant usage on schema public, auth to authenticated, service_role;
      grant select on public.contratos, public.mercado_atas, public.filtros_do_cliente to authenticated, service_role;
      insert into public.clientes values ('${ATIVO}', 'aprovado'), ('${VENCIDO}', 'aprovado'), ('${PENDENTE}', 'pendente'),
        ('${MEMBRO_DO_VENCIDO}', 'aprovado');
      insert into public.bloqueio values ('${ATIVO}', false), ('${VENCIDO}', true), ('${PENDENTE}', false);
      insert into public.membros values ('${MEMBRO_DO_VENCIDO}', '${VENCIDO}');`);
    const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "acesso_por_plano_20261202.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);

    const contar = async (papel, uid, tabela = "contratos") => {
      await db.exec(`set teste.uid = '${uid || ""}'; set role ${papel};`);
      try { return (await db.query(`select count(*)::int as n from public.${tabela}`)).rows[0].n; } finally { await db.exec("reset role"); }
    };
    assert.equal(await contar("authenticated", ATIVO), 2, "plano ativo ou teste no prazo lê");
    assert.equal(await contar("authenticated", ATIVO, "mercado_atas"), 1);
    assert.equal(await contar("authenticated", VENCIDO), 0, "teste vencido não lê contratos");
    assert.equal(await contar("authenticated", VENCIDO, "mercado_atas"), 0, "teste vencido não lê atas");
    assert.equal(await contar("authenticated", MEMBRO_DO_VENCIDO), 0, "membro herda o plano vencido do titular");
    assert.equal(await contar("authenticated", PENDENTE), 0, "pendente continua sem acesso");
    assert.equal(await contar("authenticated", ADMIN), 0, "admin sem cadastro passa no plano mas a policy antiga ainda exige aprovado");
    assert.equal(await contar("service_role", null), 2, "robôs com a chave de serviço não mudam");
    assert.equal(await contar("authenticated", VENCIDO, "filtros_do_cliente"), 1, "tabela fora da lista (dado do cliente) não muda");

    const com = async (uid) => {
      await db.exec(`set teste.uid = '${uid || ""}'; set role authenticated;`);
      try { return (await db.query("select public.cliente_com_acesso() as v")).rows[0].v; } finally { await db.exec("reset role"); }
    };
    assert.equal(await com(ATIVO), true);
    assert.equal(await com(VENCIDO), false);
    assert.equal(await com(ADMIN), true, "admin passa na função usada pelos proxies");
    assert.equal(await com(null), false, "sem sessão, sem acesso");
    // Sem linha de plano (função devolve vazio): fecha.
    await db.exec(`delete from public.bloqueio where titular = '${ATIVO}'`);
    assert.equal(await com(ATIVO), false);
  } finally {
    await db.close();
  }
});
