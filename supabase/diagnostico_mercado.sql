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
-- (admin_planos_autorizado, com 2 fatores), sem os três níveis. Frase = todas as palavras dela no texto; frases somam (or).
-- Medido em produção (01/12): com uf = any(array) o planejador ia pelo tipo_data_idx e filtrava 1,39 M linhas (86 s).
-- Por isso: (1) uma consulta por UF (uf = literal, usa tipo_uf_data_idx), juntando até p_limite; p_ufs nulo = Brasil
-- numa consulta só; (2) LIKE '%palavra%' montado como texto (palavras validadas [a-z0-9], quote_literal), para o
-- trigram parcial (prospeccao_busca_ata_texto_trgm_idx; pca/contrato em diagnostico_mercado_indices.sql) poder entrar;
-- (3) janela fechada: p_ate nulo vira p_de + 365 dias; no máximo 400 (o PCA pede hoje + 400, _diagnostico_mercado.js).
-- (4) ordem: PCA pelo maior valor dentro da janela (com data_ref primeiro e limite, só vinham itens de dezembro, 01/12);
--     ata e contrato seguem pela data (o que vence primeiro). Lê de prospeccao_itens só as linhas devolvidas, pelo id.
-- Enquanto a carga da cópia não terminou (sem prospeccao_busca_pronta), filtra em prospeccao_itens.busca.
create or replace function public.diagnostico_prospeccao(p_tipo text, p_ufs text[], p_de date, p_ate date, p_frases jsonb, p_limite integer default 600)
returns setof public.prospeccao_itens
language plpgsql stable security definer set search_path = '' as $$
declare
  f jsonb; w text; b text; cond text := ''; v_uf text; n bigint; v_restante integer := p_limite;
  pronta boolean := exists (select 1 from public.dados_robo where chave = 'prospeccao_busca_pronta');
  col text := case when pronta then 'b.texto' else 'b.busca' end;
  tabela text := case when pronta then 'public.prospeccao_busca' else 'public.prospeccao_itens' end;
  v_ate date := coalesce(p_ate, p_de + 365);
  sql_base text;
  ordem_b text := case when p_tipo = 'pca' then 'b.valor_total desc nulls last, b.data_ref' else 'b.data_ref, b.valor_total desc nulls last' end;
  ordem_s text := case when p_tipo = 'pca' then 's.valor_total desc nulls last, s.data_ref' else 's.data_ref, s.valor_total desc nulls last' end;
begin
  if not public.admin_planos_autorizado() then raise exception 'Acesso não autorizado' using errcode = '42501'; end if;
  if p_tipo is null or p_tipo not in ('pca', 'ata', 'contrato') or p_de is null or p_limite is null or p_limite not between 1 and 1000
     or v_ate < p_de or v_ate > p_de + 400
     or (p_ufs is not null and (cardinality(p_ufs) not between 1 and 27 or exists (select 1 from unnest(p_ufs) u where u is null or u !~ '^[A-Z]{2}$')))
     or jsonb_typeof(p_frases) is distinct from 'array' or jsonb_array_length(p_frases) not between 1 and 8 then
    raise exception 'diagnostico_prospeccao: parâmetros inválidos' using errcode = '22023';
  end if;
  for f in select value from jsonb_array_elements(p_frases) loop
    if jsonb_typeof(f) <> 'array' or jsonb_array_length(f) not between 1 and 5 then raise exception 'diagnostico_prospeccao: frase inválida' using errcode = '22023'; end if;
    b := '';
    for w in select value from jsonb_array_elements_text(f) loop
      -- Só [a-z0-9]: sem curinga do LIKE (% e _) nem aspas; o texto da cópia também é só [a-z0-9] e espaço.
      if w !~ '^[a-z0-9]+$' or length(w) not between 2 and 300 then raise exception 'diagnostico_prospeccao: palavra inválida' using errcode = '22023'; end if;
      b := b || ' and ' || col || ' like ' || quote_literal('%' || w || '%');
    end loop;
    cond := cond || ' or (' || substr(b, 6) || ')';
  end loop;
  cond := '(' || substr(cond, 5) || ')';
  -- tipo, datas e UF entram como literal (já validados): o planejador vê constantes e casa o índice parcial (tipo = 'ata').
  sql_base := 'select p.* from public.prospeccao_itens p join (select b.id, b.data_ref, b.valor_total from ' || tabela || ' b'
    || ' where b.tipo = ' || quote_literal(p_tipo) || ' and b.data_ref between ' || quote_literal(p_de) || '::date and ' || quote_literal(v_ate) || '::date'
    || ' {UF} and ' || cond || ' order by ' || ordem_b || ' limit {LIMITE}) s on s.id = p.id order by ' || ordem_s;
  if p_ufs is null then
    -- replace e não format(): os padrões do LIKE têm % e quebrariam o format.
    return query execute replace(replace(sql_base, '{UF}', ''), '{LIMITE}', v_restante::text);
    return;
  end if;
  foreach v_uf in array p_ufs loop
    return query execute replace(replace(sql_base, '{UF}', 'and b.uf = ' || quote_literal(v_uf)), '{LIMITE}', v_restante::text);
    get diagnostics n = row_count;
    v_restante := v_restante - n::integer;
    exit when v_restante <= 0;
  end loop;
end;
$$;
revoke all on function public.diagnostico_prospeccao(text, text[], date, date, jsonb, integer) from public, anon;
grant execute on function public.diagnostico_prospeccao(text, text[], date, date, jsonb, integer) to authenticated;
