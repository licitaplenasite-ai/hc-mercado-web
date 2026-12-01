-- LicitaPlena — índices do Diagnóstico de Mercado (/api/diagnostico-mercado). Aplicar à mão, DEPOIS de diagnostico_mercado.sql.
-- Produção: SQL Editor, UM comando por vez, fora de transação (create index concurrently não roda dentro de begin/commit
-- nem em lote). Idempotente (if not exists). pg_trgm já existe no schema (schema_dados_mercado.sql, schema_oportunidades.sql,
-- comprasgov_resultados.sql, prospeccao.sql). Se um concurrently falhar no meio, o índice fica "invalid": drop index e repita.
--
-- Leituras da rota (PostgREST, chave de serviço = sem RLS, então o trigram vale) e o índice que serve cada uma:
--  1. contratos?select=…&uf=in.(XX)&data_assinatura=gte.<corte>&or=(objeto.ilike.*t*,…)&order=data_assinatura.desc&limit=1500
--     uma por UF + uma nacional (sem uf, 7 s). Hoje: contratos_uf_idx (uf), contratos_data_assinatura_idx, contratos_objeto_trgm_idx.
--     Novo: contratos_uf_data_idx (uf, data_assinatura desc), que entrega a janela da UF já na ordem do order by.
--  2. oportunidades_abertas?select=…&uf=in.(XX)&encerramento=gte.<hoje>&or=(objeto.ilike…)&order=encerramento.asc&limit=800
--     uma por UF + nacional. Hoje: _uf_idx, _encerramento_idx, _objeto_trgm_idx. Novo: oportunidades_abertas_uf_encerramento_idx.
--  3. comprasgov_resultados?select=…&uf=in.(XX)&data_resultado=gte.<corte>&or=(descricao_item.ilike…)&order=data_resultado.desc&limit=600
--     uma por UF. Hoje: _uf_idx, _data_idx, _descricao_item_trgm_idx. Novo: comprasgov_resultados_uf_data_idx.
--  4. rpc/diagnostico_prospeccao (atas Brasil, atas foco, vigentes, PCA): uma consulta por UF, LIKE nas palavras,
--     janela de 365 dias. Atas: prospeccao_busca_ata_texto_trgm_idx (existe). Pca/contrato: tipo_uf_data_idx hoje e,
--     com OK do dono, o trigram parcial do fim deste arquivo.
--  5. contratos?cnpj_fornecedor=eq.X&order=data_assinatura.desc&limit=200: contratos_cnpj_fornecedor_idx (existe).
--     historico_contratos_fornecedor?fornecedor_ni=eq.X: índice da análise por CNPJ (analise_cnpj_v2.sql).
--     comprasgov_resultados?cnpj_fornecedor=eq.X (count): comprasgov_resultados_fornecedor_idx (existe).
--  6. admins?email=eq.X e empresas_cadastro?cnpj=eq.X: chave primária/única.
-- Não criar trigram novo: os três GIN de objeto/descricao já existem; o que faltava era UF + data juntos.

create index concurrently if not exists contratos_uf_data_idx on public.contratos (uf, data_assinatura desc);
create index concurrently if not exists oportunidades_abertas_uf_encerramento_idx on public.oportunidades_abertas (uf, encerramento);
create index concurrently if not exists comprasgov_resultados_uf_data_idx on public.comprasgov_resultados (uf, data_resultado desc);

-- PRECISA OK DO DONO antes de rodar (prospeccao_busca: pca 1,42 M + contrato 546 mil linhas; leva minutos e ocupa disco).
-- Mesmo padrão do trigram das atas em prospeccao.sql (gin_trgm_ops, parcial por tipo). Serve a RPC diagnostico_prospeccao
-- para pca e contrato (medido 01/12: 14 s numa UF sem ele). Para rodar: tire o "-- " do começo da linha abaixo.
-- Se o pg_trgm estiver em outro esquema (ver prospeccao_atas_rapida.sql, passo 0), troque gin_trgm_ops por <esquema>.gin_trgm_ops.
-- create index concurrently if not exists prospeccao_busca_pca_contrato_texto_trgm_idx on public.prospeccao_busca using gin (texto gin_trgm_ops) where tipo in ('pca', 'contrato');
