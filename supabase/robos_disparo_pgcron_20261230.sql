-- Agenda reserva dos robôs pelo banco, 2ª leva (30/12/2026). Idempotente: pode rodar de novo no SQL Editor.
-- Rode DEPOIS de robos_disparo_pgcron_20261227.sql (ou sozinho: este arquivo recria a função com a lista inteira).
--
-- Por quê: em 29/12 o cron do GitHub atrasou os robôs diários em ~8 h, a recuperação por UF (a cada 3 h) ficou 7-8 h
-- sem rodar e a auditoria (:07/:37) rodou só 4 vezes no dia. O pg_cron é pontual; aqui ele chama o workflow_dispatch
-- dos robôs abaixo com o mesmo segredo do Vault ('github_dispatch_token'; ver chat_vigia_auto_20261203.sql).
-- O cron do GitHub continua nos workflows como reserva.
--
-- Rodada dupla (pg_cron + GitHub atrasado) é segura em todos os robôs desta lista:
--   - todo workflow listado tem concurrency com cancel-in-progress: false (convênios, Sistema S e cClassTrib
--     ganharam o seu em 30/12), então a segunda rodada espera a primeira, nunca roda junto;
--   - todos são coletas incrementais/upsert (retomam de onde pararam ou regravam o mesmo blob em dados_robo);
--   - nenhum manda e-mail ou mensagem a cliente. A auditoria só manda e-mail ao dono, no máximo 1 a cada 6 h (estado
--     em dados_robo), e só redispara um robô 1 vez a cada 6 h.
-- Ficam de fora:
--   - cobranca-diaria.yml: manda lembrete de vencimento por e-mail ao cliente e não reserva o envio antes de mandar;
--   - boletim-editais.yml: já tem agenda própria no banco (boletim_agenda.sql, 07h/13h/18h) e manda e-mail a cliente.
--
-- Horários em UTC (Brasília = UTC-3), iguais ao cron de cada workflow, exceto a recuperação por UF (ver abaixo).
--
-- Conferir depois de rodar:
--   select jobname, schedule, active from cron.job where jobname like 'robo-%' order by jobname;
--   select j.jobname, d.status, d.return_message, d.start_time from cron.job_run_details d
--     join cron.job j using (jobid) where j.jobname like 'robo-%' order by d.start_time desc limit 30;

create or replace function public.robo_disparar(p_arquivo text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
begin
  -- Lista fechada: a função nunca dispara workflow que não esteja aqui. Os 5 primeiros são da leva de 27/12.
  if p_arquivo not in (
    'lembretes-licitacoes.yml', 'vigia-chat-alarme.yml', 'monitor-processos.yml', 'orgaos-local.yml', 'gerar-dossies.yml',
    'recuperar-oportunidades-pncp.yml', 'atualizar-dados.yml', 'auditoria-robos.yml',
    'coletar-diarios-am.yml', 'coletar-fontes-extras.yml', 'coletar-diarios-municipais.yml',
    'coletar-diarios-oficiais.yml', 'coletar-convenios.yml', 'coletar-sistema-s-am.yml',
    'coletar-resultados-comprasgov.yml', 'coletar-comprasnet-legado.yml', 'sancoes-cgu.yml',
    'coletar-pecas-juridicas.yml', 'tabelas-rtc.yml', 'pre-consultar-precos.yml', 'prospeccao.yml',
    'pagometro-prazos.yml', 'carga-retroativa-contratos.yml'
  ) then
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

do $$
declare
  v record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron desligado: ligue em Database > Extensions e rode este arquivo de novo';
    return;
  end if;
  for v in select * from (values
    -- Recuperação por UF: de hora em hora (rodada de ~29 min, LIMITE_MINUTOS_OPORTUNIDADES 28, timeout 35), no minuto 47
    -- para não somar com o "17" do GitHub. Divide a fila "atualizar-dados-pncp" com o robô principal; o GitHub guarda
    -- só UMA rodada pendente por fila e cancela a anterior. Por isso fica fora das 08h-10h (o principal começa às 09:00
    -- e roda ~2 h: uma recuperação chegando com ele pendente o cancelaria) e das horas do boletim (01h, 10h, 15h-16h,
    -- 20h-21h UTC), que consulta o mesmo /contratacoes/proposta do PNCP.
    ('robo-recuperar-ufs',              '47 0,2-7,11-14,17-19,22,23 * * *', 'recuperar-oportunidades-pncp.yml'),
    ('robo-atualizar-dados',            '0 9 * * *',               'atualizar-dados.yml'),
    ('robo-auditoria',                  '7,37 * * * *',            'auditoria-robos.yml'),
    ('robo-diarios-am',                 '23 9,14 * * *',           'coletar-diarios-am.yml'),
    ('robo-fontes-extras',              '17 3,9,15,20 * * *',      'coletar-fontes-extras.yml'),
    ('robo-diarios-municipais-manha',   '11 8 * * *',              'coletar-diarios-municipais.yml'),
    ('robo-diarios-municipais-tarde',   '51 14 * * *',             'coletar-diarios-municipais.yml'),
    ('robo-diarios-oficiais',           '41 9 * * *',              'coletar-diarios-oficiais.yml'),
    ('robo-convenios',                  '45 9 * * *',              'coletar-convenios.yml'),
    ('robo-sistema-s',                  '0 10 * * *',              'coletar-sistema-s-am.yml'),
    ('robo-resultados-comprasgov',      '30 10 * * *',             'coletar-resultados-comprasgov.yml'),
    ('robo-comprasnet-legado',          '0 12 * * *',              'coletar-comprasnet-legado.yml'),
    ('robo-sancoes',                    '0 10,15 * * *',           'sancoes-cgu.yml'),
    ('robo-pecas-juridicas',            '30 7 * * *',              'coletar-pecas-juridicas.yml'),
    ('robo-cclasstrib',                 '20 8 * * *',              'tabelas-rtc.yml'),
    ('robo-pre-consultar-precos',       '41 5 * * *',              'pre-consultar-precos.yml'),
    ('robo-prospeccao',                 '20 3 * * *',              'prospeccao.yml'),
    ('robo-pagometro',                  '15 1,10,13,16,19,22 * * *', 'pagometro-prazos.yml'),
    ('robo-carga-retroativa-noite',     '50 0,18 * * *',           'carga-retroativa-contratos.yml'),
    ('robo-carga-retroativa-tarde',     '10 13 * * *',             'carga-retroativa-contratos.yml')
  ) as t(nome, agenda, arquivo) loop
    -- cron.schedule com o mesmo nome já substitui; o unschedule antes deixa explícito e limpa agenda antiga.
    perform cron.unschedule(j.jobname) from cron.job j where j.jobname = v.nome;
    perform cron.schedule(v.nome, v.agenda, format('select public.robo_disparar(%L)', v.arquivo));
  end loop;
end $$;
