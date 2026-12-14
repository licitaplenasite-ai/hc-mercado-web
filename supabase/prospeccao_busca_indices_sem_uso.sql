-- ============================================================================
-- LicitaPlena — índices de prospeccao_busca: medir antes de apagar (14/12/2026).
--
-- Rode no Supabase, SQL Editor, UM PASSO POR VEZ (drop index concurrently não roda dentro de begin/commit nem em lote).
-- Não apaga dado: índice apagado se recria com o create do arquivo de origem. Nada aqui roda sozinho.
--
-- Por quê: prospeccao_busca tem ~1 GB de dados e 4,2 GB de índices (14/12). Cada linha nova ou mudada na prospecção
-- escreve em todos eles, e isso pesa no orçamento de Disk IO que vinha acabando a cada 1–2 dias.
--
-- O que o código usa (grep em supabase/*.sql e netlify/functions; nenhum índice é comprovadamente morto só pelo código):
--   prospeccao_busca_pkey                       on conflict (id) do trigger prospeccao_busca_sincronizar: NUNCA apagar.
--   prospeccao_busca_tipo_data_idx              buscar_prospeccao com UF "Todas" (prospeccao.sql v7) e diagnostico_prospeccao
--                                               com p_ufs nulo (Brasil). Traz nome e texto no INCLUDE (index-only).
--   prospeccao_busca_tipo_uf_data_idx           buscar_prospeccao com UF e diagnostico_prospeccao por UF. Também com INCLUDE.
--   prospeccao_busca_ata_texto_trgm_idx         atas, palavra rara (o planejador escolhe; prospeccao_atas_rapida.sql).
--   prospeccao_busca_ata_nome_trgm_idx          idem, nível "inicio"/"nome" das atas.
--   prospeccao_busca_pca_contrato_texto_trgm_idx  opcional (diagnostico_mercado_indices.sql, só com OK do dono): PCA e
--                                               contrato no Diagnóstico de Mercado, que é ferramenta só do dono.
-- O tamanho vem sobretudo de "texto" guardado três vezes (tabela + INCLUDE dos dois índices ordenados) e dos GIN.
-- Como todos têm uso possível, a decisão é pelo contador do próprio banco (idx_scan), não por palpite.

-- PASSO 1 — tamanho e uso de cada índice desde o último reset de estatística (stats_reset diz desde quando conta).
select s.indexrelname as indice,
       pg_size_pretty(pg_relation_size(s.indexrelid)) as tamanho,
       s.idx_scan as leituras,
       x.indisunique as unico,
       x.indisvalid as valido,
       (select stats_reset from pg_stat_database where datname = current_database()) as contando_desde
  from pg_stat_user_indexes s join pg_index x on x.indexrelid = s.indexrelid
 where s.relname = 'prospeccao_busca'
 order by pg_relation_size(s.indexrelid) desc;

-- PASSO 2 — gera o comando de apagar SÓ para índice com 0 leituras, que não é único/PK, está válido e não é um dos dois
-- ordenados da tela (ver o fim do arquivo).
-- Só confie se "contando_desde" (passo 1) tiver pelo menos ~2 semanas de uso normal da tela Prospecção e do Diagnóstico.
-- Copie cada linha devolvida e rode sozinha (uma por vez). Linha nenhuma = nada a apagar.
select format('drop index concurrently if exists public.%I;', s.indexrelname) as comando
  from pg_stat_user_indexes s join pg_index x on x.indexrelid = s.indexrelid
 where s.relname = 'prospeccao_busca' and s.idx_scan = 0 and not x.indisunique and not x.indisprimary and x.indisvalid
   and s.indexrelname not in ('prospeccao_busca_tipo_data_idx', 'prospeccao_busca_tipo_uf_data_idx');

-- PASSO 3 — índice inválido (sobra de um create concurrently que caiu no meio) ocupa disco e recebe escrita sem
-- servir leitura nenhuma: esse pode ir sempre. Mesma regra: copie e rode cada linha sozinha.
select format('drop index concurrently if exists public.%I;', c.relname) as comando
  from pg_index x join pg_class c on c.oid = x.indexrelid
 where x.indrelid = 'public.prospeccao_busca'::regclass and not x.indisvalid;

-- Candidatos e como voltar (se o passo 2 devolver algum deles):
--   drop index concurrently if exists public.prospeccao_busca_pca_contrato_texto_trgm_idx;
--     volta: último comando de supabase/diagnostico_mercado_indices.sql (o Diagnóstico de PCA/contrato fica ~14 s por UF sem ele).
--   drop index concurrently if exists public.prospeccao_busca_ata_nome_trgm_idx;
--   drop index concurrently if exists public.prospeccao_busca_ata_texto_trgm_idx;
--     volta: supabase/prospeccao_atas_rapida.sql (atas com palavra rara voltam a 2,7–4 s).
-- NÃO apagar os dois ordenados (tipo_data / tipo_uf_data) mesmo com poucas leituras: sem eles a busca da tela cai em
-- varredura e estoura o statement_timeout de 8 s (prospeccao.sql v4/v7).
