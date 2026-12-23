-- "🔔 Vigiar chat do pregoeiro" com um clique e o vigia ligando sozinho (plano: _historico/plano-ativar-chat-simples-20261203.md).
-- Idempotente, transação única. Rodar no SQL Editor DEPOIS de operacao_licitacoes.sql, seguranca_operacao.sql,
-- operacao_monitor_edital.sql, chat_portais_esboco.sql e avisos_celular.sql. Passo a passo do dono (token e Vault): _historico/ativar-chat-automatico.md.
--
-- 1) Marca por processo: operacao_processos.chat_vigiar (+ chat_vigiar_desde, carimbado pelo banco). Quem grava é o botão
--    em processos.html. Permissão: a RLS que já existe em operacao_processos (seguranca_operacao.sql) — escrita só por
--    gestor/operador com acesso à empresa do processo; o papel "leitura" e outra organização não conseguem.
-- 2) Agenda: a cada 5 min o pg_cron chama public.chat_vigia_tick(). Se algum processo marcado tem sessão começando nos
--    próximos 15 min (ou começou há menos de 6 h) e nenhum vigia foi disparado nas últimas 5h50, dispara o workflow
--    chat-portais.yml pela API do GitHub (pg_net). O disparo fica gravado em dados_robo ('chat_vigia_disparo').
--    Sessão = a data mais tarde entre o PNCP (encerramento_propostas) e o CRM (data_sessao), igual aos robôs.
--    ATENÇÃO: chat_vigia_encerrados_20261223.sql redefine chat_vigia_precisa (ignora pregão
--    encerrado). Rodar este arquivo de novo volta a regra antiga: rode chat_vigia_encerrados_20261223.sql logo depois.
--    Um vigia (5h50) lê TODOS os processos na janela, marcados ou não: a marca decide só QUANDO ligar.
-- 3) Token do GitHub: só no Vault (vault.decrypted_secrets, nome 'github_dispatch_token'). Sem o segredo, sem pg_net
--    ou sem pg_cron, nada é disparado nem agendado (a função devolve o motivo e sai).
begin;
do $$ begin
  if to_regclass('public.operacao_processos') is null or to_regclass('public.operacao_monitor_processos') is null
    or to_regclass('public.dados_robo') is null then
    raise exception 'Aplique antes operacao_licitacoes.sql, operacao_monitor_edital.sql e painel_objetos_sem_sql.sql (dados_robo)';
  end if;
end $$;

-- 1) Marca por processo.
alter table public.operacao_processos add column if not exists chat_vigiar boolean not null default false;
alter table public.operacao_processos add column if not exists chat_vigiar_desde timestamptz;

-- "Desde" é do banco: liga = agora (se já estava ligado, mantém); desliga = nulo. O cliente não escolhe a data.
create or replace function public.chat_vigiar_carimbar()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.chat_vigiar_desde := case when not new.chat_vigiar then null
    when tg_op = 'UPDATE' and old.chat_vigiar then old.chat_vigiar_desde else now() end;
  return new;
end $$;
revoke all on function public.chat_vigiar_carimbar() from public, anon, authenticated;
drop trigger if exists chat_vigiar_carimbar on public.operacao_processos;
create trigger chat_vigiar_carimbar before insert or update of chat_vigiar, chat_vigiar_desde on public.operacao_processos
  for each row execute function public.chat_vigiar_carimbar();

create index if not exists operacao_processos_chat_vigiar_idx on public.operacao_processos (data_sessao) where chat_vigiar;

-- 2) Precisa ligar o vigia agora? (pura: testável sem pg_net). Processo marcado, ativo, com sessão em [agora - 6 h, agora + 15 min].
create or replace function public.chat_vigia_precisa(p_agora timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.operacao_processos p
    left join public.operacao_monitor_processos m on m.processo_id = p.id
    where p.chat_vigiar and p.status not in ('perdido', 'arquivado', 'contratado')
      and greatest(p.data_sessao, m.encerramento_propostas) between p_agora - interval '6 hours' and p_agora + interval '15 minutes');
$$;
revoke all on function public.chat_vigia_precisa(timestamptz) from public, anon, authenticated;

-- O tick: confere a resposta do disparo anterior, decide e dispara. Devolve o que fez (vai para cron.job_run_details).
-- Resposta do GitHub diferente de 204: grava o erro e libera nova tentativa; depois de 3 falhas seguidas, só 1 por hora.
create or replace function public.chat_vigia_tick(p_agora timestamptz default now())
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
  v_estado jsonb;
  v_ultimo timestamptz;
  v_falhas int;
  v_status int;
  v_pedido bigint;
begin
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then return 'sem pg_net ou sem Vault'; end if;
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = 'github_dispatch_token' limit 1;
  if coalesce(v_token, '') = '' then return 'sem o segredo github_dispatch_token no Vault'; end if;

  select d.dado into v_estado from public.dados_robo d where d.chave = 'chat_vigia_disparo' for update;
  v_estado := coalesce(v_estado, '{}'::jsonb);
  v_ultimo := (v_estado ->> 'ultimo_disparo')::timestamptz;
  v_falhas := coalesce((v_estado ->> 'falhas')::int, 0);

  -- Resposta do disparo anterior (o pg_net responde depois, de forma assíncrona).
  if v_estado ? 'pedido_id' then
    select r.status_code into v_status from net._http_response r where r.id = (v_estado ->> 'pedido_id')::bigint;
    if v_status is not null then
      if v_status = 204 then
        v_estado := v_estado - 'pedido_id' - 'ultimo_erro' || jsonb_build_object('falhas', 0);
        v_falhas := 0;
      else
        v_falhas := v_falhas + 1;
        v_estado := v_estado - 'pedido_id' || jsonb_build_object('falhas', v_falhas, 'ultimo_erro', format('GitHub HTTP %s em %s', v_status, p_agora));
        -- Libera nova tentativa: 5 min depois; com 3 falhas seguidas, 1 por hora.
        v_ultimo := case when v_falhas >= 3 then p_agora - interval '290 minutes' else null end;
        v_estado := v_estado || jsonb_build_object('ultimo_disparo', v_ultimo);
      end if;
    end if;
  end if;

  if not public.chat_vigia_precisa(p_agora) then
    insert into public.dados_robo(chave, dado) values ('chat_vigia_disparo', v_estado)
      on conflict (chave) do update set dado = excluded.dado, atualizado_em = now();
    return 'nenhuma sessão marcada agora';
  end if;
  if v_ultimo is not null and v_ultimo > p_agora - interval '350 minutes' then
    insert into public.dados_robo(chave, dado) values ('chat_vigia_disparo', v_estado)
      on conflict (chave) do update set dado = excluded.dado, atualizado_em = now();
    return 'vigia já ligado';
  end if;

  select net.http_post(
    url := 'https://api.github.com/repos/licitaplenasite-ai/hc-mercado-web/actions/workflows/chat-portais.yml/dispatches',
    body := jsonb_build_object('ref', 'main', 'inputs', jsonb_build_object('minutos', '350')),
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_token, 'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28', 'User-Agent', 'licitaplena-vigia', 'Content-Type', 'application/json')
  ) into v_pedido;
  v_estado := v_estado || jsonb_build_object('ultimo_disparo', p_agora, 'pedido_id', v_pedido);
  insert into public.dados_robo(chave, dado) values ('chat_vigia_disparo', v_estado)
    on conflict (chave) do update set dado = excluded.dado, atualizado_em = now();
  return 'vigia disparado';
end $$;
-- Só o pg_cron (dono do banco) chama: o token nunca fica ao alcance do site.
revoke all on function public.chat_vigia_tick(timestamptz) from public, anon, authenticated;

-- 3) Agenda (a cada 5 min). Sem pg_cron ligado: só avisa; ligar no painel do Supabase e rodar este arquivo de novo.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('chat-vigia', '*/5 * * * *', 'select public.chat_vigia_tick()');
  else
    raise notice 'pg_cron desligado: a agenda do vigia não foi criada (veja _historico/ativar-chat-automatico.md)';
  end if;
end $$;

-- 4) Chat do pregão ao vivo na tela do processo (monitor-processo-ui.js montarChat): Realtime de INSERT em
--    operacao_monitor_mudancas. O Realtime respeita a RLS de leitura que já existe (pode_acessar_empresa_operacao):
--    cada cliente só recebe as linhas das empresas que já pode ver. Sem a publicação, a tela relê a cada 30 s.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and to_regclass('public.operacao_monitor_mudancas') is not null
    and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'operacao_monitor_mudancas') then
    execute 'alter publication supabase_realtime add table public.operacao_monitor_mudancas';
  end if;
end $$;
--    A mesma publicação serve o aviso do chat em qualquer tela aberta (aviso-chat.js, 07/12); o índice da releitura de
--    reserva dele fica junto da tabela, em operacao_monitor_edital.sql (operacao_monitor_mudancas_chat_idx).

-- 5) E-mail do aviso do chat (decisão do dono, 03/12: e-mail é o canal principal; WhatsApp parado). Fica na linha de
--    preferências do aviso no celular (avisos_celular.sql), que o próprio usuário já lê (select só da própria linha).
--    Grava só por esta função: valida o endereço e só toca a linha de quem chamou. Nulo = usa o e-mail da conta.
--    Quem envia: scripts/lembretes_licitacoes.py (parte do chat e o aviso "parei de vigiar").
do $$ begin
  if to_regclass('public.avisos_celular_preferencias') is null then
    raise exception 'Aplique antes avisos_celular.sql (preferências do aviso)';
  end if;
end $$;
alter table public.avisos_celular_preferencias add column if not exists email_aviso_chat text;
alter table public.avisos_celular_preferencias drop constraint if exists avisos_celular_preferencias_email_chat_chk;
alter table public.avisos_celular_preferencias add constraint avisos_celular_preferencias_email_chat_chk
  check (email_aviso_chat is null or (length(email_aviso_chat) <= 254 and email_aviso_chat ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'));

create or replace function public.definir_email_aviso_chat(p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
begin
  if auth.uid() is null then raise exception 'Entre na sua conta de novo.'; end if;
  if v_email is not null and (length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'E-mail inválido.';
  end if;
  insert into public.avisos_celular_preferencias (usuario_id, email_aviso_chat) values (auth.uid(), v_email)
    on conflict (usuario_id) do update set email_aviso_chat = excluded.email_aviso_chat, atualizado_em = now();
  return v_email;
end $$;
revoke all on function public.definir_email_aviso_chat(text) from public, anon;
grant execute on function public.definir_email_aviso_chat(text) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Conferência depois de aplicar:
-- select jobname, schedule, command from cron.job where jobname = 'chat-vigia';
-- select public.chat_vigia_tick();                       -- deve dizer o motivo (ex.: 'nenhuma sessão marcada agora')
-- select dado from public.dados_robo where chave = 'chat_vigia_disparo';
-- select status, return_message, start_time from cron.job_run_details where command like '%chat_vigia_tick%' order by start_time desc limit 5;
