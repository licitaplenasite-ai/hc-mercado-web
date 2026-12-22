-- Índice da limpeza da prospecção (22/12/2026). Robô vermelho em toda rodada desde 27/11.
-- limpar() em scripts/coletar_prospeccao.js pergunta "ids do tipo X na UF Y com coletado_em < corte, até 200".
-- Sem índice que tenha as três colunas, o banco anda por todas as linhas do tipo/UF (centenas de milhares no SP) ou
-- por todo o coletado_em_idx filtrando tipo/uf; como quase nada é velho (o banco renova a marca a cada 7 dias), ele
-- lê a faixa inteira para devolver 0 linhas e estoura o statement timeout (57014) em ~8 s. Com este índice é uma
-- faixa curta: (tipo, uf) igual + coletado_em < corte.
--
-- COMO RODAR no SQL editor do Supabase: UM comando por vez (selecione só a linha e clique em Run).
-- "concurrently" não roda dentro de transação e não trava a gravação dos robôs. Idempotente: se já existe, não faz nada.
-- Rode fora da janela dos robôs (evite 03:00-15:00 UTC). Leva alguns minutos; acompanhe com:
--   select phase, blocks_done, blocks_total from pg_stat_progress_create_index;
-- Se der timeout ou erro no meio, o índice fica inválido: apague e rode de novo:
--   drop index concurrently if exists public.prospeccao_itens_tipo_uf_coletado_idx;

create index concurrently if not exists prospeccao_itens_tipo_uf_coletado_idx on public.prospeccao_itens (tipo, uf, coletado_em);

-- Conferir (deve aparecer "Index Only Scan using prospeccao_itens_tipo_uf_coletado_idx" e levar milissegundos):
-- explain analyze select id from public.prospeccao_itens
--  where tipo = 'contrato' and uf = 'SP' and coletado_em < now() - interval '7 days' limit 200;
