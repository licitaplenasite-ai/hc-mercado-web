-- LicitaPlena — vigia do chat sai sozinho do pregão encerrado (item C4, 23/12/2026).
-- Idempotente, transação única. Rodar no SQL Editor DEPOIS de operacao_monitor_edital.sql e chat_vigia_auto_20261203.sql.
--
-- 1) Carimbo do fim: o robô do monitor (scripts/monitor_processos.js, encerramentoDoVigia) grava quando e por quê a
--    licitação acabou (revogada, anulada, homologada, deserta, fracassada, ou todos os itens com resultado final).
--    Grava 1 vez só. Antes deste SQL o robô segue sem carimbar (não quebra).
-- 2) E-mail-resumo "Paramos de vigiar o chat de: …" (scripts/lembretes_licitacoes.py, rodada de hora em hora):
--    chat_encerrado_avisado_em é a reserva antes de enviar (PATCH condicional, is.null) = nunca repete o aviso.
-- 3) O disparo automático do vigia (chat_vigia_precisa) ignora processo encerrado. Os robôs de leitura (chat_portais.js,
--    chat_comprasgov_serpro.js) já pulam pela mesma regra, lida da situação e dos itens que o monitor guarda.
-- A marca chat_vigiar do cliente não é tocada: o histórico dela fica como está.
begin;
do $$ begin
  if to_regclass('public.operacao_monitor_processos') is null or to_regprocedure('public.chat_vigia_precisa(timestamptz)') is null then
    raise exception 'Aplique antes operacao_monitor_edital.sql e chat_vigia_auto_20261203.sql';
  end if;
end $$;

alter table public.operacao_monitor_processos add column if not exists chat_encerrado_em timestamptz;
alter table public.operacao_monitor_processos add column if not exists chat_encerrado_motivo text;
alter table public.operacao_monitor_processos add column if not exists chat_encerrado_avisado_em timestamptz;
alter table public.operacao_monitor_processos drop constraint if exists operacao_monitor_processos_chat_encerrado_motivo_chk;
alter table public.operacao_monitor_processos add constraint operacao_monitor_processos_chat_encerrado_motivo_chk
  check (chat_encerrado_motivo is null or length(chat_encerrado_motivo) <= 200);

-- Fila do e-mail-resumo: só as linhas carimbadas e ainda não avisadas.
create index if not exists operacao_monitor_processos_encerrado_aviso_idx on public.operacao_monitor_processos (chat_encerrado_em)
  where chat_encerrado_em is not null and chat_encerrado_avisado_em is null;

-- Mesmo corpo de chat_vigia_auto_20261203.sql + "m.chat_encerrado_em is null".
create or replace function public.chat_vigia_precisa(p_agora timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.operacao_processos p
    left join public.operacao_monitor_processos m on m.processo_id = p.id
    where p.chat_vigiar and p.status not in ('perdido', 'arquivado', 'contratado') and m.chat_encerrado_em is null
      and greatest(p.data_sessao, m.encerramento_propostas) between p_agora - interval '6 hours' and p_agora + interval '15 minutes');
$$;
revoke all on function public.chat_vigia_precisa(timestamptz) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;

-- Conferência depois de aplicar:
-- select column_name from information_schema.columns where table_name = 'operacao_monitor_processos' and column_name like 'chat_encerrado%';
-- select processo_id, chat_encerrado_em, chat_encerrado_motivo, chat_encerrado_avisado_em from public.operacao_monitor_processos
--   where chat_encerrado_em is not null order by chat_encerrado_em desc limit 10;
