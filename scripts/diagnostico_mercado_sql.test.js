const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const D = require("../netlify/functions/_diagnostico_mercado");
const P = require("../netlify/functions/prospeccao");

// PGlite em memória roda supabase/diagnostico_mercado.sql de verdade (2 vezes: idempotente) e prova a RLS: só quem passa
// admin_planos_autorizado() (dono com 2 fatores, de planos_e_recursos.sql) lê e grava. Aqui a função é um esboço que lê
// um ajuste da sessão; a regra real dela já é testada em supabase/testar_planos.sql.
test("diagnostico_mercado.sql: idempotente e fechado para quem não é o dono com 2 fatores", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create function public.admin_planos_autorizado() returns boolean language sql stable as $$ select coalesce(current_setting('teste.dono', true), '') = 'sim' $$;
      grant usage on schema public to authenticated;
      create table public.dados_robo (chave text primary key, dado jsonb);
      create table public.prospeccao_itens (id text primary key, tipo text, uf text, objeto text, data_ref date, valor_total numeric, busca text not null default '');
      create table public.prospeccao_busca (id text primary key, tipo text, uf text, data_ref date, valor_total numeric, texto text not null default '');
      insert into public.prospeccao_itens values ('a1','ata','AM','Caldeira a lenha','2027-01-01',10,'caldeira lenha'), ('a2','ata','SP','Gerador de vapor','2027-02-01',20,'gerador vapor'),
        ('a3','ata','AM','Papel A4','2027-01-01',5,'papel a4'), ('a4','ata','AM','Caldeira velha','2020-01-01',5,'caldeira velha');
      insert into public.prospeccao_busca select id, tipo, uf, data_ref, valor_total, busca from public.prospeccao_itens;
      insert into public.dados_robo values ('prospeccao_busca_pronta', '{}');`);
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
    // RPC das atas/vigentes/PCA: só o dono; frase = todas as palavras; UF opcional; data a partir de p_de.
    const rpc = "select id from public.diagnostico_prospeccao('ata', %s, '2026-12-01', null, '[[\"caldeira\"],[\"gerador\",\"vapor\"]]'::jsonb, 100) order by id";
    assert.deepEqual((await como(true, rpc.replace("%s", "null"))).rows.map((r) => r.id), ["a1", "a2"]);
    assert.deepEqual((await como(true, rpc.replace("%s", "array['AM']"))).rows.map((r) => r.id), ["a1"]);
    // Uma consulta por UF somando até o limite; janela fechada em p_de + 365 (a5 de 2028 fica de fora).
    await db.exec("insert into public.prospeccao_itens values ('a5','ata','SP','Caldeira nova','2028-06-01',1,'caldeira nova'), ('a6','ata','AM','Caldeira 2','2027-03-01',1,'caldeira dois'); insert into public.prospeccao_busca select id, tipo, uf, data_ref, valor_total, busca from public.prospeccao_itens where id in ('a5','a6')");
    assert.deepEqual((await como(true, rpc.replace("%s", "array['AM','SP']"))).rows.map((r) => r.id), ["a1", "a2", "a6"]);
    assert.equal((await como(true, rpc.replace("%s", "array['AM','SP']").replace(", 100)", ", 2)"))).rows.length, 2, "para no limite somando as UFs");
    await assert.rejects(como(true, rpc.replace("%s", "null").replace("null, '[[", "'2028-01-06', '[[")), /parâmetros inválidos/, "janela maior que 400 dias é recusada");
    // Contrato JS x SQL: os parâmetros exatos que a rota monta (consultas().prospeccaoRpc) passam pela RPC nos três tipos.
    await db.exec("insert into public.prospeccao_itens values ('p1','pca','AM','Caldeira','2027-12-20',1,'caldeira'), ('c1','contrato','SP','Caldeira','2027-05-01',1,'caldeira'); insert into public.prospeccao_busca select id, tipo, uf, data_ref, valor_total, busca from public.prospeccao_itens where id in ('p1','c1'); insert into public.dados_robo values ('prospeccao_busca_pronta', '{}') on conflict do nothing");
    const filtro = D.validarPedido({ cnpj: "11222333000181", termos: "caldeira", ufs: ["AM", "SP"] });
    const q = D.consultas(filtro, Date.parse("2026-12-01T15:00:00Z"));
    const frases = P.validar({ tipo: "ata", palavras: filtro.termos.join(","), dias: 365 }).frases;
    const chamar = async (tipo, ufs) => {
      const { corpo: c } = q.prospeccaoRpc(tipo, ufs, frases);
      await db.exec("set teste.dono = 'sim'; set role authenticated;");
      try {
        return (await db.query("select id from public.diagnostico_prospeccao($1, case when $2::jsonb is null then null else array(select jsonb_array_elements_text($2::jsonb)) end, $3::date, $4::date, $5::jsonb, $6) order by id",
          [c.p_tipo, c.p_ufs === null ? null : JSON.stringify(c.p_ufs), c.p_de, c.p_ate, JSON.stringify(c.p_frases), c.p_limite])).rows.map((r) => r.id);
      } finally { await db.exec("reset role"); }
    };
    assert.deepEqual(await chamar("pca", filtro.ufs), ["p1"], "PCA com p_ate = hoje + 400 (2027-12-20 entra)");
    // PCA: maior valor primeiro, no ano todo (antes o limite enchia com dezembro).
    await db.exec("insert into public.prospeccao_itens values ('p2','pca','AM','Caldeira','2026-12-02',5,'caldeira'), ('p3','pca','AM','Caldeira grande','2027-09-01',900,'caldeira grande'); insert into public.prospeccao_busca select id, tipo, uf, data_ref, valor_total, busca from public.prospeccao_itens where id in ('p2','p3')");
    await db.exec("set teste.dono = 'sim'; set role authenticated;");
    try {
      const pca = async (lim) => (await db.query(`select id from public.diagnostico_prospeccao('pca', array['AM'], '2026-12-01', '2028-01-05', '[["caldeira"]]'::jsonb, ${lim})`)).rows.map((r) => r.id);
      assert.deepEqual(await pca(1), ["p3"], "limite 1 traz o maior valor, não o mais próximo");
      assert.deepEqual(await pca(10), ["p3", "p2", "p1"], "ordem por valor (900, 5, 1)");
      const atas = (await db.query(`select id from public.diagnostico_prospeccao('ata', array['AM'], '2026-12-01', null, '[["caldeira"]]'::jsonb, 10)`)).rows.map((r) => r.id);
      assert.deepEqual(atas, ["a1", "a6"], "ata segue pela data");
    } finally { await db.exec("reset role"); }
    assert.deepEqual(await chamar("contrato", filtro.ufs), ["c1"]);
    assert.deepEqual(await chamar("ata", filtro.ufs), ["a1", "a6"]);
    assert.deepEqual(await chamar("ata", null), ["a1", "a6"]);
    await assert.rejects(como(false, rpc.replace("%s", "null")), /não autorizado/);
    await assert.rejects(como(true, rpc.replace("%s", "null").replace('"caldeira"', '"cal%"')), /palavra inválida/);
    await db.exec("delete from public.dados_robo");
    assert.deepEqual((await como(true, rpc.replace("%s", "array['SP']"))).rows.map((r) => r.id), ["a2"], "sem a cópia pronta, lê prospeccao_itens");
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
