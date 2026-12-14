const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

// PGlite em memória roda supabase/escrita_sem_regravar.sql de verdade (2 vezes: idempotente) e faz o upsert do mesmo
// jeito que o PostgREST (insert ... on conflict do update set <colunas do payload> = excluded.<coluna>).
// Prova a regra: linha igual não gera versão nova (xmin parado), linha mudada e inédita gravam, e na prospecção a
// linha igual renova coletado_em quando a marca gravada tem 7 dias ou mais.
const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "escrita_sem_regravar.sql"), "utf8");

async function banco() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated;
    create table public.oportunidades_abertas (chave text primary key, objeto text not null default '', uf text, dado jsonb not null,
      atualizado_em timestamptz not null default now());
    create table public.contratos (numero_controle_pncp text primary key, objeto text not null default '', dado jsonb not null,
      atualizado_em timestamptz not null default now());
    create table public.prospeccao_itens (id text primary key, tipo text not null, valor_total numeric, busca text not null default '',
      coletado_em timestamptz not null default now());`);
  await db.exec(sql);
  await db.exec(sql);
  return db;
}
const xmin = async (db, tabela, chave, valor) => (await db.query(`select xmin::text as x from public.${tabela} where ${chave} = $1`, [valor])).rows[0].x;

test("oportunidades_abertas e contratos: upsert igual (só atualizado_em diferente) não regrava; mudança grava", async () => {
  const db = await banco();
  try {
    const upOp = (dado, em) => db.query(`insert into public.oportunidades_abertas (chave, objeto, uf, dado, atualizado_em) values ('k1', 'Papel', 'AM', $1, $2)
      on conflict (chave) do update set objeto = excluded.objeto, uf = excluded.uf, dado = excluded.dado`, [dado, em]);
    await upOp({ a: 1, b: 2 }, "2026-12-01T00:00:00Z");
    const x0 = await xmin(db, "oportunidades_abertas", "chave", "k1");
    await upOp({ b: 2, a: 1 }, "2026-12-14T00:00:00Z"); // mesma jsonb em outra ordem de chaves
    assert.equal(await xmin(db, "oportunidades_abertas", "chave", "k1"), x0, "linha igual não pode virar versão nova");
    await upOp({ a: 1, b: 3 }, "2026-12-14T00:00:00Z");
    assert.notEqual(await xmin(db, "oportunidades_abertas", "chave", "k1"), x0, "linha mudada tem de gravar");
    assert.deepEqual((await db.query("select dado from public.oportunidades_abertas")).rows[0].dado, { a: 1, b: 3 });

    const upCt = (dado, em) => db.query(`insert into public.contratos (numero_controle_pncp, objeto, dado, atualizado_em) values ('c1', 'Obra', $1, $2)
      on conflict (numero_controle_pncp) do update set objeto = excluded.objeto, dado = excluded.dado, atualizado_em = excluded.atualizado_em`, [dado, em]);
    await upCt({ v: 10 }, "2026-12-01T00:00:00Z");
    const c0 = await xmin(db, "contratos", "numero_controle_pncp", "c1");
    await upCt({ v: 10 }, "2026-12-14T00:00:00Z");
    const igual = (await db.query("select xmin::text as x, atualizado_em from public.contratos")).rows[0];
    assert.equal(igual.x, c0);
    assert.equal(igual.atualizado_em.toISOString(), "2026-12-01T00:00:00.000Z", "fica a hora da última mudança real");
    await upCt({ v: 11 }, "2026-12-14T00:00:00Z");
    assert.equal((await db.query("select atualizado_em from public.contratos")).rows[0].atualizado_em.toISOString(), "2026-12-14T00:00:00.000Z");
  } finally {
    await db.close();
  }
});

test("prospeccao_itens: igual com marca recente é pulada; igual com marca de 7+ dias renova coletado_em; mudança grava", async () => {
  const db = await banco();
  try {
    const up = (valor, em) => db.query(`insert into public.prospeccao_itens (id, tipo, valor_total, busca, coletado_em) values ('pca:1', 'pca', $1, 'papel', $2)
      on conflict (id) do update set tipo = excluded.tipo, valor_total = excluded.valor_total, busca = excluded.busca, coletado_em = excluded.coletado_em`, [valor, em]);
    const coletado = async () => (await db.query("select coletado_em from public.prospeccao_itens")).rows[0].coletado_em.toISOString();
    await up(100, "2026-12-01T00:00:00Z");
    await up(100, "2026-12-07T23:00:00Z"); // 6 dias e 23 h depois: pula
    assert.equal(await coletado(), "2026-12-01T00:00:00.000Z");
    await up(100, "2026-12-08T00:00:00Z"); // 7 dias: renova a marca (senão a limpeza do robô apagaria)
    assert.equal(await coletado(), "2026-12-08T00:00:00.000Z");
    await up(150, "2026-12-09T00:00:00Z"); // mudou: grava na hora
    assert.equal(await coletado(), "2026-12-09T00:00:00.000Z");
    assert.equal(Number((await db.query("select valor_total from public.prospeccao_itens")).rows[0].valor_total), 150);
  } finally {
    await db.close();
  }
});
