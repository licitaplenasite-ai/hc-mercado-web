-- "Minhas propostas" (propostas.html): itens da proposta de um processo, preenchidos pelo cliente a partir dos itens do
-- PNCP (marca, modelo, fabricante, valor unitário com 4 casas, piso). É a fonte do GET /api/proposta-lote que a extensão
-- usa para preencher o cadastro de propostas do Compras.gov (a extensão nunca clica em Salvar).
-- Uma linha por processo; os itens ficam em jsonb (até 1.000), conferidos de novo no servidor (propostas-cadastro.js).
-- O valor tem 4 casas e por isso não usa operacao_itens_resultado.valor_unitario_proposta (numeric 15,2, entra no hash do kit).
-- Idempotente (pode rodar mais de uma vez no SQL Editor do Supabase), transação única, não apaga dados.
-- Rodar depois do 01-aplicar.sql (que já traz operacao_acompanhamento.sql e seguranca_operacao.sql).
begin;
do $$ begin
 if to_regprocedure('public.pode_acessar_processo_operacao(uuid,uuid)') is null
  or to_regprocedure('public.pode_escrever_processo_operacao(uuid,uuid)') is null
  or to_regclass('public.operacao_processos_id_org_idx') is null then
  raise exception 'Aplique antes 01-aplicar.sql (operacao_acompanhamento.sql e seguranca_operacao.sql)';
 end if;
end $$;

create table if not exists public.operacao_propostas (
  processo_id uuid primary key,
  organizacao_id uuid not null,
  status text not null default 'rascunho' check (status in ('rascunho', 'pronta')),
  itens jsonb not null default '[]'::jsonb
    check (jsonb_typeof(itens) = 'array' and jsonb_array_length(itens) <= 1000 and octet_length(itens::text) <= 2000000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  foreign key (processo_id, organizacao_id) references public.operacao_processos(id, organizacao_id) on delete cascade
);
create index if not exists operacao_propostas_org_idx on public.operacao_propostas (organizacao_id, atualizado_em desc);

-- Mesma regra das outras tabelas do processo (seguranca_operacao.sql): lê quem acessa a empresa; escreve gestor/operador.
alter table public.operacao_propostas enable row level security;
revoke all on public.operacao_propostas from public, anon;
grant select, insert, update, delete on public.operacao_propostas to authenticated;
grant all on public.operacao_propostas to service_role;
drop policy if exists operacao_propostas_da_empresa on public.operacao_propostas;
drop policy if exists operacao_propostas_da_empresa_escrita on public.operacao_propostas;
create policy operacao_propostas_da_empresa on public.operacao_propostas for select to authenticated
  using (public.pode_acessar_processo_operacao(organizacao_id, processo_id));
create policy operacao_propostas_da_empresa_escrita on public.operacao_propostas for all to authenticated
  using (public.pode_escrever_processo_operacao(organizacao_id, processo_id))
  with check (public.pode_escrever_processo_operacao(organizacao_id, processo_id));

-- atualizado_em é do banco, não do navegador (relógio errado no computador do cliente não bagunça a lista).
create or replace function public.operacao_propostas_carimbar()
returns trigger language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now();
  return new;
end $$;
revoke all on function public.operacao_propostas_carimbar() from public, anon, authenticated;
drop trigger if exists operacao_propostas_carimbar on public.operacao_propostas;
create trigger operacao_propostas_carimbar before insert or update on public.operacao_propostas
  for each row execute function public.operacao_propostas_carimbar();

notify pgrst, 'reload schema';
commit;
