-- LicitaPlena — busca por palavra da Inteligência de Mercado (contratos, atas e resultados do Compras.gov) sem estourar o tempo.
--
-- Problema (03/12/2026, "caldeira", todos os estados, 12 meses): a tela mostrava "Parte das compras já guardadas não
-- carregou agora". O navegador lia contratos, mercado_atas e comprasgov_resultados direto pelo PostgREST, com
-- objeto/descricao_item ILIKE '%palavra%'. Sob RLS o ILIKE (não leakproof) não entra no índice trigram (o mesmo achado de
-- schema_oportunidades.sql e prospeccao.sql v5): o banco lia a tabela inteira (ou descia o índice de data linha a linha à
-- procura da palavra rara) e passava do statement_timeout de 8 s, ou do prazo da tela (10–15 s).
-- Saída: o mesmo padrão de buscar_prospeccao e ficha_orgao. Uma função security definer (sem RLS por dentro, então o
-- trigram vale) que confere a MESMA regra da RLS dessas tabelas (cliente_com_acesso(), acesso_por_plano_20261202.sql) e
-- devolve só a coluna "dado" que o cliente já lê direto. Nenhum dado novo fica visível.
-- Índices usados (já existem): contratos_objeto_trgm_idx, mercado_atas_objeto_trgm_idx,
-- comprasgov_resultados_descricao_item_trgm_idx (schema_dados_mercado.sql e comprasgov_resultados.sql).
--
-- Aplicar: SQL Editor, uma vez. Idempotente (create or replace), não apaga nem altera dados. Rodar DEPOIS de
-- acesso_por_plano_20261202.sql. A tela (painel.html, mercadoBuscarRapido) usa a função quando ela existe e volta para a
-- consulta direta de antes quando não existe (PGRST202), então a ordem de publicação não quebra nada.
-- Conferir depois: select count(*) from public.mercado_buscar('contratos', array['caldeira'], current_date - 365, null, 1000);
-- (no SQL Editor roda como postgres, sem sessão de cliente: devolve 0 linhas, o que só confirma que a função existe).
begin;

do $$
begin
  if to_regprocedure('public.cliente_com_acesso()') is null then
    raise exception 'Rode antes supabase/acesso_por_plano_20261202.sql (função cliente_com_acesso).';
  end if;
end $$;

-- p_fonte: 'contratos' | 'atas' | 'resultados'. p_termos: 1 a 10 palavras (OU), como a tela já pedia.
-- p_desde: contratos = data_assinatura >= p_desde ou sem data (igual à tela); resultados = data_resultado >= p_desde;
-- atas não filtram data (igual à tela). Ordem e limite iguais aos da consulta direta.
create or replace function public.mercado_buscar(p_fonte text, p_termos text[], p_desde date default null,
  p_uf text default null, p_limite integer default 1000)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  t text;
  coluna text := case p_fonte when 'resultados' then 'descricao_item' else 'objeto' end;
  ou text := '';
  consulta text;
begin
  if not coalesce(public.cliente_com_acesso(), false) then return; end if;
  if p_fonte is null or p_fonte not in ('contratos', 'atas', 'resultados') or (p_uf is not null and p_uf !~ '^[A-Z]{2}$')
     or p_limite is null or p_limite not between 1 and 1000 or coalesce(cardinality(p_termos), 0) not between 1 and 10 then
    raise exception 'mercado_buscar: parâmetros inválidos' using errcode = '22023';
  end if;
  foreach t in array p_termos loop
    t := btrim(coalesce(t, ''));
    if t = '' then continue; end if;
    if length(t) > 100 then raise exception 'mercado_buscar: palavra longa demais' using errcode = '22023'; end if;
    -- % e _ digitados são letras, não curingas (a barra invertida é o escape padrão do ILIKE).
    ou := ou || case when ou = '' then '' else ' or ' end || coluna || ' ilike '
      || quote_literal('%' || replace(replace(replace(t, '\', '\\'), '%', '\%'), '_', '\_') || '%');
  end loop;
  if ou = '' then return; end if;
  -- SQL dinâmico: cada chamada é planejada com a palavra de verdade (palavra rara vai pelo trigram, comum pela data).
  if p_fonte = 'contratos' then
    consulta := 'select dado from public.contratos where (' || ou || ')'
      || case when p_desde is null then '' else ' and (data_assinatura >= ' || quote_literal(p_desde) || '::date or data_assinatura is null)' end
      || case when p_uf is null then '' else ' and uf = ' || quote_literal(p_uf) end
      || ' order by data_assinatura desc nulls last limit ' || p_limite;
  elsif p_fonte = 'resultados' then
    consulta := 'select dado from public.comprasgov_resultados where (' || ou || ')'
      || case when p_desde is null then '' else ' and data_resultado >= ' || quote_literal(p_desde) || '::date' end
      || case when p_uf is null then '' else ' and uf = ' || quote_literal(p_uf) end
      || ' order by data_resultado desc nulls last limit ' || p_limite;
  else
    consulta := 'select dado from public.mercado_atas where (' || ou || ')'
      || case when p_uf is null then '' else ' and uf_orgao = ' || quote_literal(p_uf) end
      || ' limit ' || p_limite;
  end if;
  return query execute consulta;
end $$;

revoke all on function public.mercado_buscar(text, text[], date, text, integer) from public, anon;
grant execute on function public.mercado_buscar(text, text[], date, text, integer) to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
