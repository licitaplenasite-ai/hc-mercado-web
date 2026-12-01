-- ============================================================================
-- LicitaPlena — Diagnóstico de Mercado (diagnostico.html): ferramenta PESSOAL do dono, não é vendida.
-- Duas tabelas pequenas, só do admin owner com 2 fatores (public.admin_planos_autorizado(), de planos_e_recursos.sql):
--   diagnostico_ramos       conjuntos de termos/exclusões por ramo ("cfg por ramo"), para reaproveitar;
--   diagnosticos_mercado    histórico dos diagnósticos gerados (empresa, data, resumo JSON) para reabrir.
-- Sem estas tabelas a página funciona igual: não salva o histórico (avisa) e guarda os ramos no navegador.
-- Contratos, editais e preços: leituras indexadas por UF feitas pela rota com a chave de serviço. Atas, vigentes e PCA:
-- função diagnostico_prospeccao (abaixo), que lê a cópia estreita prospeccao_busca (a leitura direta em prospeccao_itens
-- estourava o tempo em produção, 01/12). Índices novos em supabase/diagnostico_mercado_indices.sql (concurrently).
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

-- Atas, contratos vigentes e PCA do diagnóstico: a mesma busca da tela Prospecção (buscar_prospeccao), só que para o dono
-- (admin_planos_autorizado, com 2 fatores), com várias UFs de uma vez (p_ufs nulo = Brasil) e sem os três níveis.
-- Filtra na cópia estreita prospeccao_busca (index-only em (tipo, uf, data_ref) include texto) e só lê de
-- prospeccao_itens as até p_limite linhas devolvidas, pelo id. Frase = todas as palavras dela no texto; frases somam (or).
-- Enquanto a carga da cópia não terminou (sem prospeccao_busca_pronta), filtra em prospeccao_itens.busca.
create or replace function public.diagnostico_prospeccao(p_tipo text, p_ufs text[], p_de date, p_ate date, p_frases jsonb, p_limite integer default 600)
returns setof public.prospeccao_itens
language plpgsql stable security definer set search_path = '' as $$
declare
  f jsonb; w text;
  pronta boolean := exists (select 1 from public.dados_robo where chave = 'prospeccao_busca_pronta');
begin
  if not public.admin_planos_autorizado() then raise exception 'Acesso não autorizado' using errcode = '42501'; end if;
  if p_tipo is null or p_tipo not in ('pca', 'ata', 'contrato') or p_de is null or p_limite is null or p_limite not between 1 and 1000
     or (p_ufs is not null and (cardinality(p_ufs) not between 1 and 27 or exists (select 1 from unnest(p_ufs) u where u !~ '^[A-Z]{2}$')))
     or jsonb_typeof(p_frases) is distinct from 'array' or jsonb_array_length(p_frases) not between 1 and 8 then
    raise exception 'diagnostico_prospeccao: parâmetros inválidos' using errcode = '22023';
  end if;
  for f in select value from jsonb_array_elements(p_frases) loop
    if jsonb_typeof(f) <> 'array' or jsonb_array_length(f) not between 1 and 5 then raise exception 'diagnostico_prospeccao: frase inválida' using errcode = '22023'; end if;
    for w in select value from jsonb_array_elements_text(f) loop
      if w !~ '^[a-z0-9]+$' or length(w) not between 2 and 300 then raise exception 'diagnostico_prospeccao: palavra inválida' using errcode = '22023'; end if;
    end loop;
  end loop;
  if pronta then
    return query select p.* from public.prospeccao_itens p join (
      select b.id, b.data_ref, b.valor_total from public.prospeccao_busca b
      where b.tipo = p_tipo and b.data_ref >= p_de and (p_ate is null or b.data_ref <= p_ate) and (p_ufs is null or b.uf = any (p_ufs))
        and exists (select 1 from jsonb_array_elements(p_frases) fr
                    where not exists (select 1 from jsonb_array_elements_text(fr) pa where strpos(b.texto, pa) = 0))
      order by b.data_ref, b.valor_total desc nulls last limit p_limite) s on s.id = p.id
    order by s.data_ref, s.valor_total desc nulls last;
  else
    return query select p.* from public.prospeccao_itens p
      where p.tipo = p_tipo and p.data_ref >= p_de and (p_ate is null or p.data_ref <= p_ate) and (p_ufs is null or p.uf = any (p_ufs))
        and exists (select 1 from jsonb_array_elements(p_frases) fr
                    where not exists (select 1 from jsonb_array_elements_text(fr) pa where strpos(p.busca, pa) = 0))
      order by p.data_ref, p.valor_total desc nulls last limit p_limite;
  end if;
end;
$$;
revoke all on function public.diagnostico_prospeccao(text, text[], date, date, jsonb, integer) from public, anon;
grant execute on function public.diagnostico_prospeccao(text, text[], date, date, jsonb, integer) to authenticated;
