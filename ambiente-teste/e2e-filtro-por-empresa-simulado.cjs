/* global document, Event, localStorage, sessionStorage, window */
// Encontrar Licitações: cada empresa guarda o seu último filtro (27/12, dono: "troquei da HCM para a Haiku e o filtro
// continuou o mesmo"). Supabase e /api simulados por rota do Playwright (sem banco local), duas empresas na conta.
// Sirva a raiz do site em 127.0.0.1:8898 (ex.: python -m http.server 8898 --bind 127.0.0.1) e rode:
//   SITE=http://127.0.0.1:8898 PRINTS=<pasta> node ambiente-teste/e2e-filtro-por-empresa-simulado.cjs
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/harre/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const SITE = process.env.SITE || 'http://127.0.0.1:8898';
const PRINTS = process.env.PRINTS || path.join(__dirname, '..', '_historico', 'filtro-por-empresa-20261227');
fs.mkdirSync(PRINTS, { recursive: true });
const U = '11111111-1111-4111-8111-111111111111', ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const HCM = 'aaaaaaaa-0000-4000-8000-000000000002', HAIKU = 'aaaaaaaa-0000-4000-8000-000000000003';
const empresas = [{ id: HCM, razao_social: 'HCM Exemplo LTDA', cnpj: '11.222.333/0001-81' }, { id: HAIKU, razao_social: 'Haiku Exemplo LTDA', cnpj: '33.000.167/0001-01' }];
const res = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(body) });
const falhas = [];
const exigir = (c, m) => { if (!c) throw new Error(m); };
const passo = async (nome, fn) => { try { const extra = await fn(); console.log('OK  ', nome, extra ? `(${extra})` : ''); } catch (e) { falhas.push(nome); console.log('FALHA', nome, '-', e.message.split('\n')[0]); } };
const buscas = []; // termos consultados no PNCP simulado, em ordem

async function rodar(nav, largura) {
  const ctx = await nav.newContext({ viewport: { width: largura, height: largura < 900 ? 844 : 900 } });
  await ctx.addInitScript(([u, hcm]) => {
    localStorage.setItem('sb-lsqjamqvmrcyrvowndiu-auth-token', JSON.stringify({ access_token: 'T', refresh_token: 'R', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u, email: 'teste@exemplo.test' } }));
    sessionStorage.setItem('lp_trava_aprovado', JSON.stringify({ usuario: u, ate: Date.now() + 3600000 }));
    if (!localStorage.getItem('licitaplena_empresa_operacional_id')) localStorage.setItem('licitaplena_empresa_operacional_id', hcm);
  }, [U, HCM]);
  await ctx.route('https://brasilapi.com.br/**', (route) => route.fulfill({ status: 404, body: '' }));
  await ctx.route('https://lsqjamqvmrcyrvowndiu.supabase.co/**', async (route) => {
    const r = route.request(), u = new URL(r.url());
    if (r.method() === 'OPTIONS') return res(route, 200, {});
    const objeto = /vnd\.pgrst\.object/.test(r.headers().accept || '');
    if (u.pathname === '/auth/v1/user') return res(route, 200, { id: U, email: 'teste@exemplo.test' });
    if (u.pathname === '/rest/v1/rpc/bootstrap_operacao') return res(route, 200, ORG);
    if (u.pathname === '/rest/v1/clientes') { const c = { id: U, status: 'aprovado', plano: 'empresa', estados_interesse: ['AM'] }; return res(route, 200, objeto ? c : [c]); }
    if (u.pathname === '/rest/v1/operacao_empresas') return res(route, 200, empresas);
    return res(route, 200, objeto ? {} : []);
  });
  await ctx.route(SITE + '/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/pncp-proxy') {
      const alvo = new URL(u.searchParams.get('url'));
      const q = alvo.searchParams.get('q') || '';
      const ufs = (alvo.searchParams.get('ufs') || 'AM').split(',');
      buscas.push(q);
      const items = ufs.map((uf, i) => ({ numero_controle_pncp: `04312239000141-1-000${i}${q.length}/2026`, description: `Aquisição de ${q} (exemplo)`, title: q, uf, municipio_nome: 'Exemplo',
        orgao_nome: 'EXEMPLO — Prefeitura', data_fim_vigencia: '2027-03-10T17:00:00', data_publicacao_pncp: '2026-12-20T10:00:00', modalidade_licitacao_nome: 'Pregão - Eletrônico' }));
      return res(route, 200, { items, total: items.length });
    }
    return res(route, 200, {});
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => falhas.push(`erro de página (${largura}): ${e.message}`));
  const abrirEncontrar = async () => {
    await p.locator('nav button[data-alvo="oportunidades"]').dispatchEvent('click');
    await p.waitForSelector('#op-palavras', { state: 'attached' });
  };
  // No celular os campos ficam na gaveta: preenche pelo DOM, como o formulário faria, e busca pelo botão.
  const preencherEBuscar = async (palavras, uf) => {
    await p.evaluate(([pal, u]) => {
      document.getElementById('op-palavras').value = pal;
      const sel = document.getElementById('op-uf');
      for (const o of sel.options) o.selected = o.value === u;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, [palavras, uf]);
    await p.evaluate(() => document.getElementById('op-buscar').click());
    await p.waitForFunction((pal) => [...document.querySelectorAll('#op-resultado .boletim-card')].some((c) => c.textContent.includes(pal)), palavras, { timeout: 20000 });
  };
  const trocarPara = async (id) => {
    await p.waitForFunction(() => !document.getElementById('op-empresa').disabled, null, { timeout: 20000 });
    await p.selectOption('#op-empresa', id);
  };
  const tela = () => p.evaluate(() => ({ palavras: document.getElementById('op-palavras').value, ufs: [...document.getElementById('op-uf').selectedOptions].map((o) => o.value).join(',') }));
  const cartoesCom = (t) => p.evaluate((x) => [...document.querySelectorAll('#op-resultado .boletim-card')].filter((c) => c.textContent.includes(x)).length, t);

  await p.goto(`${SITE}/painel.html`);
  await abrirEncontrar();
  await passo(`${largura}px: HCM busca "material de limpeza" em AM`, async () => {
    await preencherEBuscar('material de limpeza', 'AM');
  });
  await passo(`${largura}px: troca para a Haiku: começa sem o filtro da HCM (UF do cadastro), busca "notebook" em SP`, async () => {
    await trocarPara(HAIKU);
    await p.waitForFunction(() => document.getElementById('op-palavras').value === '', null, { timeout: 10000 });
    const t = await tela();
    exigir(t.palavras === '' && t.ufs === 'AM', 'Haiku abriu com ' + JSON.stringify(t));
    exigir(!(await cartoesCom('material de limpeza')), 'ficou na tela resultado da HCM');
    await preencherEBuscar('notebook', 'SP');
  });
  await passo(`${largura}px: volta para a HCM: "material de limpeza" e AM, com uma busca só`, async () => {
    const antes = buscas.length;
    await trocarPara(HCM);
    await p.waitForFunction(() => [...document.querySelectorAll('#op-resultado .boletim-card')].some((c) => c.textContent.includes('material de limpeza')), null, { timeout: 20000 });
    await p.waitForTimeout(800);
    const t = await tela();
    exigir(t.palavras === 'material de limpeza' && t.ufs === 'AM', 'HCM voltou com ' + JSON.stringify(t));
    exigir(!(await cartoesCom('notebook')), 'ficou na tela resultado da Haiku');
    const novas = buscas.slice(antes);
    exigir(novas.length <= 1 && novas.every((q) => q === 'material de limpeza'), 'buscas na troca: ' + JSON.stringify(novas));
    await p.screenshot({ path: path.join(PRINTS, `hcm-volta-${largura}.png`) });
    return `buscas na troca: ${novas.length} (a lista guardada aparece na hora)`;
  });
  await passo(`${largura}px: recarregar a página mantém a HCM com o filtro dela`, async () => {
    await p.reload();
    await abrirEncontrar();
    await p.waitForFunction(() => document.getElementById('op-palavras').value === 'material de limpeza', null, { timeout: 20000 });
    const t = await tela();
    exigir(t.ufs === 'AM', 'UF depois de recarregar: ' + t.ufs);
  });
  await passo(`${largura}px: depois de recarregar, a Haiku continua com "notebook" e SP`, async () => {
    await trocarPara(HAIKU);
    await p.waitForFunction(() => document.getElementById('op-palavras').value === 'notebook', null, { timeout: 20000 });
    const t = await tela();
    exigir(t.ufs === 'SP', 'UF da Haiku: ' + t.ufs);
    await p.waitForFunction(() => [...document.querySelectorAll('#op-resultado .boletim-card')].some((c) => c.textContent.includes('notebook')), null, { timeout: 20000 });
    exigir(!(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), 'rolagem horizontal');
    await p.screenshot({ path: path.join(PRINTS, `haiku-recarregado-${largura}.png`) });
  });
  await passo(`${largura}px: "Para qual empresa" no cartão troca a empresa sem apagar a lista nem o cartão aberto`, async () => {
    const card = p.locator('#op-resultado .boletim-card').first();
    await card.locator('.btn-acompanhar').click();
    const seletor = card.locator('.seletor-empresa-cartao');
    await seletor.waitFor({ state: 'visible', timeout: 10000 });
    await p.waitForFunction(() => !document.querySelector('#op-resultado .seletor-empresa-cartao').disabled, null, { timeout: 20000 });
    const antes = buscas.length;
    await seletor.selectOption(HCM);
    await p.waitForTimeout(1500);
    exigir(await card.isVisible() && await seletor.isVisible(), 'o cartão ou o seletor sumiu da tela');
    exigir(await cartoesCom('notebook') > 0, 'a lista foi apagada');
    exigir((await tela()).palavras === 'notebook', 'o formulário mudou: ' + (await tela()).palavras);
    exigir(buscas.length === antes, 'buscou de novo: ' + JSON.stringify(buscas.slice(antes)));
    exigir(await p.evaluate(() => localStorage.getItem('licitaplena_empresa_operacional_id')) === HCM, 'a empresa ativa não mudou');
  });
  await ctx.close();
}

(async () => {
  const nav = await chromium.launch({ channel: 'msedge', headless: true });
  for (const largura of [1440, 390]) await rodar(nav, largura);
  await nav.close();
  if (falhas.length) { console.log('FALHAS:', falhas); process.exit(1); }
  console.log('tudo verde');
})();
