const { test } = require("node:test");
const assert = require("node:assert/strict");
const { origemPermitida } = require("../_auth");
const { verificarLimiteDiario } = require("../_auth");

test('IA bloqueia cota indisponível, configuração ausente ou contagem inválida sem revelar erro privado', async () => {
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    const respostas = [
      async () => new Response('{}', { status: 503 }),
      async () => { throw new Error('segredo-rede'); },
      async () => { throw new globalThis.DOMException('tempo-esgotado', 'TimeoutError'); },
      async () => new Response('JSON inválido'),
      ...[null, {}, '1', -1, 1.5, 0].map((valor) => async () => new Response(JSON.stringify(valor))),
    ];
    for (const resposta of respostas) {
      global.fetch = resposta;
      const r = await verificarLimiteDiario('usuario', 'ia-edital', 40);
      assert.equal(r.ok, false); assert.equal(r.status, 503);
      assert.match(r.erro, /tente novamente/i); assert.doesNotMatch(r.erro, /segredo|tempo-esgotado|JSON/);
    }
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    global.fetch = () => { throw new Error('Não deve consultar sem configuração'); };
    assert.equal((await verificarLimiteDiario('usuario', 'ia-edital', 40)).status, 503);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test('IA mantém limite 40 e prazo de consulta; indisponibilidade de outras funções preserva comportamento', async () => {
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    for (const n of [1, 40, 41]) {
      global.fetch = async (url, opcoes) => { assert(opcoes.signal instanceof globalThis.AbortSignal); return new Response(JSON.stringify(String(url).endsWith('/rpc/incrementar_uso_ip') ? 1 : n)); };
      const r = await verificarLimiteDiario('usuario', 'ia-edital', 40);
      assert.equal(r.ok, n <= 40); if (n === 41) assert.equal(r.status, 429); if (n === 1) assert.deepEqual(r, { ok: true, economico: false }); if (n === 41) assert.doesNotMatch(r.erro, /\d/);
    }
    global.fetch = async () => new Response('{}', { status: 503 });
    for (const nome of ['enviar_resumo_edital', 'enviar_duvida', 'sancoes', 'despesas-fornecedor']) assert.equal((await verificarLimiteDiario('usuario', nome, 20)).ok, true);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test("origemPermitida retorna a própria origem quando está na allowlist", () => {
  const event = { headers: { origin: "https://licitaplena.com.br" } };
  assert.equal(origemPermitida(event), "https://licitaplena.com.br");
});

test("origemPermitida cai para a primeira origem permitida quando a origem não está na allowlist", () => {
  const event = { headers: { origin: "https://site-malicioso.com" } };
  assert.equal(origemPermitida(event), "https://licitaplena.com.br");
});

test("origemPermitida cai para a primeira origem permitida quando não há header de origin", () => {
  const event = { headers: {} };
  assert.equal(origemPermitida(event), "https://licitaplena.com.br");
});

test('auth diferencia sessão inválida de indisponibilidade sem liberar acesso', async () => {
  const { exigirUsuarioLogado } = require('../_auth');
  const anterior = global.fetch;
  try {
    for (const status of [401, 403, 429, 500, 503]) {
      global.fetch = async () => ({ ok: false, status });
      const resultado = await exigirUsuarioLogado({ headers: { authorization: 'Bearer teste' } });
      assert.equal(resultado.ok, false);
      assert.equal(resultado.status, status === 401 || status === 403 ? 401 : 503);
    }
    global.fetch = async () => { throw new Error('rede-segredo'); };
    const resultado = await exigirUsuarioLogado({ headers: { authorization: 'Bearer teste' } });
    assert.equal(resultado.status, 503); assert.doesNotMatch(resultado.erro, /rede-segredo/);
  } finally { global.fetch = anterior; }
});

test('monte-busca-ia e planilha-ia falham fechado como ia-edital (sem chave, RPC fora, contagem inválida)', async () => {
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    for (const resp of [async () => new Response('{}', { status: 503 }), async () => { throw new Error('x'); }, async () => new Response('"1"')]) {
      global.fetch = resp;
      assert.equal((await verificarLimiteDiario('usuario', 'monte-busca-ia', 30)).status, 503);
      assert.equal((await verificarLimiteDiario('usuario', 'planilha-ia', 40)).status, 503);
    }
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal((await verificarLimiteDiario('usuario', 'monte-busca-ia', 30)).status, 503);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

// Teste de ataque 19/11 (M5): proxies públicos com teto diário por IP.
test('limitarPorIp: só IP da plataforma conta, banco recebe HMAC (nunca o IP), 429 acima do teto e fail-open', async () => {
  const { limitarPorIp } = require("../_auth");
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const chamadas = [];
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    let contagem = 1;
    global.fetch = async (url, op) => { chamadas.push({ url, corpo: JSON.parse(op.body) }); return new Response(JSON.stringify(contagem)); };
    const evento = ip => ({ headers: { "x-nf-client-connection-ip": ip, "cf-connecting-ip": "10.9.9.9" } });
    assert.deepEqual(await limitarPorIp(evento('203.0.113.7'), 'pncp-proxy', 2), { ok: true });
    assert.match(chamadas[0].url, /\/rpc\/incrementar_uso_ip$/);
    assert.match(chamadas[0].corpo.p_chave, /^[0-9a-f]{64}$/); assert.equal(chamadas[0].corpo.p_funcao, 'pncp-proxy');
    assert.doesNotMatch(JSON.stringify(chamadas), /203\.0\.113\.7/);
    await limitarPorIp(evento('203.0.113.8'), 'pncp-proxy', 2);
    assert.notEqual(chamadas[1].corpo.p_chave, chamadas[0].corpo.p_chave);
    contagem = 3;
    const r = await limitarPorIp(evento('203.0.113.7'), 'pncp-proxy', 2);
    assert.equal(r.ok, false); assert.equal(r.status, 429);
    // Sem IP confiável (cf-connecting-ip fora do Workers não vale) ou sem chave: não consulta.
    const antes = chamadas.length;
    assert.equal((await limitarPorIp({ headers: { "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "1.2.3.4" } }, 'pncp-proxy', 2)).ok, true);
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.equal((await limitarPorIp(evento('203.0.113.7'), 'pncp-proxy', 2)).ok, true);
    assert.equal(chamadas.length, antes);
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = async () => { throw new Error('rede'); };
    assert.equal((await limitarPorIp(evento('203.0.113.7'), 'pncp-proxy', 2)).ok, true);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

// Auditoria 23/11: com IPv6 cada casa/servidor tem 2^64 endereços; contar por endereço deixava zerar o teto
// trocando de IP a cada pedido. Conta pela rede /64; IPv4 e IPv4 dentro de IPv6 continuam por endereço.
test('redeDoIp: IPv6 agrupa pela rede /64, IPv4 fica igual', () => {
  const { redeDoIp } = require("../_auth");
  assert.equal(redeDoIp('203.0.113.7'), '203.0.113.7');
  assert.equal(redeDoIp(' 203.0.113.7 '), '203.0.113.7');
  assert.equal(redeDoIp('::ffff:198.51.100.9'), '198.51.100.9');
  const rede = redeDoIp('2001:db8:1:2:3:4:5:6');
  assert.equal(rede, '2001:db8:1:2::/64');
  for (const ip of ['2001:db8:1:2::9', '2001:0DB8:0001:0002:ffff::1', '2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::1%eth0']) {
    assert.equal(redeDoIp(ip), rede, ip);
  }
  assert.notEqual(redeDoIp('2001:db8:1:3::1'), rede);
  assert.equal(redeDoIp('2001:db8::'), '2001:db8:0:0::/64');
  assert.equal(redeDoIp('::1'), '0:0:0:0::/64');
});

test('limitarPorIp no Cloudflare: endereços IPv6 da mesma rede /64 somam no mesmo contador', async () => {
  const { limitarPorIp } = require("../_auth");
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const navAnterior = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const chaves = [];
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Cloudflare-Workers' }, configurable: true });
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = async (url, op) => { chaves.push(JSON.parse(op.body).p_chave); return new Response('1'); };
    await limitarPorIp({ headers: { 'cf-connecting-ip': '2001:db8:1:2::1' } }, 'busca-publica', 100);
    await limitarPorIp({ headers: { 'cf-connecting-ip': '2001:db8:1:2:dead:beef:0:7' } }, 'busca-publica', 100);
    await limitarPorIp({ headers: { 'cf-connecting-ip': '2001:db8:1:9::1' } }, 'busca-publica', 100);
    assert.equal(chaves[0], chaves[1]);
    assert.notEqual(chaves[0], chaves[2]);
  } finally {
    global.fetch = fetchAnterior;
    if (navAnterior) Object.defineProperty(globalThis, 'navigator', navAnterior); else delete globalThis.navigator;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test('B2: origem antiga do Netlify não é mais confiável', () => {
  assert.equal(origemPermitida({ headers: { origin: 'https://hc-mercado-web.netlify.app' } }), 'https://licitaplena.com.br');
});

test('plano: recurso fora do plano é 403, limite do plano vale e sem consumir_uso_plano cai no contador antigo', async () => {
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const chamadas = [];
  const fetchCom = (plano, antigo) => async (url) => {
    chamadas.push(String(url).split('/rpc/')[1]);
    if (String(url).endsWith('/rpc/consumir_uso_plano')) return plano === undefined ? new Response('{}', { status: 404 }) : Response.json(plano);
    if (String(url).endsWith('/rpc/incrementar_uso_ip')) return Response.json(1); // ritmo por minuto: 1º pedido do minuto
    return Response.json(antigo);
  };
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = fetchCom({ permitido: false, motivo: 'plano', plano: 'Grátis', nome_recurso: 'Análise por CNPJ' });
    const fora = await verificarLimiteDiario('u', 'analise-cnpj', 10);
    assert.equal(fora.status, 403); assert.match(fora.erro, /plano Grátis não inclui Análise por CNPJ/);
    global.fetch = fetchCom({ permitido: true, contagem: 4, limite: 3 });
    assert.equal((await verificarLimiteDiario('u', 'ia-edital', 40)).status, 429, 'limite do plano (3) vale sobre o da rota (40)');
    global.fetch = fetchCom({ permitido: true, contagem: 2, limite: 3 });
    assert.deepEqual(await verificarLimiteDiario('u', 'ia-edital', 40), { ok: true, economico: false }, 'a IA não devolve contagem à tela');
    global.fetch = fetchCom({ permitido: true, contagem: 2, limite: 100, economico: true });
    assert.deepEqual(await verificarLimiteDiario('u', 'chat-ia', 15), { ok: true, economico: true }, 'passou do uso justo do mês: IA barata, sem bloquear');
    global.fetch = fetchCom({ permitido: false, motivo: 'assinatura', plano: 'Teste encerrado' });
    const encerrado = await verificarLimiteDiario('u', 'ia-edital', 40);
    assert.equal(encerrado.status, 403); assert.match(encerrado.erro, /teste grátis terminou.*boletim.*assine/i);
    global.fetch = fetchCom({ permitido: true, contagem: 9, limite: 20 });
    assert.deepEqual(await verificarLimiteDiario('u', 'sancoes', 20), { ok: true, usadas: 9, limite: 20 }, 'rotas fora da IA continuam iguais');
    chamadas.length = 0;
    global.fetch = fetchCom(undefined, 5);
    assert.deepEqual(await verificarLimiteDiario('u', 'ia-edital', 40), { ok: true, economico: false });
    assert.deepEqual(chamadas, ['incrementar_uso_ip', 'consumir_uso_plano', 'incrementar_uso']);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

// Abuso 20/11: teto por minuto por conta (rotas caras e proxies do governo) e teto da fila de dossiês por pessoa.
test('ritmo por conta: contador no banco por minuto, HMAC da conta, 429 curto, fail-open e antes da cota diária', async () => {
  const { limitarContaPorMinuto, limitarFilaDossies } = require('../_auth');
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const chamadas = [];
  let contagem = 1;
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = async (url, op) => { chamadas.push({ url: String(url), corpo: JSON.parse(op.body) }); return Response.json(contagem); };
    assert.deepEqual(await limitarContaPorMinuto('conta-1', 'chat-ia'), { ok: true });
    assert.match(chamadas[0].url, /\/rpc\/incrementar_uso_ip$/);
    assert.match(chamadas[0].corpo.p_chave, /^[0-9a-f]{64}$/);
    assert.match(chamadas[0].corpo.p_funcao, /^chat-ia@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    assert.ok(chamadas[0].corpo.p_funcao.length <= 60);
    assert.doesNotMatch(JSON.stringify(chamadas), /conta-1/);
    contagem = 5;
    const r = await limitarContaPorMinuto('conta-1', 'chat-ia');
    assert.equal(r.status, 429); assert.match(r.erro, /Espere 1 minuto/);
    // Rota sem teto por minuto não consulta o banco.
    chamadas.length = 0;
    assert.deepEqual(await limitarContaPorMinuto('conta-1', 'kit-documentos'), { ok: true });
    assert.equal(chamadas.length, 0);
    // Acima do ritmo, a cota diária nem é consultada (não gasta o dia).
    const bloqueio = await verificarLimiteDiario('conta-1', 'ia-edital', 40);
    assert.equal(bloqueio.status, 429);
    assert.deepEqual(chamadas.map((c) => c.url.split('/rpc/')[1]), ['incrementar_uso_ip']);
    // Fila de dossiês: 10 por pessoa por dia.
    contagem = 10; assert.equal((await limitarFilaDossies('conta-1')).ok, true);
    contagem = 11; const fila = await limitarFilaDossies('conta-1');
    assert.equal(fila.status, 429); assert.match(fila.erro, /amanhã/);
    assert.equal(chamadas.at(-1).corpo.p_funcao, 'fila-dossies');
    // Banco fora: libera (o teto protege contra abuso; a cota da IA continua falhando fechado).
    global.fetch = async () => { throw new Error('rede'); };
    assert.deepEqual(await limitarContaPorMinuto('conta-1', 'chat-ia'), { ok: true });
    assert.deepEqual(await limitarFilaDossies('conta-1'), { ok: true });
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test('limitarPorIp com teto por minuto: 429 com mensagem curta antes do teto do dia', async () => {
  const { limitarPorIp } = require('../_auth');
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const funcoes = [];
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = async (_, op) => { const f = JSON.parse(op.body).p_funcao; funcoes.push(f); return Response.json(f.includes('@') ? 11 : 1); };
    const r = await limitarPorIp({ headers: { 'x-nf-client-connection-ip': '203.0.113.9' } }, 'busca-publica', 100, 10);
    assert.equal(r.status, 429); assert.match(r.erro, /Espere 1 minuto/);
    assert.equal(funcoes.length, 1); assert.match(funcoes[0], /^busca-publica@/);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test('exigirAprovadoComLimite: sem token 401, pendente 403, aprovado acima do ritmo 429, teste vencido 403', async () => {
  const { exigirAprovadoComLimite } = require('../_auth');
  const { comLogin, logado } = require('./fixtures/login-aprovado');
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    global.fetch = async () => { throw new Error('não deve consultar nada sem token'); };
    assert.equal((await exigirAprovadoComLimite({ headers: {} }, 'pncp-proxy')).status, 401);
    global.fetch = comLogin(async () => { throw new Error('sem chave de serviço não conta'); }, 'pendente');
    assert.equal((await exigirAprovadoComLimite(logado(), 'pncp-proxy')).status, 403);
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = comLogin(async () => Response.json(301));
    assert.equal((await exigirAprovadoComLimite(logado(), 'pncp-proxy')).status, 429);
    global.fetch = comLogin(async () => Response.json(300));
    assert.equal((await exigirAprovadoComLimite(logado(), 'pncp-proxy')).ok, true);
    // Teste ou plano vencido (M1, auditoria 02/12): 403 com a mensagem que a tela já mostra.
    global.fetch = comLogin(async () => Response.json(1), 'aprovado', false);
    const vencido = await exigirAprovadoComLimite(logado(), 'pncp-proxy');
    assert.equal(vencido.status, 403);
    assert.match(vencido.erro, /teste grátis terminou/);
    // SQL ainda não aplicado (rpc 404): libera; outra falha da rpc fecha com 503.
    global.fetch = async (url, op) => String(url).endsWith('/rpc/cliente_com_acesso') ? new Response('{}', { status: 404 }) : comLogin(async () => Response.json(1))(url, op);
    assert.equal((await exigirAprovadoComLimite(logado(), 'pncp-proxy')).ok, true);
    global.fetch = async (url, op) => String(url).endsWith('/rpc/cliente_com_acesso') ? new Response('{}', { status: 500 }) : comLogin(async () => Response.json(1))(url, op);
    assert.equal((await exigirAprovadoComLimite(logado(), 'pncp-proxy')).status, 503);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});

test('exigirAprovadoComLimite: depois do login, cadastro, plano, ritmo e IP vão juntos (2 etapas, não 5)', async () => {
  const { exigirAprovadoComLimite } = require('../_auth');
  const fetchAnterior = global.fetch, chaveAnterior = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let abertas = 0, maximo = 0;
  try {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste-local';
    global.fetch = async (url) => {
      abertas += 1; maximo = Math.max(maximo, abertas);
      await new Promise((ok) => setTimeout(ok, 20));
      abertas -= 1;
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Response.json({ id: '00000000-0000-4000-8000-000000000001' });
      if (u.includes('/rest/v1/clientes?')) return Response.json([{ status: 'aprovado' }]);
      if (u.includes('/rpc/cliente_com_acesso')) return Response.json(true);
      return Response.json(1);
    };
    const evento = { headers: { authorization: 'Bearer teste', 'x-nf-client-connection-ip': '203.0.113.5' } };
    assert.equal((await exigirAprovadoComLimite(evento, 'pncp-proxy')).ok, true);
    assert.equal(maximo, 4);
  } finally {
    global.fetch = fetchAnterior;
    if (chaveAnterior === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAnterior;
  }
});
