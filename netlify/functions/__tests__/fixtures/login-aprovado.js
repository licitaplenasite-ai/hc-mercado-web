// Proxies do governo exigem login aprovado desde 20/11 (_auth.js, exigirAprovadoComLimite).
// comLogin(fetchDoTeste) responde sozinho às 3 consultas do Supabase (sessão, cadastro e plano) e repassa o resto,
// para o teste continuar vendo só as chamadas ao PNCP/Compras.gov. logado(evento) põe o token no evento;
// comoLogado(handler) junta os dois.
const SUPABASE = "https://lsqjamqvmrcyrvowndiu.supabase.co";

function comLogin(fetchDoTeste, status = "aprovado", comAcesso = true) {
  return async (url, op) => {
    const u = String(url);
    if (u.startsWith(`${SUPABASE}/auth/v1/user`)) return new Response(JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }));
    if (u.startsWith(`${SUPABASE}/rest/v1/clientes?`)) return new Response(JSON.stringify([{ status }]));
    // Plano/teste no prazo (cliente_com_acesso, acesso_por_plano_20261202.sql).
    if (u === `${SUPABASE}/rest/v1/rpc/cliente_com_acesso`) return new Response(JSON.stringify(comAcesso));
    // Pré-consulta da Pesquisa de Preços (comprasgov-marcas-produto): vazia, o teste segue para a fonte simulada.
    if (u.startsWith(`${SUPABASE}/rest/v1/cache_consultas_publicas?`)) return new Response("[]");
    // Fonte complementar do PNCP (comprasgov_resultados): vazia, o teste vê só o Compras.gov.
    if (u.startsWith(`${SUPABASE}/rest/v1/comprasgov_resultados?`)) return new Response("[]");
    return fetchDoTeste(url, op);
  };
}

const logado = (evento = {}) => ({ ...evento, headers: { ...(evento.headers || {}), authorization: "Bearer teste" } });

// Handler chamado como usuário aprovado, sem mudar o fetch falso que cada teste monta.
const comoLogado = (handler) => async (evento) => {
  const fetchDoTeste = global.fetch;
  global.fetch = comLogin(fetchDoTeste);
  try { return await handler(logado(evento)); } finally { global.fetch = fetchDoTeste; }
};

module.exports = { comLogin, logado, comoLogado };
