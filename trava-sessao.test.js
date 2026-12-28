/* global Buffer, Response, Headers, atob, setTimeout */
'use strict';
// 24/11 (dono, falha grave): a calculadora de BDI abria sem login e era linkada pelo site público. Regras que este teste
// garante: (1) toda tela do sistema carrega trava-sessao.js no <head>, depois do supabase-js e do supabase-config.js;
// (2) nenhuma página pública linka para tela interna (quem quiser ver o sistema faz cadastro e usa o teste de 14 dias).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const INTERNAS = ['painel', 'sistema', 'processos', 'operacao', 'quadros', 'prospeccao', 'orcamento-obra', 'sinapi',
  'mao-de-obra', 'bdi', 'normas-obra', 'resumo-processo', 'assinar', 'ajuda', 'orgao', 'app', 'propostas'];

for (const p of INTERNAS) {
  test(`${p}.html tem a trava de sessão no head, depois do Supabase`, () => {
    const html = fs.readFileSync(`${p}.html`, 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    const umd = head.indexOf('supabase-js@'), cfg = head.indexOf('supabase-config.js'), trava = head.indexOf('trava-sessao.js');
    assert.ok(umd > -1 && cfg > umd && trava > cfg, `${p}: ordem supabase-js -> supabase-config -> trava-sessao`);
    assert.doesNotMatch(head.slice(trava - 40, trava + 60), /defer|async/, `${p}: trava sem defer/async`);
    assert.match(head, /name="robots" content="noindex/, `${p}: noindex`);
  });
}

test('assinar.html exige só sessão (conta ainda não aprovada paga)', () => {
  assert.match(fs.readFileSync('assinar.html', 'utf8'), /<script src="trava-sessao\.js" data-exige="sessao"><\/script>/);
});

test('nenhuma página pública linka para tela interna', () => {
  const publicas = ['index.html', 'sobre.html', 'contato.html', 'glossario.html', '404.html', 'cadastro.html', 'extensao.html',
    'termos-de-uso.html', 'politica-privacidade.html', 'politica-cookies.html', 'assessoria-hc.html'];
  for (const pasta of ['blog', 'blog/categoria', 'ferramentas', 'para']) {
    if (fs.existsSync(pasta)) for (const f of fs.readdirSync(pasta)) if (f.endsWith('.html')) publicas.push(path.join(pasta, f));
  }
  const interna = new RegExp(`href="/?(${INTERNAS.concat(['admin', 'cliente', 'responder-oportunidade']).join('|')})(\\.html)?(["#?/])`);
  for (const f of publicas.filter((x) => fs.existsSync(x))) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), interna, `${f} linka tela interna`);
  }
});

test('sitemap não lista telas internas e robots bloqueia /bdi', () => {
  const sitemap = fs.readFileSync('sitemap.xml', 'utf8');
  for (const p of INTERNAS) assert.doesNotMatch(sitemap, new RegExp(`/${p}<`), `sitemap com /${p}`);
  assert.match(fs.readFileSync('robots.txt', 'utf8'), /Disallow: \/bdi/);
});

// 24/11 (dono: "trocar de tela dá uma carregada"): atalho da trava. Quem foi confirmado "aprovado" nesta aba há pouco
// vê a tela na hora; a confirmação no Supabase continua em segundo plano e, se falhar, apaga a marca e vai ao login.
/* global setImmediate -- global do Node */
const vm = require('node:vm');
const fonteTrava = fs.readFileSync(path.join(__dirname, 'trava-sessao.js'), 'utf8');
const MARCA = 'lp_trava_aprovado';

function armazenamento(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i], getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), mapa: m };
}
function token(id) { return JSON.stringify({ access_token: 'a', user: { id } }); }

// confirmar: undefined = Supabase nunca responde (para ver o que aparece antes da confirmação).
function rodar({ local = {}, sessao = {}, confirmar, pathname = '/painel', head = null }) {
  const ida = [], ouvintes = {}, janela = {};
  const raiz = { style: { visibility: '' } };
  const pendente = new Promise(() => {});
  const ctx = {
    location: { pathname, search: '', hash: '', replace: (u) => ida.push(u) },
    localStorage: armazenamento(local), sessionStorage: armazenamento(sessao),
    document: { documentElement: raiz, currentScript: { dataset: {} }, head, addEventListener: (t, f) => { ouvintes[t] = f; },
      createElement: (tag) => ({ tag }) },
    SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'y', Date,
    supabase: { createClient: () => ({
      auth: { getSession: () => (confirmar === undefined ? pendente : Promise.resolve({ data: { session: confirmar.sessao } })) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { status: confirmar.status } }) }) }) }),
    }) },
  };
  ctx.window = ctx;
  ctx.addEventListener = (t, f) => { janela[t] = f; };
  vm.runInNewContext(fonteTrava, ctx);
  const visivelNaHora = raiz.style.visibility === '';
  return new Promise((r) => setImmediate(() => r({ ida, raiz, ctx, ouvintes, janela, visivelNaHora })));
}
const agora = () => Date.now();

test('marca válida do mesmo usuário mostra a tela na hora, antes do Supabase responder', async () => {
  const { visivelNaHora, ida } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, sessao: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) } });
  assert.ok(visivelNaHora);
  assert.deepEqual(ida, []);
});

test('marca de outro usuário, vencida ou com validade inflada não libera antes da confirmação', async () => {
  for (const marca of [{ usuario: 'u2', ate: agora() + 60000 }, { usuario: 'u1', ate: agora() - 1 }, { usuario: 'u1', ate: agora() + 9 * 3600000 }, 'lixo']) {
    const { raiz } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, sessao: { [MARCA]: typeof marca === 'string' ? marca : JSON.stringify(marca) } });
    assert.equal(raiz.style.visibility, 'hidden', JSON.stringify(marca));
  }
});

// 25/11 (revisão da casca): voltar depois de Sair pode restaurar a página guardada (bfcache) com dados de quem saiu.
test('página restaurada do bfcache sem token guardado se esconde e vai ao login', async () => {
  const { ida, raiz, ctx, janela } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, sessao: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) } });
  assert.deepEqual(ida, []);
  janela.pageshow({ persisted: false });
  assert.deepEqual(ida, []);
  ctx.localStorage.removeItem('sb-abc-auth-token'); // Sair apaga o token
  janela.pageshow({ persisted: true });
  assert.equal(raiz.style.visibility, 'hidden');
  assert.equal(ida.length, 1);
  assert.match(ida[0], /^login\.html\?voltar=/);
});

test('sem token guardado vai ao login na hora mesmo com marca válida', async () => {
  const { ida } = await rodar({ sessao: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) } });
  assert.equal(ida.length, 1);
  assert.match(ida[0], /^login\.html\?voltar=/);
});

test('com marca, a confirmação em segundo plano que reprova manda ao login e apaga a marca', async () => {
  const { ida, ctx } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, sessao: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) },
    confirmar: { sessao: { user: { id: 'u1' } }, status: 'bloqueado' } });
  assert.equal(ida.length, 1);
  assert.equal(ctx.sessionStorage.getItem(MARCA), null);
});

test('sessão expirada no Supabase (sem sessão) também tira a marca e vai ao login', async () => {
  const { ida, ctx } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, sessao: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) },
    confirmar: { sessao: null } });
  assert.equal(ida.length, 1);
  assert.equal(ctx.sessionStorage.getItem(MARCA), null);
});

test('confirmação aprovada grava a marca do usuário com validade de no máximo 8 h', async () => {
  const { raiz, ctx } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, confirmar: { sessao: { user: { id: 'u1' } }, status: 'aprovado' } });
  assert.equal(raiz.style.visibility, '');
  const m = JSON.parse(ctx.sessionStorage.getItem(MARCA));
  assert.equal(m.usuario, 'u1');
  assert.ok(m.ate > agora() + 7 * 3600000 && m.ate <= agora() + 8 * 3600000);
});

// 26/12 (dono: "no outro dia aparece a tela logando"): aba nova não tem a marca da aba; a do navegador (localStorage,
// até 7 dias, mesmo usuário do token) mostra a tela na hora e a conferência segue ao fundo.
test('aba nova com marca do navegador do mesmo usuário mostra na hora; outro usuário, vencida ou inflada não', async () => {
  const ok = await rodar({ local: { 'sb-abc-auth-token': token('u1'), [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 6 * 86400000 }) } });
  assert.ok(ok.visivelNaHora);
  for (const marca of [{ usuario: 'u2', ate: agora() + 60000 }, { usuario: 'u1', ate: agora() - 1 }, { usuario: 'u1', ate: agora() + 8 * 86400000 }]) {
    const { raiz } = await rodar({ local: { 'sb-abc-auth-token': token('u1'), [MARCA]: JSON.stringify(marca) } });
    assert.equal(raiz.style.visibility, 'hidden', JSON.stringify(marca));
  }
});

test('marca do navegador sem token guardado (depois do Sair) vai ao login na hora', async () => {
  const { ida } = await rodar({ local: { [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) } });
  assert.equal(ida.length, 1);
});

test('liberada pela marca do navegador e reprovada ao fundo: esconde, apaga as duas marcas e vai ao login', async () => {
  const { ida, ctx, raiz } = await rodar({ local: { 'sb-abc-auth-token': token('u1'), [MARCA]: JSON.stringify({ usuario: 'u1', ate: agora() + 60000 }) },
    confirmar: { sessao: { user: { id: 'u1' } }, status: 'bloqueado' } });
  assert.equal(ida.length, 1);
  assert.equal(raiz.style.visibility, 'hidden');
  assert.equal(ctx.localStorage.getItem(MARCA), null);
  assert.equal(ctx.sessionStorage.getItem(MARCA), null);
});

test('confirmação aprovada grava a marca do navegador com validade de no máximo 7 dias', async () => {
  const { ctx } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, confirmar: { sessao: { user: { id: 'u1' } }, status: 'aprovado' } });
  const m = JSON.parse(ctx.localStorage.getItem(MARCA));
  assert.equal(m.usuario, 'u1');
  assert.ok(m.ate > agora() + 6 * 86400000 && m.ate <= agora() + 7 * 86400000);
});

function cabecaFalsa() { const filhos = []; return { filhos, appendChild: (f) => filhos.push(f) }; }
function link(href) { const a = { atributos: { href }, getAttribute: (k) => a.atributos[k], setAttribute: (k, v) => { a.atributos[k] = v; } }; return a; }
const passar = (ouvintes, a) => ouvintes.pointerover({ target: { closest: () => a } });

test('na URL limpa, o link do menu passa a apontar para a URL limpa ao passar o mouse (pré-busca não aceita o 308)', async () => {
  const { ouvintes } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, head: cabecaFalsa(), pathname: '/painel' });
  for (const [de, para] of [['processos.html', 'processos'], ['painel.html#kanban', 'painel#kanban'], ['quadros.html?x=1', 'quadros?x=1'], ['index.html', 'index.html'], ['/sistema', '/sistema'], ['https://x.test/a.html', 'https://x.test/a.html']]) {
    const a = link(de); passar(ouvintes, a);
    assert.equal(a.atributos.href, para, de);
  }
  for (const t of ['pointerover', 'focusin', 'touchstart', 'click']) assert.equal(typeof ouvintes[t], 'function', t);
});

test('em página aberta por .html (host sem URL limpa) os links ficam como estão', async () => {
  const { ouvintes } = await rodar({ local: { 'sb-abc-auth-token': token('u1') }, head: cabecaFalsa(), pathname: '/painel.html' });
  assert.equal(ouvintes.pointerover, undefined);
});

// Revisão 24/11 (piscada): sem @view-transition (esmaecia a tela a cada clique) e sem prerender (lia o estado da tela
// anterior antes de ela gravar); fica só a pré-busca do HTML.
test('pré-conexão ao Supabase no <head>, sem transição de tela', async () => {
  const head = cabecaFalsa();
  await rodar({ local: { 'sb-abc-auth-token': token('u1') }, head });
  assert.ok(!head.filhos.some((f) => f.tag === 'style'));
  assert.doesNotMatch(fonteTrava, /prerender:/);
  assert.ok(head.filhos.some((f) => f.tag === 'link' && f.rel === 'preconnect' && f.href === 'https://x.supabase.co' && f.crossOrigin === 'anonymous'));
});

test('_headers: 308 do .html guardado 1 dia, estáticos com stale-while-revalidate e o portal continua no-store por último', () => {
  const h = fs.readFileSync(path.join(__dirname, '_headers'), 'utf8').replace(/\r/g, '');
  assert.match(h, /\n\/\*\.html\n {2}! Cache-Control\n {2}Cache-Control: public, max-age=86400\n/);
  const bloco = (ext) => ['', `/*.${ext}`, '  ! Cache-Control', '  Cache-Control: public, max-age=14400, stale-while-revalidate=604800', ''].join('\n');
  for (const ext of ['js', 'css', 'svg']) assert.ok(h.includes(bloco(ext)), ext);
  assert.ok(h.indexOf('\n/cliente*') > h.indexOf('\n/*.svg'), '/cliente* depois dos estáticos (o no-store dele vence)');
});

// 07/12 (dono: "clicar no menu tem de abrir na hora"): status do cadastro, plano e vínculos guardados entre telas.
// O que pode quebrar: guardado dizer "aprovado" com o servidor dizendo que não, valor de outra conta, recarga em laço.
const jwt = (sub) => `Bearer h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
const STATUS = 'https://x.supabase.co/rest/v1/clientes?select=status&id=eq.u1';
const PLANO = 'https://x.supabase.co/rest/v1/rpc/meu_plano';
function tela(sessao, servidor) {
  const idas = [], recargas = [], raiz = { style: { visibility: '' } };
  const ctx = {
    location: { pathname: '/painel', search: '', hash: '', replace: () => {}, reload: () => recargas.push(1) },
    localStorage: armazenamento({ 'sb-abc-auth-token': token('u1') }), sessionStorage: sessao,
    document: { documentElement: raiz, currentScript: { dataset: {} }, head: null, addEventListener: () => {}, createElement: (tag) => ({ tag }) },
    SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'y', Date, Response, Headers, atob, Promise, JSON,
    supabase: { createClient: () => ({ auth: { getSession: () => new Promise(() => {}) } }) },
    fetch: async (url, o = {}) => { idas.push(`${o.method || 'GET'} ${url}`); const r = servidor(url, o); return new Response(r.corpo, { status: r.status || 200, headers: { 'content-type': 'application/json' } }); },
    addEventListener: () => {},
  };
  ctx.window = ctx;
  vm.runInNewContext(fonteTrava, ctx);
  const pedir = (url, sub = 'u1', extra = {}) => ctx.fetch(url, { headers: { Authorization: jwt(sub) }, ...extra });
  return { ctx, idas, recargas, raiz, pedir };
}
const fundo = () => new Promise((r) => setTimeout(r, 5));
const chavesConta = (s) => [...s.mapa.keys()].filter((k) => k.startsWith('lp_conta:'));

test('guardado diz aprovado e o servidor diz que não: a tela seguinte apaga o guardado, se esconde e recarrega', async () => {
  const sessao = armazenamento();
  const a = tela(sessao, () => ({ corpo: '[{"status":"aprovado"}]' }));
  assert.deepEqual(await (await a.pedir(STATUS)).json(), [{ status: 'aprovado' }]);
  const b = tela(sessao, () => ({ corpo: '[{"status":"bloqueado"}]' }));
  assert.deepEqual(await (await b.pedir(STATUS)).json(), [{ status: 'aprovado' }], 'na hora, o guardado');
  await fundo();
  assert.equal(b.idas.length, 1, 'conferiu no servidor ao fundo');
  assert.equal(b.raiz.style.visibility, 'hidden');
  assert.equal(b.recargas.length, 1);
  assert.deepEqual(chavesConta(sessao), []);
  // Depois da recarga não há guardado: quem decide é o servidor.
  const c = tela(sessao, () => ({ corpo: '[{"status":"bloqueado"}]' }));
  assert.deepEqual(await (await c.pedir(STATUS)).json(), [{ status: 'bloqueado' }]);
});

test('guardado de uma conta nunca responde a outra, e sem token de usuário nada é guardado', async () => {
  const sessao = armazenamento();
  await tela(sessao, () => ({ corpo: '[{"status":"aprovado"}]' })).pedir(STATUS);
  const b = tela(sessao, () => ({ corpo: '[]' }));
  assert.deepEqual(await (await b.pedir(STATUS, 'u2')).json(), []);
  assert.equal(b.recargas.length, 0);
  const c = tela(armazenamento(), () => ({ corpo: '[]' }));
  await c.ctx.fetch(STATUS, { headers: { Authorization: 'Bearer sb_publishable_x' } });
  assert.deepEqual(chavesConta(c.ctx.sessionStorage), []);
});

test('uma ida por tela: pedidos iguais dividem a mesma, e a tela seguinte responde na hora sem recarregar se nada mudou', async () => {
  const sessao = armazenamento();
  const a = tela(sessao, () => ({ corpo: '[{"status":"aprovado"}]' }));
  const [r1, r2] = await Promise.all([a.pedir(STATUS), a.pedir(STATUS)]);
  assert.equal(await r1.text(), await r2.text());
  await a.pedir(STATUS);
  assert.equal(a.idas.length, 1);
  const b = tela(sessao, () => ({ corpo: '[{"status":"aprovado"}]' }));
  await b.pedir(STATUS); await b.pedir(STATUS);
  await fundo();
  assert.equal(b.idas.length, 1);
  assert.equal(b.recargas.length, 0);
  assert.equal(b.raiz.style.visibility === 'hidden' && b.recargas.length > 0, false);
});

test('plano: contagem de uso diferente não recarrega; perder acesso recarrega; gravação apaga o plano guardado', async () => {
  const sessao = armazenamento();
  const corpo = (bloqueado, n) => JSON.stringify({ nome: 'Empresa', bloqueado, uso: { processos: n } });
  const post = { method: 'POST', body: '{}' };
  await tela(sessao, () => ({ corpo: corpo(false, 1) })).pedir(PLANO, 'u1', post);
  const b = tela(sessao, () => ({ corpo: corpo(false, 2) }));
  assert.equal((await (await b.pedir(PLANO, 'u1', post)).json()).uso.processos, 1);
  await fundo();
  assert.equal(b.recargas.length, 0);
  const c = tela(sessao, () => ({ corpo: corpo(true, 2) }));
  assert.equal((await (await c.pedir(PLANO, 'u1', post)).json()).bloqueado, false);
  await fundo();
  assert.equal(c.recargas.length, 1);
  const d = tela(sessao, () => ({ corpo: corpo(false, 3) }));
  await d.pedir(PLANO, 'u1', post);
  assert.equal(chavesConta(sessao).length, 1);
  await d.pedir('/api/criar-processo', 'u1', post);
  assert.deepEqual(chavesConta(sessao), []);
});

test('token recusado ao fundo (aba parada) só apaga o guardado; duas mudanças seguidas desligam o atalho em vez de recarregar em laço', async () => {
  const sessao = armazenamento();
  await tela(sessao, () => ({ corpo: '[{"status":"aprovado"}]' })).pedir(STATUS);
  const b = tela(sessao, () => ({ status: 401, corpo: '{"code":"PGRST301"}' }));
  assert.equal((await b.pedir(STATUS)).status, 200);
  await fundo();
  assert.equal(b.recargas.length, 0);
  assert.deepEqual(chavesConta(sessao), []);
  let n = 0;
  const instavel = () => ({ corpo: `[{"status":"aprovado","x":${n++}}]` });
  for (let i = 0; i < 2; i++) { await tela(sessao, instavel).pedir(STATUS); const t = tela(sessao, instavel); await t.pedir(STATUS); await fundo(); assert.equal(t.recargas.length, 1); }
  const depois = tela(sessao, instavel);
  await depois.pedir(STATUS); await depois.pedir(STATUS);
  assert.equal(depois.idas.length, 2, 'em pausa: toda leitura vai ao servidor');
  assert.deepEqual(chavesConta(sessao), []);
});

test('fora das três leituras nada muda: outro select de clientes, contagem (Prefer) e gravações vão direto', async () => {
  const t = tela(armazenamento(), () => ({ corpo: '[]' }));
  const outro = 'https://x.supabase.co/rest/v1/clientes?select=status,boletim_filtro&id=eq.u1';
  await t.pedir(outro); await t.pedir(outro);
  await t.pedir(STATUS, 'u1', { headers: { Authorization: jwt('u1'), Prefer: 'count=exact' } });
  await t.pedir(STATUS, 'u1', { method: 'PATCH', body: '{}' });
  assert.equal(t.idas.length, 4);
  assert.deepEqual(chavesConta(t.ctx.sessionStorage), []);
});

// 28/12 (dono: "o voltar do Chrome vai aleatório"): no painel solto (destino do login) as seções do menu são botões com
// replaceState (sem entrada no histórico); o voltar saía do sistema. Fora da casca, o clique em seção ou link do menu
// entra na casca com replace (a tela solta não fica no histórico) e o botão da tela não chega a trocar a seção.
function rodarSolta() {
  const ida = [], ouvintes = {};
  const ctx = {
    location: { pathname: '/painel.html', search: '?edicao=1', hash: '#oportunidades', href: 'https://x.test/painel.html?edicao=1#oportunidades',
      origin: 'https://x.test', replace: (u) => ida.push(u), assign: () => { throw new Error('assign deixa a tela solta no histórico'); } },
    URL, document: { documentElement: { style: {} }, currentScript: { dataset: {} }, addEventListener: (t, f, cap) => { if (t === 'click' && cap === true) ouvintes.click = f; } },
  };
  ctx.window = ctx;
  vm.runInNewContext(fonteTrava.slice(fonteTrava.indexOf('/* Casca única (25/11, casca.js)')), ctx);
  return { ida, clicar: (alvo, isTrusted = true) => { const ev = { button: 0, isTrusted, target: { closest: () => alvo }, preventDefault() { ev.prevenido = true; }, stopImmediatePropagation() { ev.parado = true; } }; ouvintes.click(ev); return ev; } };
}
test('fora da casca, botão de seção do menu entra na casca com replace e não troca a seção da tela solta', () => {
  const { ida, clicar } = rodarSolta();
  const ev = clicar({ dataset: { alvo: 'boletim' }, hasAttribute: () => false });
  assert.deepEqual(ida, ['/app#/painel?edicao=1#boletim']);
  assert.ok(ev.prevenido && ev.parado);
});
test('fora da casca, link do menu para outra tela entra na casca com replace; link de fora segue', () => {
  const { ida, clicar } = rodarSolta();
  clicar({ href: 'https://x.test/processos.html?x=1', dataset: {}, hasAttribute: () => false });
  assert.deepEqual(ida, ['/app#/processos?x=1']);
  const ev = clicar({ href: 'https://www.hclicitacoes.com/', dataset: {}, hasAttribute: () => false });
  assert.equal(ev.prevenido, undefined);
  assert.equal(ida.length, 1);
});
test('fora da casca, .click() por código no botão de seção segue na tela solta (fluxos que preenchem e clicam)', () => {
  const { ida, clicar } = rodarSolta();
  const ev = clicar({ dataset: { alvo: 'mercado' }, hasAttribute: () => false }, false);
  assert.deepEqual(ida, []);
  assert.equal(ev.prevenido, undefined);
  assert.equal(ev.parado, undefined);
});

// 28/12 (varredura PC): na casca, o "Menu" do topo da tela segue a largura da JANELA (casca), não a do iframe.
// Janela larga (menu lateral fixo): classe ausente, o CSS esconde o botão. Janela estreita: classe presente, botão aparece.
function rodarNaCasca(larguraCelular) {
  const classes = new Set(), ouvintesMq = [];
  const mq = { matches: larguraCelular, addEventListener: (t, f) => { if (t === 'change') ouvintesMq.push(f); } };
  const raiz = { style: {}, classList: { add: (c) => classes.add(c), toggle: (c, v) => (v ? classes.add(c) : classes.delete(c)) } };
  const ctx = {
    location: { pathname: '/painel.html', search: '', hash: '', href: 'https://x.test/painel.html', origin: 'https://x.test' },
    URL, history: { pushState() {}, replaceState() {} },
    document: { documentElement: raiz, head: { appendChild() {} }, currentScript: { dataset: {} }, createElement: () => ({}), addEventListener() {} },
    addEventListener() {},
  };
  ctx.window = ctx;
  ctx.parent = { __casca: { urlMudou() {}, desviar() {}, dadosMudaram() {}, gaveta() {}, pronta() {}, empresaMudou() {}, irAoLogin() {} }, matchMedia: () => mq };
  vm.runInNewContext(fonteTrava.slice(fonteTrava.indexOf('/* Casca única (25/11, casca.js)')), ctx);
  return { classes, mudar: (v) => { mq.matches = v; ouvintesMq.forEach((f) => f()); } };
}
test('na casca, o botão Menu da tela segue a largura da janela da casca (não a do iframe)', () => {
  const larga = rodarNaCasca(false);
  assert.ok(larga.classes.has('lp-na-casca'));
  assert.ok(!larga.classes.has('lp-casca-celular'), 'janela larga: menu lateral fixo, o botão some');
  larga.mudar(true);
  assert.ok(larga.classes.has('lp-casca-celular'), 'janela estreitou: o botão volta a abrir a gaveta');
  assert.ok(rodarNaCasca(true).classes.has('lp-casca-celular'));
});
