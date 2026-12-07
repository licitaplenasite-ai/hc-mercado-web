-- Desempenho da lista de órgãos (07/12/2026). Idempotente (seguro rodar mais de uma vez). Rodar no SQL Editor do Supabase,
-- depois de orgaos_navegacao.sql. Não muda dado, permissão nem RLS: só acrescenta 1 índice e 1 ajuste na função listar_orgaos.
-- As mesmas duas coisas estão em orgaos_navegacao.sql, então rodar aquele arquivo de novo não desfaz este.
-- Teste: scripts/orgaos_navegacao_sql.test.js (roda este arquivo 2 vezes antes dos testes da lista).
--
-- POR QUE EXISTE
--   Medido no ar em 07/12: a tela Órgãos chama listar_orgaos 3 vezes ao abrir; duas levam 0,66 s e uma leva 4,9 s. A lenta,
--   pela leitura do código (não deu para medir no banco), é a do bloco "No Brasil" (só abertas, sem UF): a função acha as
--   raízes de CNPJ com licitação aberta (rápido, índice parcial) e depois filtra o catálogo com
--   left(cnpj, 8) = any(raízes). Não havia índice para esse filtro, então o catálogo inteiro (~98 mil órgãos) era lido; e,
--   depois de algumas chamadas na mesma conexão, o Postgres passa a usar um plano genérico, que compara cada órgão com a
--   lista de raízes uma a uma.
--
-- O QUE FAZ
--   1. Índice parcial por raiz do CNPJ (left(cnpj, 8)), só dos órgãos ativos com nome: a função passa a buscar só os órgãos
--      das raízes com aberta (poucos milhares de linhas) em vez de ler o catálogo todo. ~2 MB; criar leva segundos e, nesse
--      tempo, o robô que grava no catálogo espera (lock_timeout de 5 s: se o robô estiver gravando, rode de novo).
--   2. listar_orgaos passa a planejar cada chamada com os valores dela (plan_cache_mode = force_custom_plan): a consulta
--      tem vários filtros opcionais ("v_ufs is null or ..."), que só somem do plano quando o valor é conhecido.
--   3. analyze: estatística do índice novo, para o planejador escolher por ele.
--   Voltar atrás: drop index public.orgaos_catalogo_raiz_idx;
--     alter function public.listar_orgaos(text, text, text, text, boolean, text, int, int, text, boolean) reset plan_cache_mode;
begin;
set local lock_timeout = '5s';
do $$ begin
  if to_regprocedure('public.listar_orgaos(text, text, text, text, boolean, text, int, int, text, boolean)') is null then
    raise exception 'Aplique antes supabase/orgaos_navegacao.sql';
  end if;
end $$;
create index if not exists orgaos_catalogo_raiz_idx on public.orgaos_catalogo (left(cnpj, 8)) where ativo and nome is not null;
alter function public.listar_orgaos(text, text, text, text, boolean, text, int, int, text, boolean) set plan_cache_mode = force_custom_plan;
commit;
analyze public.orgaos_catalogo;
