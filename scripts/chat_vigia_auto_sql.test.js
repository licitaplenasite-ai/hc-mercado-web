const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// PGlite em memória roda supabase/chat_vigia_auto_20261203.sql de verdade (2 vezes: idempotente) sobre os SQL reais da
// operação. pg_net e Vault são esboços (schema net / vault com o mesmo formato); pg_cron fica desligado (só o aviso).
// Prova: a RLS da marca (gestor sim, leitura e outra organização não), o carimbo do "desde", a regra de quando ligar
// (sessão mais tarde entre PNCP e CRM), o disparo único em 5h50, a falha do GitHub e a ausência do token.
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sql = (nome) => fs.readFileSync(path.join(__dirname, "..", "supabase", nome), "utf8");

async function banco() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
    create schema storage; create table storage.buckets(id text primary key, name text, public boolean);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1, '/')$$;
    create table public.clientes(id uuid primary key, status text, nome text, empresa text, cnpj text);
    create table public.admins(email text, role text);
    grant usage on schema auth, storage, public to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;`);
  for (const f of ["operacao_licitacoes.sql", "operacao_acompanhamento.sql", "limite_cnpjs_operacao.sql", "acesso_empresa_convites.sql",
    "identificacao_empresa.sql", "seguranca_operacao.sql"]) await db.exec(sql(f));
  // Esboços: monitor (operacao_monitor_edital.sql), dados_robo (painel_objetos_sem_sql.sql), pg_net e Vault.
  await db.exec(`create table public.operacao_monitor_processos(processo_id uuid primary key, encerramento_propostas timestamptz);
    create table public.operacao_monitor_mudancas(processo_id uuid, chave text); create publication supabase_realtime;
    create table public.dados_robo(chave text primary key, dado jsonb not null, atualizado_em timestamptz not null default now());
    alter table public.dados_robo enable row level security;
    create schema net; create table net._http_response(id bigint primary key, status_code int);
    create table net.pedidos(id bigserial primary key, url text, body jsonb, headers jsonb);
    create function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as
      $$insert into net.pedidos(url, body, headers) values (url, body, headers) returning id$$;
    create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
    grant select, insert, update, delete on all tables in schema public to authenticated;`);
  for (const n of [101, 102, 103]) {
    await db.query("insert into auth.users values($1, $2)", [id(n), `f${n}@example.invalid`]);
    await db.query("insert into clientes(id, status) values($1, 'aprovado')", [id(n)]);
  }
  await db.query("insert into operacao_organizacoes(id, nome, owner_id) values($1, 'Org A', $3), ($2, 'Org B', $4)", [id(1), id(2), id(101), id(103)]);
  await db.query("insert into operacao_empresas(id, organizacao_id, razao_social, cnpj) values($1, $3, 'A', '11222333000181'), ($2, $4, 'B', '11222333000343')", [id(11), id(13), id(1), id(2)]);
  await db.query(`insert into operacao_membros(organizacao_id, usuario_id, papel, empresa_id) values ($1, $3, 'gestor', null), ($1, $4, 'leitura', null), ($2, $5, 'gestor', null)`,
    [id(1), id(2), id(101), id(102), id(103)]);
  await db.query("insert into operacao_processos(id, organizacao_id, empresa_id, objeto) values($1, $2, $3, 'TRE-AM')", [id(20), id(1), id(11)]);
  await db.exec(sql("avisos_celular.sql"));
  await db.exec("grant select on public.avisos_celular_preferencias to authenticated"); // como o padrão do Supabase; o arquivo tira a escrita
  await db.exec(sql("chat_vigia_auto_20261203.sql"));
  await db.exec(sql("chat_vigia_auto_20261203.sql"));
  return db;
}

async function como(db, usuario, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${usuario}', false);`);
  try { return await fn(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);"); }
}

test("chat_vigiar: gestor marca (o banco carimba o 'desde'); leitura e outra organização não mexem", async () => {
  const db = await banco();
  try {
    const marcar = (u, v) => como(db, u, () => db.query("update operacao_processos set chat_vigiar = $1, chat_vigiar_desde = '2000-01-01' where id = $2 returning id", [v, id(20)]));
    assert.equal((await marcar(id(102), true)).rows.length, 0, "papel leitura não altera");
    assert.equal((await marcar(id(103), true)).rows.length, 0, "outra organização nem enxerga");
    assert.equal((await marcar(id(101), true)).rows.length, 1);
    const r = (await db.query("select chat_vigiar, chat_vigiar_desde from operacao_processos where id = $1", [id(20)])).rows[0];
    assert.equal(r.chat_vigiar, true);
    assert.ok(new Date(r.chat_vigiar_desde).getFullYear() > 2020, "o cliente não escolhe o 'desde'");
    await marcar(id(101), false);
    assert.equal((await db.query("select chat_vigiar_desde from operacao_processos where id = $1", [id(20)])).rows[0].chat_vigiar_desde, null);
    const pub = await db.query("select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'operacao_monitor_mudancas'");
    assert.equal(pub.rows.length, 1, "chat ao vivo: tabela na publicação do Realtime (e o SQL rodou 2 vezes sem erro)");
    for (const f of ["chat_vigia_tick(timestamptz)", "chat_vigia_precisa(timestamptz)"]) {
      const pode = await db.query(`select has_function_privilege('authenticated', 'public.${f}', 'execute') as p`);
      assert.equal(pode.rows[0].p, false, `${f} fora do alcance do site`);
    }
  } finally { await db.close(); }
});

test("chat_vigia_tick: sem token não dispara; sessão do CRM em 10 min dispara 1 vez; 401 grava erro e tenta de novo", async () => {
  const db = await banco();
  try {
    const agora = "2026-12-03T17:50:00Z"; // 10 min antes da sessão do TRE-AM (18h UTC)
    const tick = async (t = agora) => (await db.query("select public.chat_vigia_tick($1::timestamptz) as r", [t])).rows[0].r;
    // PNCP com o fim das propostas (27/11), CRM com a sessão de hoje: vale a mais tarde.
    await db.query("insert into operacao_monitor_processos values($1, '2026-11-27T12:00:00Z')", [id(20)]);
    await db.query("update operacao_processos set data_sessao = '2026-12-03T18:00:00Z' where id = $1", [id(20)]);
    assert.equal(await tick(), "sem o segredo github_dispatch_token no Vault");
    await db.exec("insert into vault.decrypted_secrets values('github_dispatch_token', 'tok-de-teste')");
    assert.equal(await tick(), "nenhuma sessão marcada agora", "sem a marca, não liga");
    await db.query("update operacao_processos set chat_vigiar = true where id = $1", [id(20)]);
    assert.equal(await tick("2026-12-03T17:30:00Z"), "nenhuma sessão marcada agora", "30 min antes ainda é cedo");
    assert.equal(await tick(), "vigia disparado");
    const p = (await db.query("select url, body, headers from net.pedidos")).rows;
    assert.equal(p.length, 1);
    assert.match(p[0].url, /\/repos\/licitaplenasite-ai\/hc-mercado-web\/actions\/workflows\/chat-portais\.yml\/dispatches$/);
    assert.deepEqual(p[0].body, { ref: "main", inputs: { minutos: "350" } });
    assert.equal(p[0].headers.Authorization, "Bearer tok-de-teste");
    assert.equal(await tick("2026-12-03T18:30:00Z"), "vigia já ligado", "um disparo cobre 5h50");

    // GitHub recusou (401): grava o erro e dispara de novo no tick seguinte.
    await db.exec("insert into net._http_response values(1, 401)");
    assert.equal(await tick("2026-12-03T18:35:00Z"), "vigia disparado");
    const e = (await db.query("select dado from dados_robo where chave = 'chat_vigia_disparo'")).rows[0].dado;
    assert.equal(e.falhas, 1);
    assert.match(e.ultimo_erro, /GitHub HTTP 401/);
    assert.ok(!JSON.stringify(e).includes("tok-de-teste"), "o token nunca vai para dados_robo");

    // 204: zera as falhas; processo perdido não liga mais.
    await db.exec("insert into net._http_response values(2, 204)");
    assert.equal(await tick("2026-12-03T18:40:00Z"), "vigia já ligado");
    assert.equal((await db.query("select dado from dados_robo where chave = 'chat_vigia_disparo'")).rows[0].dado.falhas, 0);
    await db.query("update operacao_processos set status = 'perdido' where id = $1", [id(20)]);
    assert.equal((await db.query("select public.chat_vigia_precisa('2026-12-03T18:40:00Z') as p")).rows[0].p, false);
  } finally { await db.close(); }
});

test("e-mail do aviso do chat: cada um grava e lê só o seu, validado; gravar direto na tabela é negado", async () => {
  const db = await banco();
  try {
    const definir = (u, e) => como(db, u, () => db.query("select public.definir_email_aviso_chat($1) as r", [e]));
    assert.equal((await definir(id(101), "  Alertas@Empresa.com.br ")).rows[0].r, "alertas@empresa.com.br");
    await assert.rejects(definir(id(101), "sem-arroba"), /E-mail inválido/);
    await definir(id(103), "outra@empresa.com.br");
    const meu = await como(db, id(101), () => db.query("select usuario_id, email_aviso_chat from avisos_celular_preferencias"));
    assert.deepEqual(meu.rows, [{ usuario_id: id(101), email_aviso_chat: "alertas@empresa.com.br" }], "só a própria linha");
    await assert.rejects(como(db, id(101), () => db.query("update avisos_celular_preferencias set email_aviso_chat = 'x@y.com'")), /permission denied/);
    assert.equal((await definir(id(101), "")).rows[0].r, null, "vazio volta ao e-mail da conta");
  } finally { await db.close(); }
});

test("chat_vigia_encerrados_20261223.sql: pregão encerrado não liga o vigia; sem linha no monitor segue a regra de antes", async () => {
  const db = await banco();
  try {
    await db.exec(sql("chat_vigia_encerrados_20261223.sql"));
    await db.exec(sql("chat_vigia_encerrados_20261223.sql")); // idempotente
    const precisa = async () => (await db.query("select public.chat_vigia_precisa('2026-12-03T17:50:00Z') as p")).rows[0].p;
    await db.query("update operacao_processos set chat_vigiar = true, data_sessao = '2026-12-03T18:00:00Z' where id = $1", [id(20)]);
    assert.equal(await precisa(), true, "sem linha no monitor: vale a sessão do CRM");
    await db.query("insert into operacao_monitor_processos(processo_id, encerramento_propostas) values($1, '2026-11-27T12:00:00Z')", [id(20)]);
    assert.equal(await precisa(), true);
    await db.query("update operacao_monitor_processos set chat_encerrado_em = now(), chat_encerrado_motivo = 'licitação homologada' where processo_id = $1", [id(20)]);
    assert.equal(await precisa(), false, "encerrado: não dispara");
    await assert.rejects(db.query("update operacao_monitor_processos set chat_encerrado_motivo = repeat('x', 201)"), /chat_encerrado_motivo_chk/);
    const pode = await db.query("select has_function_privilege('authenticated', 'public.chat_vigia_precisa(timestamptz)', 'execute') as p");
    assert.equal(pode.rows[0].p, false);
  } finally { await db.close(); }
});
