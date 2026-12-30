/* global window, document, localStorage, scrollY -- usados só dentro de p.evaluate/addInitScript (rodam no navegador) */
// E2E 29/12 (dono): no Encontrar licitações (e no Boletim, mesmo modal), abrir o Resumo de um edital no meio da lista e
// fechar (clique fora, Esc, ✕ ou voltar do navegador) jogava a tela para o 1º edital. Causa: ao consumir a entrada do
// histórico do modal (voltar-fecha-modal.js), o Chrome restaurava a rolagem guardada da entrada de baixo.
// Não precisa do Supabase local: sessão e 40 editais fictícios vêm de um cliente Supabase falso; nada sai da máquina.
//   node ambiente-teste/e2e-resumo-rolagem.cjs            (Chrome instalado; NAVEGADOR=msedge para o Edge)
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright');

const RAIZ = path.resolve(__dirname, '..');
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };

// Cliente Supabase falso: sessão aprovada e editais fictícios em oportunidades_abertas; o resto responde vazio.
function supabaseFalso() {
  const hoje = new Date().toISOString().slice(0, 10);
  const fim = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const linhas = Array.from({ length: 40 }, (_, i) => ({ dado: { numeroControlePNCP: `11111111000111-1-0000${String(i).padStart(2, '0')}/2026`,
    objeto: `Aquisição fictícia de papel A4 lote ${i + 1}`, orgao: 'Prefeitura Fictícia', uf: 'AM', municipio: 'Manaus', publicacao: hoje,
    encerramento: fim, modalidade: 'Pregão Eletrônico', valorEstimado: 1000 * (i + 1), link: 'https://exemplo.invalid/' + i } }));
  const user = { id: '00000000-0000-0000-0000-000000000001', email: 'teste@exemplo.invalid', user_metadata: {} };
  const session = { access_token: 'ficticio', refresh_token: 'ficticio', expires_at: Math.floor(Date.now() / 1000) + 36000, user };
  function consulta(tabela) {
    let unico = false, cabeca = false, inicio = 0, contar = false;
    const responder = () => {
      let data = [];
      if (tabela === 'clientes') data = [{ id: user.id, status: 'aprovado', plano: 'empresa', nome: 'Teste', email: user.email, trial_ate: fim }];
      if (tabela === 'oportunidades_abertas') data = inicio > 0 ? [] : linhas;
      if (cabeca) data = null;
      if (unico) data = Array.isArray(data) ? (data[0] || null) : data;
      return { data, error: null, count: contar ? linhas.length : null, status: 200 };
    };
    const q = new Proxy(function () {}, { get(_, k) {
      if (k === 'then') return (ok, erro) => Promise.resolve(responder()).then(ok, erro);
      if (k === 'maybeSingle' || k === 'single') return () => { unico = true; return q; };
      if (k === 'range') return (a) => { inicio = a; return q; };
      if (k === 'select') return (_c, op) => { if (op && op.head) cabeca = true; if (op && op.count) contar = true; return q; };
      return () => q;
    } });
    return q;
  }
  const canal = new Proxy({}, { get: () => () => canal });
  try { localStorage.setItem('sb-teste-auth-token', JSON.stringify(session)); } catch (e) { /* sem armazenamento */ }
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session }, error: null }), getUser: async () => ({ data: { user }, error: null }),
      refreshSession: async () => ({ data: { session }, error: null }), signOut: async () => ({ error: null }),
      onAuthStateChange: (cb) => { setTimeout(() => cb('INITIAL_SESSION', session)); return { data: { subscription: { unsubscribe() {} } } }; } },
    from: consulta, rpc: () => consulta('rpc'), channel: () => canal, removeChannel() {}, removeAllChannels() {},
    storage: { from: () => new Proxy({}, { get: () => async () => ({ data: null, error: null }) }) },
    functions: { invoke: async () => ({ data: null, error: null }) },
  }) };
}

function servidor() {
  return http.createServer((req, res) => {
    let u = decodeURIComponent(req.url.split('?')[0]);
    if (!path.extname(u)) u += '.html';
    const f = path.join(RAIZ, path.normalize(u));
    if (!f.startsWith(RAIZ)) { res.statusCode = 403; return res.end(); }
    fs.readFile(f, (e, d) => { if (e) { res.statusCode = 404; return res.end(); } res.setHeader('content-type', TIPOS[path.extname(f)] || 'application/octet-stream'); res.end(d); });
  });
}

async function caso(navegador, base, modo, como) {
  const ctx = await navegador.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await ctx.addInitScript(supabaseFalso);
    // Só o site local; o resto (CDN, fontes, PNCP) responde vazio. Functions respondem {}.
    await ctx.route('**/*', (r) => {
      const url = r.request().url();
      if (!url.startsWith(base)) return r.fulfill({ status: 200, body: '' });
      if (url.includes('/.netlify/')) return r.fulfill({ contentType: 'application/json', body: '{}' });
      return r.continue();
    });
    const p = await ctx.newPage();
    await p.goto(modo === 'casca' ? `${base}/app#/painel#oportunidades` : `${base}/painel.html#oportunidades`);
    if (modo === 'casca') await p.waitForFunction(() => document.querySelector('iframe') !== null);
    const quadro = () => (modo === 'casca' ? p.frames().find((f) => new URL(f.url()).pathname === '/painel') : p.mainFrame());
    for (let i = 0; i < 50 && !quadro(); i++) await p.waitForTimeout(200);
    const fr = quadro();
    await fr.waitForSelector('#op-palavras', { state: 'visible', timeout: 20000 });
    await fr.fill('#op-palavras', 'papel');
    await fr.click('#op-buscar');
    const botoes = fr.locator('#op-resultado button.btn-ia-edital[title^="Resumo"]');
    await botoes.first().waitFor({ timeout: 20000 });
    const alvo = botoes.nth(Math.min(12, (await botoes.count()) - 1));
    await alvo.scrollIntoViewIfNeeded();
    await p.waitForTimeout(300);
    const antes = await fr.evaluate(() => scrollY);
    await alvo.click();
    await fr.waitForSelector('#modal-ia-fundo.aberto');
    await p.waitForTimeout(500);
    if (como === 'fora') await fr.evaluate(() => document.getElementById('modal-ia-fundo').click());
    else if (como === 'esc') await p.keyboard.press('Escape');
    else if (como === 'x') await fr.click('#modal-ia-fechar');
    else await p.goBack();
    await p.waitForTimeout(800);
    const depois = await fr.evaluate(() => ({ y: scrollY, aberto: document.getElementById('modal-ia-fundo').classList.contains('aberto'),
      foco: document.activeElement && document.activeElement.matches('button.btn-ia-edital[title^="Resumo"]') }));
    const ok = antes > 1000 && depois.y === antes && !depois.aberto && depois.foco;
    console.log(`${ok ? 'OK  ' : 'FALHOU'} ${modo} fechar por ${como}: rolagem ${antes} -> ${depois.y}, modal ${depois.aberto ? 'aberto' : 'fechado'}, foco no Resumo ${depois.foco}`);
    return ok;
  } finally { await ctx.close(); }
}

(async () => {
  const srv = servidor().listen(0, '127.0.0.1');
  await new Promise((ok) => srv.once('listening', ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const navegador = await chromium.launch({ channel: process.env.NAVEGADOR || 'chrome' });
  let falhas = 0;
  try {
    for (const modo of ['painel', 'casca']) for (const como of ['fora', 'esc', 'x', 'voltar']) if (!(await caso(navegador, base, modo, como))) falhas++;
  } finally { await navegador.close(); srv.close(); }
  process.exitCode = falhas ? 1 : 0;
})();
