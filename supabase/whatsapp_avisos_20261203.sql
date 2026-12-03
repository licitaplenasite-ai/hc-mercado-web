-- LicitaPlena — Mensagem do pregoeiro no WhatsApp. Seguro rodar mais de uma vez (idempotente). Rodar no SQL Editor
-- do Supabase DEPOIS de supabase/avisos_celular.sql.
--
-- O número e o consentimento (LGPD) ficam na mesma linha das preferências do aviso no celular. Grava só pela rota
-- /api/avisos-celular (chave de serviço, número validado); o próprio usuário lê a sua linha, ninguém lê a de outro.
-- Tirar o consentimento apaga o número (as duas colunas voltam a null juntas).
-- Controle de envio (o que já saiu, teto por dia): avisos_celular_enviados com chave "wa:...", sem tabela nova.

alter table public.avisos_celular_preferencias add column if not exists whatsapp_numero text;
alter table public.avisos_celular_preferencias add column if not exists whatsapp_consentido_em timestamptz;

alter table public.avisos_celular_preferencias drop constraint if exists avisos_celular_preferencias_whatsapp_chk;
alter table public.avisos_celular_preferencias add constraint avisos_celular_preferencias_whatsapp_chk check (
  (whatsapp_numero is null and whatsapp_consentido_em is null)
  or (whatsapp_numero ~ '^55[1-9][0-9][0-9]{8,9}$' and whatsapp_consentido_em is not null)
);

-- Robô procura só quem consentiu.
create index if not exists avisos_celular_preferencias_whatsapp_idx on public.avisos_celular_preferencias (usuario_id)
  where whatsapp_consentido_em is not null;

-- RLS: só a própria linha (repete a de avisos_celular.sql para este arquivo valer sozinho).
alter table public.avisos_celular_preferencias enable row level security;
drop policy if exists avisos_celular_preferencias_select_proprio on public.avisos_celular_preferencias;
create policy avisos_celular_preferencias_select_proprio on public.avisos_celular_preferencias for select to authenticated using (auth.uid() = usuario_id);
revoke insert, update, delete on public.avisos_celular_preferencias from anon, authenticated;
