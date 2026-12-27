-- Licitação julgada por LOTE (grupo): vários itens disputados juntos, com um preço por lote.
-- O PNCP não informa o lote/grupo do item (a API de itens não tem esse campo; conferido em 27/12/2026),
-- então o cliente agrupa na tela "Em quais itens você vai participar?" (ou aceita a sugestão lida da
-- descrição, quando o órgão escreve "LOTE 01 - ..."). lote = nome do lote ("1", "Lote 2", "Grupo A"); null = item solto.
-- Não toca atualizado_em (o revisaoHash do kit usa atualizado_em) nem o select fixo do kit: a proposta lê o lote
-- pelo _kit_extra.js, como o fabricante. Idempotente, transação única, não apaga dados.
begin;
set local lock_timeout = '5s';
alter table public.operacao_itens_resultado
  add column if not exists lote text
    check (lote is null or (char_length(lote) between 1 and 40 and lote !~ '[[:cntrl:]]'));
commit;
