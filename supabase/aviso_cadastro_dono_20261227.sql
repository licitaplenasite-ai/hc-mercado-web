-- LicitaPlena — e-mail ao dono a cada cadastro novo (27/12/2026). Idempotente; rodar no SQL Editor.
-- O robô de hora em hora (scripts/lembretes_licitacoes.py, avisar_cadastros_novos) lê clientes criados nas últimas
-- 48 h e grava aqui a marca ANTES de enviar (insert ... on conflict do nothing): só a rodada que gravou envia, então o
-- aviso nunca repete. Envio que falha apaga a marca e volta para a fila. Tabela separada de clientes de propósito:
-- o cliente não consegue marcar a própria linha (RLS ligada sem policy = só o service_role do robô lê e grava).
-- Antes deste SQL o robô registra o erro no log e segue (lembretes e demais avisos não param).
create table if not exists public.avisos_cadastro_dono (
  cliente_id uuid primary key references public.clientes(id) on delete cascade,
  avisado_em timestamptz not null default now()
);
alter table public.avisos_cadastro_dono enable row level security;
revoke all on public.avisos_cadastro_dono from public, anon, authenticated;
grant select, insert, delete on public.avisos_cadastro_dono to service_role;
