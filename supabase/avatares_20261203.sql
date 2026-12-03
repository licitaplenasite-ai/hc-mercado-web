-- Foto do perfil (perfil-app.js, 03/12): bucket privado "avatares", um arquivo por usuário em "<user_id>.jpg".
-- Cada usuário lê, envia, troca e apaga só a própria foto; ninguém lista nem lê a foto de outro.
-- Idempotente: rodar de novo no SQL editor do Supabase não muda nada.
-- Estas policies ficam em storage.objects, que o gate identificacao_empresa_habilitada confere: ele as ignora pelo nome
-- "avatares_*" + condição presa ao bucket "avatares" (seguranca_aprovacao_20261119.sql). Mudar nome ou condição fecha o gate.
-- Limite de 512 KB e só JPEG: a tela já recorta para 256x256 (~20 KB); o bucket recusa outra coisa.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatares', 'avatares', false, 524288, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 524288, allowed_mime_types = array['image/jpeg'];

drop policy if exists avatares_leitura on storage.objects;
drop policy if exists avatares_envio on storage.objects;
drop policy if exists avatares_atualizacao on storage.objects;
drop policy if exists avatares_exclusao on storage.objects;

create policy avatares_leitura on storage.objects for select to authenticated
  using (bucket_id = 'avatares' and name = auth.uid()::text || '.jpg');
create policy avatares_envio on storage.objects for insert to authenticated
  with check (bucket_id = 'avatares' and name = auth.uid()::text || '.jpg');
create policy avatares_atualizacao on storage.objects for update to authenticated
  using (bucket_id = 'avatares' and name = auth.uid()::text || '.jpg')
  with check (bucket_id = 'avatares' and name = auth.uid()::text || '.jpg');
create policy avatares_exclusao on storage.objects for delete to authenticated
  using (bucket_id = 'avatares' and name = auth.uid()::text || '.jpg');

-- Conferência: deve voltar 1 linha com privado = true e 4 políticas.
select b.public = false as privado,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'avatares\_%') as politicas
from storage.buckets b where b.id = 'avatares';
