-- Auditoria de segurança de 28/12/2026 (A1, A2, M1). Idempotente: seguro rodar mais de uma vez no SQL Editor.
-- Não apaga dados; só troca policies.
--
-- A1: dados_robo_select_authenticated deixava todo cliente aprovado (com a aprovação automática, qualquer cadastro)
--     ler a tabela inteira, inclusive editais_vistos, que é um mapa indexado pelo e-mail de cada cliente.
--     Agora o cliente lê só as chaves que as telas pedem; o admin (pode_aprovar_cadastros: owner/permissão + aal2)
--     lê também config_admin. O resto (filas, histórico, estado dos robôs) fica só para service_role e para as RPCs
--     security definer do admin (admin_saude_robos etc.).
-- A2: qualquer_usuario_logado_pode_checar deixava qualquer conta logada listar todos os administradores.
--     Fica admins_select_proprio (cada um vê a própria linha) + gestão da equipe só para pode_aprovar_cadastros()
--     (função security definer: não cria recursão de policy na própria tabela admins).
-- M1: dados_robo_write_admin aceitava qualquer e-mail da tabela admins, sem 2 etapas. Agora exige pode_aprovar_cadastros().
begin;

drop policy if exists dados_robo_select_authenticated on public.dados_robo;
drop policy if exists dados_robo_select_telas on public.dados_robo;
create policy dados_robo_select_telas on public.dados_robo for select to authenticated
  using ((public.cliente_aprovado() or public.pode_aprovar_cadastros())
         and chave = any (array['oportunidades_meta', 'convenios', 'sistema_s_am']));

drop policy if exists dados_robo_select_admin on public.dados_robo;
create policy dados_robo_select_admin on public.dados_robo for select to authenticated
  using (public.pode_aprovar_cadastros() and (chave = 'config_admin' or chave like 'prospeccao\_cobertura\_%'));

drop policy if exists dados_robo_write_admin on public.dados_robo;
create policy dados_robo_write_admin on public.dados_robo for all to authenticated
  using (public.pode_aprovar_cadastros()) with check (public.pode_aprovar_cadastros());

drop policy if exists qualquer_usuario_logado_pode_checar on public.admins;
drop policy if exists admins_select_gestao on public.admins;
create policy admins_select_gestao on public.admins for select to authenticated
  using (public.pode_aprovar_cadastros());

commit;
