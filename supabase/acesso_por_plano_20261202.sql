-- M1 da auditoria de segurança de 02/12/2026 (_historico/auditoria-seguranca-20261202.md): teste ou plano vencido não
-- lê mais a base de mercado direto pelo banco. Antes a trava era só na tela (plano-trava.js); a RLS dessas tabelas
-- olhava só clientes.status, e o teste vencido não muda o status (plano_efetivo_titular só troca o plano para "gratis").
-- cliente_com_acesso() = cadastro aprovado E plano efetivo não bloqueado (plano ativo, na carência ou teste no prazo),
-- OU quem aprova cadastros (dono com 2 etapas / admin com permissão). Membro de organização herda o plano do titular.
-- Cada tabela ganha uma policy RESTRITIVA de SELECT para authenticated: as policies atuais continuam valendo e esta
-- só soma a condição do plano. service_role (robôs, busca-publica, funções do servidor) ignora RLS: nada muda para eles.
-- Ficam de fora de propósito: dados_robo (config do admin e das telas), orgaos_catalogo/orgaos_apelidos/buscas_termos
-- (sugestões usadas também no filtro do boletim, que o teste vencido continua recebendo) e as tabelas do próprio cliente.
-- Idempotente: seguro rodar mais de uma vez no SQL Editor. Não apaga dados.
-- Rodar DEPOIS de planos_e_recursos.sql e seguranca_aal2_20261202.sql. Tabela que ainda não existe é pulada; se uma
-- delas for criada depois, rode este arquivo de novo.
-- Teste: scripts/acesso_por_plano_sql.test.js. O servidor confere a mesma função nos proxies (_auth.js).
begin;

create or replace function public.cliente_com_acesso() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    (public.cliente_aprovado()
      and not coalesce((public.plano_efetivo_titular(public.titular_do_usuario(auth.uid())) ->> 'bloqueado')::boolean, true))
    or public.pode_aprovar_cadastros());
$$;
revoke all on function public.cliente_com_acesso() from public, anon;
grant execute on function public.cliente_com_acesso() to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['contratos', 'mercado_atas', 'oportunidades_abertas', 'dossies_editais', 'comprasgov_resultados',
    'empresas_cadastro', 'historico_contratos_fornecedor', 'historico_compras', 'historico_itens', 'historico_participacoes',
    'sancoes_empresas', 'pregoes_gravados', 'pregoes_gravados_propostas', 'pregoes_gravados_mensagens', 'pecas_juridicas',
    'pagometro_entes', 'pagometro_prazos', 'sinapi_precos', 'sinapi_custos', 'sinapi_itens', 'sinapi_composicao_itens',
    'bases_preco_partes', 'bases_preco_versoes', 'cache_consultas_publicas', 'prospeccao_itens', 'prospeccao_busca',
    'orgaos_pncp_cache', 'orcamento_estudo_disputas', 'orcamento_estudo_estatisticas', 'orcamento_motivos_recusa'] loop
    continue when to_regclass('public.' || t) is null;
    execute format('drop policy if exists %I on public.%I', t || '_select_acesso_plano', t);
    -- (select ...) = avaliada uma vez por consulta, não uma vez por linha.
    execute format('create policy %I on public.%I as restrictive for select to authenticated using ((select public.cliente_com_acesso()))', t || '_select_acesso_plano', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
