-- ============================================================================
-- LicitaPlena — Diagnóstico de Mercado (diagnostico.html): ferramenta PESSOAL do dono, não é vendida.
-- Duas tabelas pequenas, só do admin owner com 2 fatores (public.admin_planos_autorizado(), de planos_e_recursos.sql):
--   diagnostico_ramos       conjuntos de termos/exclusões por ramo ("cfg por ramo"), para reaproveitar;
--   diagnosticos_mercado    histórico dos diagnósticos gerados (empresa, data, resumo JSON) para reabrir.
-- Sem estas tabelas a página funciona igual: não salva o histórico (avisa) e guarda os ramos no navegador.
-- Os números vêm de leituras indexadas feitas pela rota /api/diagnostico-mercado com a chave de serviço; nenhuma
-- função nova de agregação foi necessária.
--
-- LGPD: base legal = legítimo interesse do controlador (art. 7º, IX, Lei 13.709/2018) para prospecção comercial
-- B2B da própria assessoria. Os dados são públicos (PNCP, Compras.gov.br e base aberta de CNPJ da Receita) e de
-- empresas; não guarda sócio, CPF, e-mail ou telefone de pessoa. Acesso só do admin owner com 2 fatores (RLS abaixo).
-- Retenção: diagnóstico salvo é apagado depois de 180 dias (gatilho a cada gravação; o dono também pode chamar
-- public.diagnosticos_mercado_limpar() à mão).
--
-- Aplicar manualmente no SQL Editor DEPOIS de planos_e_recursos.sql. Idempotente (pode rodar de novo).
-- ============================================================================

create table if not exists public.diagnostico_ramos (
  id bigint generated always as identity primary key,
  nome text not null unique check (length(nome) between 2 and 80),
  termos text not null check (length(termos) between 3 and 2000),
  exclusoes text not null default '' check (length(exclusoes) <= 4000),
  atualizado_em timestamptz not null default now()
);

create table if not exists public.diagnosticos_mercado (
  id bigint generated always as identity primary key,
  cnpj text not null check (cnpj ~ '^[0-9]{14}$'),
  empresa text check (empresa is null or length(empresa) <= 300),
  ramo text check (ramo is null or length(ramo) <= 80),
  filtros jsonb not null default '{}'::jsonb,
  -- {resumo, linhas}: o mesmo JSON que a rota devolveu (listas já cortadas no topo N, ~300 KB no máximo).
  dados jsonb not null check (pg_column_size(dados) <= 1500000),
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
create index if not exists diagnosticos_mercado_criado_em_idx on public.diagnosticos_mercado (criado_em desc);
create index if not exists diagnosticos_mercado_cnpj_idx on public.diagnosticos_mercado (cnpj);

alter table public.diagnostico_ramos enable row level security;
alter table public.diagnosticos_mercado enable row level security;
revoke all on public.diagnostico_ramos, public.diagnosticos_mercado from anon;
grant select, insert, update, delete on public.diagnostico_ramos, public.diagnosticos_mercado to authenticated;

-- Só o dono com 2 fatores lê e grava (cliente comum, admin da equipe e sessão sem código: nada).
drop policy if exists diagnostico_ramos_tudo_dono on public.diagnostico_ramos;
create policy diagnostico_ramos_tudo_dono on public.diagnostico_ramos for all to authenticated
  using (public.admin_planos_autorizado()) with check (public.admin_planos_autorizado());

drop policy if exists diagnosticos_mercado_tudo_dono on public.diagnosticos_mercado;
create policy diagnosticos_mercado_tudo_dono on public.diagnosticos_mercado for all to authenticated
  using (public.admin_planos_autorizado()) with check (public.admin_planos_autorizado());

-- Retenção de 180 dias: a cada diagnóstico salvo, os de mais de 180 dias saem. Chamável à mão só pelo dono.
create or replace function public.diagnosticos_mercado_limpar(p_dias integer default 180)
returns integer
language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  if not public.admin_planos_autorizado() then raise exception 'Acesso não autorizado' using errcode = '42501'; end if;
  delete from public.diagnosticos_mercado where criado_em < now() - make_interval(days => greatest(coalesce(p_dias, 180), 1));
  get diagnostics v = row_count;
  return v;
end;
$$;
revoke all on function public.diagnosticos_mercado_limpar(integer) from public, anon;
grant execute on function public.diagnosticos_mercado_limpar(integer) to authenticated;

create or replace function public.diagnosticos_mercado_reter() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.diagnosticos_mercado where criado_em < now() - interval '180 days';
  return null;
end;
$$;
revoke all on function public.diagnosticos_mercado_reter() from public, anon, authenticated;
drop trigger if exists diagnosticos_mercado_reter on public.diagnosticos_mercado;
create trigger diagnosticos_mercado_reter after insert on public.diagnosticos_mercado
  for each statement execute function public.diagnosticos_mercado_reter();

-- ----------------------------------------------------------------------------------------------------------------
-- Nota de índices (NÃO roda aqui; só se a rota avisar "a busca no Brasil inteiro demorou demais" com frequência).
-- Em produção, um por vez e fora de transação:
--   create index concurrently if not exists comprasgov_resultados_uf_data_idx on public.comprasgov_resultados (uf, data_resultado desc);
--   create index concurrently if not exists oportunidades_abertas_uf_encerramento_idx on public.oportunidades_abertas (uf, encerramento);
-- ----------------------------------------------------------------------------------------------------------------
