-- LicitaPlena — Agente de peças do Jurídico (netlify/functions/juridico-peca.js). Seguro rodar mais de uma vez.
-- Põe a rota "juridico-peca" no recurso "ia" do plano: a peça redigida pela IA conta no mesmo uso justo das outras
-- ferramentas de IA (e no modo econômico do mês). Sem este arquivo a rota funciona com o limite próprio (20 por dia).
-- Não cria tabela: o agente só lê, com a sessão do usuário, tabelas que já existem (RLS por empresa).
begin;
do $$ begin
  if to_regclass('public.recursos_plano') is not null then
    update public.recursos_plano set funcoes = array_append(funcoes, 'juridico-peca') where codigo = 'ia' and not ('juridico-peca' = any (funcoes));
  end if;
end $$;
commit;
