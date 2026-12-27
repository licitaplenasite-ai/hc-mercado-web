-- Agenda de reserva dos robôs pelo próprio banco (27/12/2026). Idempotente: pode rodar de novo no SQL Editor.
--
-- Por quê: o cron do GitHub atrasa e descarta horários. Em dez/2026 o "Lembretes de licitação" (de hora em hora) rodava
-- a cada 4-7 h, o "Alarme do vigia do chat" (*/15) umas 3 vezes por dia, e monitor-processos, orgaos-local e
-- gerar-dossies também atrasavam. O pg_cron do Supabase é pontual; aqui ele chama o workflow_dispatch desses robôs
-- pela API do GitHub, com o MESMO segredo que o vigia do chat já usa (Vault, nome 'github_dispatch_token';
-- ver chat_vigia_auto_20261203.sql). Nenhum segredo novo.
-- O cron do GitHub continua nos workflows como reserva. Rodada a mais é segura: cada workflow tem concurrency (uma
-- por vez) e os envios a cliente são reservados no banco antes de sair (scripts/auditar_robos.js, REDISPARO_SEGURO).
-- Minutos deslocados dos horários do GitHub para não empilhar as duas agendas no mesmo instante.
-- Sem pg_cron, pg_net ou o segredo no Vault: nada é agendado/disparado (a função devolve o motivo e sai).
--
-- Conferir depois de rodar:
--   select jobname, schedule, active from cron.job where jobname like 'robo-%';
--   select j.jobname, d.status, d.return_message, d.start_time from cron.job_run_details d
--     join cron.job j using (jobid) where j.jobname like 'robo-%' order by d.start_time desc limit 20;

create or replace function public.robo_disparar(p_arquivo text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
begin
  -- Lista fechada: a função nunca dispara workflow que não esteja aqui.
  if p_arquivo not in ('lembretes-licitacoes.yml', 'vigia-chat-alarme.yml', 'monitor-processos.yml', 'orgaos-local.yml', 'gerar-dossies.yml') then
    return 'workflow fora da lista';
  end if;
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then return 'sem pg_net ou sem Vault'; end if;
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = 'github_dispatch_token' limit 1;
  if coalesce(v_token, '') = '' then return 'sem o segredo github_dispatch_token no Vault'; end if;
  perform net.http_post(
    url := 'https://api.github.com/repos/licitaplenasite-ai/hc-mercado-web/actions/workflows/' || p_arquivo || '/dispatches',
    body := jsonb_build_object('ref', 'main'),
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_token, 'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28', 'User-Agent', 'licitaplena-agenda', 'Content-Type', 'application/json'));
  return 'disparado ' || p_arquivo;
end $$;
-- Só o pg_cron (dono do banco) chama: o token nunca fica ao alcance do site.
revoke all on function public.robo_disparar(text) from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- Horários em UTC (Brasília = UTC-3), espelhando o cron de cada workflow.
    perform cron.schedule('robo-lembretes', '5 * * * *', $c$select public.robo_disparar('lembretes-licitacoes.yml')$c$);
    perform cron.schedule('robo-vigia-chat-alarme', '7,22,37,52 10-22 * * 1-5', $c$select public.robo_disparar('vigia-chat-alarme.yml')$c$);
    perform cron.schedule('robo-monitor-processos', '28 * * * *', $c$select public.robo_disparar('monitor-processos.yml')$c$);
    perform cron.schedule('robo-orgaos-local', '15 * * * *', $c$select public.robo_disparar('orgaos-local.yml')$c$);
    perform cron.schedule('robo-gerar-dossies', '14 0,10-23 * * *', $c$select public.robo_disparar('gerar-dossies.yml')$c$);
  else
    raise notice 'pg_cron desligado: ligue em Database > Extensions e rode este arquivo de novo';
  end if;
end $$;
