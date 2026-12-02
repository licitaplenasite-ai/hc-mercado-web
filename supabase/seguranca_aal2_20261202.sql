-- A1 da auditoria de segurança de 02/12/2026 (_historico/auditoria-seguranca-20261202.md): o dono só passa nas
-- funções de administração com o login de 2 etapas (aal2 no JWT). Antes, só a senha do dono bastava para, chamando o
-- banco direto, listar todos os clientes (admin_listar_contas e as outras que usam pode_aprovar_cadastros), aprovar ou
-- recusar cadastros, criar/revogar convites e mudar a cota de CNPJs. A tela admin.html já pedia o código; o banco não.
-- Mesma regra de admin_planos_autorizado() (planos_e_recursos.sql), que já exigia aal2.
-- Idempotente (create or replace): seguro rodar mais de uma vez no SQL Editor. Não apaga dados.
-- Rodar DEPOIS de seguranca_aprovacao_20261119.sql, acesso_empresa_convites.sql e limite_cnpjs_operacao.sql (os três
-- já foram corrigidos no repositório; se algum for rodado de novo, este continua valendo igual).
-- Teste: scripts/seguranca_aal2_sql.test.js.
begin;

create or replace function public.pode_aprovar_cadastros() returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v boolean := false;
begin
  if auth.uid() is null then return false; end if;
  if public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2' then return true; end if;
  if to_regprocedure('public.admin_tem_permissao(text)') is not null then
    execute $q$select public.admin_tem_permissao('aprovar_cadastros') and coalesce(auth.jwt() ->> 'aal', '') = 'aal2'$q$ into v;
  end if;
  return coalesce(v, false);
end $$;
revoke all on function public.pode_aprovar_cadastros() from public, anon;
grant execute on function public.pode_aprovar_cadastros() to authenticated, service_role;

-- Convites e acessos restritos (corpos iguais aos de acesso_empresa_convites.sql) e cota de CNPJs (limite_cnpjs_operacao.sql).
create or replace function public.criar_convite_empresa_operacao(
  p_empresa_id uuid, p_email text, p_nome text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_convite public.operacao_convites_empresa; v_org uuid;
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  if p_email is null or p_email !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'E-mail inválido'; end if;
  if length(trim(coalesce(p_nome,''))) < 2 then raise exception 'Informe o nome da pessoa'; end if;
  select e.organizacao_id into v_org from public.operacao_empresas e
    where e.id = p_empresa_id and e.ativo = true;
  if v_org is null then raise exception 'Empresa não encontrada'; end if;
  -- Não reaproveita convite para outra empresa e não altera acesso sem aviso.
  insert into public.operacao_convites_empresa (organizacao_id, empresa_id, email, nome, criado_por)
    values (v_org, p_empresa_id, lower(trim(p_email)), trim(p_nome), auth.uid())
    returning * into v_convite;
  return jsonb_build_object('id', v_convite.id, 'token', v_convite.token,
    'expira_em', v_convite.expira_em);
end;
$$;
create or replace function public.listar_empresas_convite_operacao()
returns table(id uuid, razao_social text, cnpj text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  return query select e.id, e.razao_social, e.cnpj from public.operacao_empresas e
    where e.ativo = true order by e.razao_social;
end;
$$;
create or replace function public.listar_convites_empresa_operacao()
returns table(id uuid, email text, nome text, empresa text, expira_em timestamptz,
  aceito_em timestamptz, revogado_em timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  return query select c.id, c.email, c.nome, e.razao_social, c.expira_em, c.aceito_em, c.revogado_em
    from public.operacao_convites_empresa c join public.operacao_empresas e on e.id = c.empresa_id
    order by c.criado_em desc limit 100;
end;
$$;
create or replace function public.revogar_convite_empresa_operacao(p_convite_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  update public.operacao_convites_empresa set revogado_em = now()
    where id = p_convite_id and aceito_em is null and revogado_em is null;
  return found;
end;
$$;
create or replace function public.listar_acessos_empresa_operacao()
returns table(usuario_id uuid, email text, nome text, empresa text, empresa_id uuid)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  return query select m.usuario_id, u.email::text, c.nome, e.razao_social, e.id
    from public.operacao_membros m join public.operacao_empresas e on e.id = m.empresa_id
    join auth.users u on u.id = m.usuario_id
    left join public.clientes c on c.id = m.usuario_id
    where m.empresa_id is not null order by e.razao_social, u.email;
end;
$$;
create or replace function public.revogar_acesso_empresa_operacao(p_usuario_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then raise exception 'Acesso restrito ao proprietário administrativo'; end if;
  delete from public.operacao_membros where usuario_id = p_usuario_id and empresa_id is not null;
  if not found then return false; end if;
  -- Além da RLS, a guarda de login do site rejeita a conta imediatamente.
  update public.clientes set status = 'rejeitado' where id = p_usuario_id;
  return true;
end;
$$;
create or replace function public.consultar_limite_cnpjs_cliente(p_usuario_id uuid)
returns integer
language plpgsql stable security definer set search_path = public as $$
declare
  v_limite integer;
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then
    raise exception 'Apenas o proprietário administrativo pode configurar cotas';
  end if;
  if public.eh_owner_admin_operacao(p_usuario_id) then
    return null;
  end if;
  select limite into v_limite from public.operacao_limites_cnpj where usuario_id = p_usuario_id;
  return coalesce(v_limite, 3);
end;
$$;
create or replace function public.configurar_limite_cnpjs_cliente(p_usuario_id uuid, p_limite integer)
returns integer
language plpgsql security definer set search_path = public as $$
begin
  if not (public.eh_owner_admin_operacao(auth.uid()) and coalesce(auth.jwt() ->> 'aal', '') = 'aal2') then
    raise exception 'Apenas o proprietário administrativo pode configurar cotas';
  end if;
  if p_limite is null or p_limite not between 1 and 3 then
    raise exception 'O limite de clientes deve ser de 1 a 3 CNPJs';
  end if;
  if not exists (select 1 from public.clientes where id = p_usuario_id) then
    raise exception 'Cliente não encontrado';
  end if;
  if public.eh_owner_admin_operacao(p_usuario_id) then
    raise exception 'O proprietário administrativo tem cota ilimitada';
  end if;
  insert into public.operacao_limites_cnpj (usuario_id, limite, atualizado_em)
    values (p_usuario_id, p_limite, now())
    on conflict (usuario_id) do update set limite = excluded.limite, atualizado_em = now();
  return p_limite;
end;
$$;

revoke all on function public.criar_convite_empresa_operacao(uuid,text,text), public.listar_empresas_convite_operacao(),
  public.listar_convites_empresa_operacao(), public.revogar_convite_empresa_operacao(uuid),
  public.listar_acessos_empresa_operacao(), public.revogar_acesso_empresa_operacao(uuid),
  public.consultar_limite_cnpjs_cliente(uuid), public.configurar_limite_cnpjs_cliente(uuid, integer) from public, anon;
grant execute on function public.criar_convite_empresa_operacao(uuid,text,text), public.listar_empresas_convite_operacao(),
  public.listar_convites_empresa_operacao(), public.revogar_convite_empresa_operacao(uuid),
  public.listar_acessos_empresa_operacao(), public.revogar_acesso_empresa_operacao(uuid),
  public.consultar_limite_cnpjs_cliente(uuid), public.configurar_limite_cnpjs_cliente(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
commit;
