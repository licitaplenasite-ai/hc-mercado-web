-- Desempenho da lista de órgãos (07/12/2026). Idempotente (seguro rodar mais de uma vez). Rodar no SQL Editor do Supabase,
-- depois de orgaos_navegacao.sql. Não muda dado, permissão nem RLS: só acrescenta 1 índice e 1 ajuste de planejamento.
-- As mesmas duas coisas estão em orgaos_navegacao.sql: quem rodou aquele arquivo (versão de 07/12 ou depois) não precisa
-- rodar este, e rodar aquele de novo não desfaz este.
-- Teste: scripts/orgaos_navegacao_sql.test.js (roda este arquivo 2 vezes antes dos testes da lista).
--
-- O QUE FOI MEDIDO (produção, EXPLAIN ANALYZE, 07/12)
--   A tela Órgãos chama listar_orgaos 3 vezes ao abrir. As duas com UF levam 0,26 s. A do bloco "No Brasil" (só abertas,
--   sem UF, 6 itens) leva 5 a 7 s. A 1ª versão deste arquivo dizia que a causa era falta de índice: não era. O plano já usa
--   os índices (orgaos_catalogo_abertas_idx para as raízes com aberta, orgaos_catalogo_raiz_idx para os órgãos delas) e o
--   tempo é todo de disco: a etapa das raízes lê 7.163 linhas (1.345 páginas, 4,1 s) e a dos órgãos lê 29.316 linhas (mais
--   ~2.000 páginas, 2,7 s). A tabela tem 71 MB e o banco 224 MB de shared_buffers: as páginas não ficam em memória entre
--   as visitas. Índice não resolve.
--
-- A SOLUÇÃO DE FATO está em orgaos_navegacao.sql: a resposta da consulta sem UF fica guardada (orgaos_lista_guardada) e é
--   renovada no recálculo diário do catálogo (aquecer_lista_orgaos). Este arquivo fica porque o índice e o ajuste já
--   estão em produção e não fazem mal.
--
-- O QUE FAZ
--   1. Índice parcial por raiz do CNPJ (left(cnpj, 8)), só dos órgãos ativos com nome. ~2 MB; criar leva segundos e, nesse
--      tempo, o robô que grava no catálogo espera (lock_timeout de 5 s: se o robô estiver gravando, rode de novo).
--   2. A consulta da lista (listar_orgaos_calcular) planeja cada chamada com os valores dela (plan_cache_mode =
--      force_custom_plan): ela tem vários filtros opcionais ("v_ufs is null or ..."), que só somem do plano quando o
--      valor é conhecido.
--   3. analyze: estatística do índice, para o planejador escolher por ele.
--   Voltar atrás: drop index public.orgaos_catalogo_raiz_idx;
--     alter function public.listar_orgaos_calcular(text, text, text, text, boolean, text, int, int, text, boolean) reset plan_cache_mode;
begin;
set local lock_timeout = '5s';
do $$ begin
  if to_regprocedure('public.listar_orgaos_calcular(text, text, text, text, boolean, text, int, int, text, boolean)') is null then
    raise exception 'Aplique antes supabase/orgaos_navegacao.sql';
  end if;
end $$;
create index if not exists orgaos_catalogo_raiz_idx on public.orgaos_catalogo (left(cnpj, 8)) where ativo and nome is not null;
alter function public.listar_orgaos_calcular(text, text, text, text, boolean, text, int, int, text, boolean) set plan_cache_mode = force_custom_plan;
commit;
analyze public.orgaos_catalogo;
