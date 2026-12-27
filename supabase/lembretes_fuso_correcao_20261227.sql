-- Correção única dos lembretes gravados sem fuso (27/12/2026).
-- Onde rodar: SQL Editor do Supabase. Seguro rodar mais de uma vez: a trava em dados_robo impede somar 3 h de novo.
--
-- O problema: o painel gravava data_final_proposta com o horário do PNCP sem fuso ("2026-12-30T09:00:00").
-- A coluna é timestamptz e o banco leu como UTC, então o prazo ficou 3 h antes (09:00 UTC = 06:00 de Brasília):
-- o e-mail/push mostrava 3 h a menos e prazo entre 00:00 e 02:59 caía no dia anterior.
-- A correção do painel grava com -03:00. As linhas antigas precisam de +3 h.
--
-- ORDEM: rodar ANTES de publicar a correção do painel. A tabela não tem data de criação; depois da publicação
-- as linhas novas já vêm certas e não dá para separá-las das antigas.
-- Só linhas não enviadas: as enviadas não geram mais aviso.

-- 1) Conferência (rodar e olhar antes do passo 2): prazo gravado x prazo corrigido, em Brasília.
select id, numero_controle_pncp, enviado,
       data_final_proposta at time zone 'America/Sao_Paulo' as prazo_hoje_brasilia,
       (data_final_proposta + interval '3 hours') at time zone 'America/Sao_Paulo' as prazo_corrigido_brasilia
from public.lembretes
where enviado = false and data_final_proposta is not null
order by data_final_proposta;

-- 2) Correção, uma vez só.
do $$
begin
  if exists (select 1 from public.dados_robo where chave = 'lembretes_fuso_corrigido_20261227') then
    raise notice 'Correção já aplicada antes; nada feito.';
    return;
  end if;
  update public.lembretes
     set data_final_proposta = data_final_proposta + interval '3 hours'
   where enviado = false and data_final_proposta is not null;
  insert into public.dados_robo (chave, dado) values ('lembretes_fuso_corrigido_20261227', jsonb_build_object('aplicado_em', now()));
end $$;
