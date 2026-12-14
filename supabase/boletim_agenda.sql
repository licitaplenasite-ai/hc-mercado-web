-- Agenda do boletim pelo pg_cron do Supabase (14/12/2026). Idempotente: pode rodar de novo no SQL Editor.
-- Por quê: o cron do GitHub atrasou 13-17 h em 11-12/12 (rodadas de sexta caíram no sábado, segunda ficou sem boletim
-- até a tarde). O pg_cron é pontual; ele só dispara o workflow boletim-editais.yml com origem=agenda, e o robô
-- (scripts/boletim_editais.py, motivo_para_pular) ainda pula fim de semana, feriado e rodada repetida.
-- Usa o mesmo token do vigia do chat (Vault, nome 'github_dispatch_token'; ver chat_vigia_auto_20261203.sql).
-- Sem pg_cron, pg_net ou o segredo: nada é agendado/disparado e o cron do GitHub segue como reserva.
begin;

create or replace function public.boletim_disparo()
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
  v_pedido bigint;
begin
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then return 'sem pg_net ou sem Vault'; end if;
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = 'github_dispatch_token' limit 1;
  if coalesce(v_token, '') = '' then return 'sem o segredo github_dispatch_token no Vault'; end if;
  select net.http_post(
    url := 'https://api.github.com/repos/licitaplenasite-ai/hc-mercado-web/actions/workflows/boletim-editais.yml/dispatches',
    body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('origem', 'agenda')),
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_token, 'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28', 'User-Agent', 'licitaplena-boletim', 'Content-Type', 'application/json')
  ) into v_pedido;
  insert into public.dados_robo(chave, dado) values ('boletim_disparo', jsonb_build_object('em', now(), 'pedido_id', v_pedido))
    on conflict (chave) do update set dado = excluded.dado, atualizado_em = now();
  return 'boletim disparado';
end $$;
-- Só o pg_cron (dono do banco) chama: o token nunca fica ao alcance do site.
revoke all on function public.boletim_disparo() from public, anon, authenticated;

-- 06:20, 12:20 e 17:20 de Brasília (UTC-3, sem horário de verão), segunda a sexta. cron.schedule com o mesmo nome
-- substitui a agenda anterior.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('boletim-06h', '20 9 * * 1-5', 'select public.boletim_disparo()');
    perform cron.schedule('boletim-12h', '20 15 * * 1-5', 'select public.boletim_disparo()');
    perform cron.schedule('boletim-17h', '20 20 * * 1-5', 'select public.boletim_disparo()');
  else
    raise notice 'pg_cron desligado: a agenda do boletim não foi criada';
  end if;
end $$;

commit;
