-- ============================================================================
-- LicitaPlena — upsert dos robôs não regrava linha igual (14/12/2026).
--
-- Rode no Supabase: SQL Editor -> New query -> Run. Idempotente, transação única; só cria funções e triggers
-- (não altera nem apaga dado). Pode rodar com os robôs ligados: create trigger pega um lock curto em cada tabela.
--
-- Por quê: o orçamento de Disk IO do Supabase acabava a cada 1–2 dias (disco a 6 MB/s, todos os robôs morrendo com
-- 57014). A causa é volume de escrita: o upsert do PostgREST (merge-duplicates) regrava a linha inteira mesmo quando
-- nada mudou. Medido em 14/12 (pg_stat_user_tables): oportunidades_abertas com 4,3 M updates para 130 mil linhas
-- (~33 regravações por linha), prospeccao_itens com 8,2 M updates para 2,7 M linhas, contratos com 523 mil. Cada
-- regravação é uma versão nova da linha (jsonb de ~1–2 KB), uma entrada nova em CADA índice (o GIN trigram de objeto
-- é o mais caro), WAL e depois vacuum.
--
-- Como: trigger BEFORE UPDATE por linha que devolve NULL quando a linha nova é igual à velha (fora as colunas de
-- carimbo de hora). No INSERT ... ON CONFLICT DO UPDATE isso pula a regravação daquela linha: sem versão nova, sem
-- índice, sem linha morta. As linhas que mudaram e as inéditas seguem como sempre. Vale para todos os robôs que
-- gravam nessas tabelas (atualizar_dados, recuperar-oportunidades, fontes extras, diários, carga retroativa,
-- prospecção), sem mudar o código deles.
--
-- Carimbos ignorados na comparação:
--   contratos.atualizado_em, oportunidades_abertas.atualizado_em: o robô manda a hora da coleta; com a linha igual,
--     fica a hora da última mudança real (o "Status das Ferramentas" lê o max, que continua andando com os inéditos).
--   prospeccao_itens.coletado_em: é a marca de "voltou na coleta" que a limpeza do robô usa (apaga o que ficou com
--     coletado_em antigo quando a etapa fecha). Por isso a linha igual só é pulada se o coletado_em gravado tem menos
--     de 7 dias em relação ao novo; com 7 dias ou mais ela é regravada (renova a marca). O robô
--     (scripts/coletar_prospeccao.js, RENOVAR_DIAS) apaga só o que ficou 7 dias além do início da volta, então linha
--     igual pulada nunca é apagada por engano. Os dois 7 têm de andar juntos (o do robô nunca menor que o daqui).
-- ============================================================================
begin;

-- Genérica: TG_ARGV = colunas ignoradas na comparação. to_jsonb compara jsonb por valor (ordem das chaves não conta).
create or replace function public.pular_update_igual() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - tg_argv) = (to_jsonb(old) - tg_argv) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.pular_update_igual() from public, anon, authenticated;

-- Prospecção: igual fora coletado_em E marca ainda recente (ver cabeçalho). O adesões do robô muda adesoes_em, então
-- nunca é pulado.
create or replace function public.prospeccao_itens_pular_igual() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.coletado_em > new.coletado_em - interval '7 days'
     and (to_jsonb(new) - 'coletado_em') = (to_jsonb(old) - 'coletado_em') then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.prospeccao_itens_pular_igual() from public, anon, authenticated;

drop trigger if exists oportunidades_abertas_pular_igual on public.oportunidades_abertas;
create trigger oportunidades_abertas_pular_igual before update on public.oportunidades_abertas
  for each row execute function public.pular_update_igual('atualizado_em');

drop trigger if exists contratos_pular_igual on public.contratos;
create trigger contratos_pular_igual before update on public.contratos
  for each row execute function public.pular_update_igual('atualizado_em');

-- A cópia prospeccao_busca (trigger AFTER UPDATE por comando) só recebe as linhas que de fato mudaram: linha pulada
-- aqui não entra na tabela de transição.
drop trigger if exists prospeccao_itens_pular_igual on public.prospeccao_itens;
create trigger prospeccao_itens_pular_igual before update on public.prospeccao_itens
  for each row execute function public.prospeccao_itens_pular_igual();

commit;

-- Conferir depois de 1–2 dias (n_tup_upd tem de crescer bem mais devagar que antes; n_tup_hot_upd não importa):
--   select relname, n_live_tup, n_dead_tup, n_tup_ins, n_tup_upd, n_tup_del from pg_stat_user_tables
--    where relname in ('oportunidades_abertas', 'contratos', 'prospeccao_itens', 'prospeccao_busca') order by relname;
-- Desfazer (volta ao comportamento antigo):
--   drop trigger if exists oportunidades_abertas_pular_igual on public.oportunidades_abertas;
--   drop trigger if exists contratos_pular_igual on public.contratos;
--   drop trigger if exists prospeccao_itens_pular_igual on public.prospeccao_itens;
