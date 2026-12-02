-- Robô "chat do pregoeiro na nuvem" (scripts/chat_portais.js, workflow chat-portais.yml em modo vigia).
-- Revisado em 02/12/2026 para o teste de 03/12 (o nome "esboco" ficou só para não quebrar as referências do plano).
-- Estudo: _historico/estudo-monitor-chat-nuvem-20261130.md. Plano: _historico/plano-teste-chat-20261203.md.
-- O robô também cadastra no monitor o processo que só tem o link do PCP (sem PNCP): a linha entra com
-- numero_controle_pncp e id_compra nulos, o que as colunas já aceitam.
--
-- Decisão: NÃO cria tabela nova de mensagens. Cada mensagem do pregoeiro vira uma linha em operacao_monitor_mudancas
-- (tipo 'chat'), que já tem:
--   - RLS por empresa (pode_acessar_empresa_operacao): cada cliente só vê o processo da própria empresa;
--   - idempotência por (processo_id, chave): a mesma mensagem lida de novo é ignorada;
--   - o aviso pronto: avisos_celular.js (push "pregoeiro") e lembretes_licitacoes.py (e-mail).
-- O texto do chat é público; o que é privado é QUEM acompanha QUAL pregão, e isso continua protegido pela RLS.
-- Mensagens de licitantes não são gravadas (o robô filtra antes).
--
-- Idempotente, transação única. Rodar no SQL Editor DEPOIS de operacao_monitor_edital.sql.
begin;
do $$ begin
  if to_regclass('public.operacao_monitor_mudancas') is null then
    raise exception 'Aplique antes operacao_monitor_edital.sql';
  end if;
end $$;

-- 1) Nova origem 'portal' (lida pelo servidor na página pública do portal). Mantém as anteriores.
alter table public.operacao_monitor_mudancas drop constraint if exists operacao_monitor_mudancas_fonte_check;
alter table public.operacao_monitor_mudancas add constraint operacao_monitor_mudancas_fonte_check
  check (fonte in ('pncp', 'comprasgov', 'extensao', 'portal'));

-- 2) Estado do robô por processo. link_portal: null = ainda não procurado; '' = procurado, portal sem leitura pelo
--    servidor (Compras.gov, BLL, BNC, Licitações-e...) ou sem link. Só https e no máximo 500 caracteres.
alter table public.operacao_monitor_processos
  add column if not exists link_portal text check (link_portal = '' or (link_portal ~ '^https://' and length(link_portal) <= 500)),
  add column if not exists chat_lido_em timestamptz,
  add column if not exists chat_erro text check (length(chat_erro) <= 300);

-- 3) A rodada filtra pela janela da sessão (encerramento das propostas entre agora-15 dias e agora+10 min).
create index if not exists operacao_monitor_processos_sessao_idx
  on public.operacao_monitor_processos (encerramento_propostas) where link_portal is distinct from '';

-- Leitura continua pelas políticas existentes (select para authenticated com pode_acessar_empresa_operacao);
-- escrita só service_role. Nada aqui amplia acesso.
commit;

-- Conferência depois de aplicar (deve voltar a restrição nova e as 3 colunas):
-- select conname, pg_get_constraintdef(oid) from pg_constraint where conname = 'operacao_monitor_mudancas_fonte_check';
-- select column_name from information_schema.columns where table_name = 'operacao_monitor_processos' and column_name in ('link_portal','chat_lido_em','chat_erro');
