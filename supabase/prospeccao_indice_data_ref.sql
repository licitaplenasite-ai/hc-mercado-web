-- Índices da prospecção em produção, sem travar a gravação do robô (23/11/2026).
-- A limpeza dos vencidos (DELETE data_ref < hoje) estourava o statement timeout (57014) sem índice em data_ref.
--
-- COMO RODAR no SQL editor do Supabase: UM comando por vez (selecione só a linha e clique em Run).
-- "concurrently" não roda dentro de transação, e o editor junta vários comandos numa transação só.
-- Idempotente: se o índice já existe, o comando não faz nada.
-- Se der timeout ou erro no meio, apague o índice inválido e rode de novo:
--   drop index concurrently if exists public.prospeccao_itens_data_ref_idx;

create index concurrently if not exists prospeccao_itens_data_ref_idx on public.prospeccao_itens (data_ref);

-- Os dois de 23/11 (v4 de prospeccao.sql). Se já rodou, não faz nada:
create index concurrently if not exists prospeccao_itens_tipo_data_valor_idx on public.prospeccao_itens (tipo, data_ref, valor_total desc nulls last);
create index concurrently if not exists prospeccao_itens_coletado_em_idx on public.prospeccao_itens (coletado_em desc);

-- 14/12: fila de adesões (etapaAdesoes em scripts/coletar_prospeccao.js) estourava o timeout (57014) em todas as UFs
-- desde 10/12: filtra tipo/uf/fonte/maximo_adesao e ordena por adesoes_em nulls first, id — sem índice nessa ordem o
-- banco lia e ordenava todas as atas vigentes da UF para devolver 50. Parcial: só as linhas que entram na fila.
create index concurrently if not exists prospeccao_itens_fila_adesoes_idx on public.prospeccao_itens (uf, adesoes_em asc nulls first, id)
  where tipo = 'ata' and fonte = 'comprasgov_arp' and maximo_adesao > 0 and ata_numero is not null;

-- 14/12: com o banco sob carga, upserts pequenos em contratos/oportunidades_abertas/prospeccao_itens estouravam o
-- timeout. Esvazia a lista pendente dos GIN trigram (cada inserção que a encontra cheia paga a limpeza inteira) e
-- atualiza as estatísticas. Pode rodar junto (não usa concurrently); repetir é seguro.
select gin_clean_pending_list('public.contratos_objeto_trgm_idx'::regclass);
select gin_clean_pending_list('public.oportunidades_abertas_objeto_trgm_idx'::regclass);
analyze public.contratos;
analyze public.oportunidades_abertas;
analyze public.prospeccao_itens;
