-- LicitaPlena — admin vê se o cliente confirmou o e-mail e quando entrou pela última vez (28/12/2026).
-- Idempotente; rodar no SQL Editor depois de seguranca_aal2_20261202.sql (usa public.pode_aprovar_cadastros).
-- Por quê: com a aprovação automática, todo cadastro entra "aprovado" e o admin não distinguia quem nunca confirmou o
-- e-mail (não consegue entrar) de quem entrou e está testando. Para vender, o dono precisa saber quem chamar.
-- Só leitura, mesma trava de admin_listar_contas (equipe com permissão de cadastros + 2 fatores). auth.users fica
-- fechada: a função devolve só as duas datas, nunca senha, token ou metadado. Sem a função o admin segue funcionando.
create or replace function public.admin_acesso_contas() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.pode_aprovar_cadastros() then raise exception 'Acesso restrito à administração' using errcode = '42501'; end if;
  return (select coalesce(jsonb_object_agg(u.id, jsonb_build_object('email_confirmado_em', u.email_confirmed_at, 'ultimo_acesso', u.last_sign_in_at)), '{}'::jsonb)
    from auth.users u join public.clientes c on c.id = u.id);
end $$;
revoke all on function public.admin_acesso_contas() from public, anon;
grant execute on function public.admin_acesso_contas() to authenticated;
