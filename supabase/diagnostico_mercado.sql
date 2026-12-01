-- ============================================================================
-- LicitaPlena — Diagnóstico de Mercado (diagnostico.html): ferramenta PESSOAL do dono, não é vendida.
-- Duas tabelas pequenas, só do admin owner com 2 fatores (public.admin_planos_autorizado(), de planos_e_recursos.sql):
--   diagnostico_ramos       conjuntos de termos/exclusões por ramo ("cfg por ramo"), para reaproveitar;
--   diagnosticos_mercado    histórico dos diagnósticos gerados (empresa, data, resumo JSON) para reabrir.
-- Sem estas tabelas a página funciona igual: não salva o histórico (avisa) e guarda os ramos no navegador.
-- Os números vêm de leituras indexadas feitas pela rota /api/diagnostico-mercado com a chave de serviço; nenhuma
-- função nova de agregação foi necessária.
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

-- ----------------------------------------------------------------------------------------------------------------
-- Nota de índices (NÃO roda aqui; só se a rota avisar "a busca no Brasil inteiro demorou demais" com frequência).
-- Em produção, um por vez e fora de transação:
--   create index concurrently if not exists comprasgov_resultados_uf_data_idx on public.comprasgov_resultados (uf, data_resultado desc);
--   create index concurrently if not exists oportunidades_abertas_uf_encerramento_idx on public.oportunidades_abertas (uf, encerramento);
-- ----------------------------------------------------------------------------------------------------------------
