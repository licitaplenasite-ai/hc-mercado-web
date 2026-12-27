/* global CustomEvent, document, localStorage, sessionStorage, window */
// Smoke da tela "Minha empresa" (26/12) com Supabase e /api simulados por rota do Playwright (sem banco local).
// Sirva a raiz do site em 127.0.0.1:8897 (ex.: python -m http.server 8897 --bind 127.0.0.1) e rode:
//   SITE=http://127.0.0.1:8897 PRINTS=<pasta> node ambiente-teste/e2e-minha-empresa-simulado.cjs
// Os dados de licitação são EXEMPLO (marcados no nome do órgão); prova que a tela usa só o CNPJ da empresa ativa.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/harre/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const SITE = process.env.SITE || 'http://127.0.0.1:8897';
const PRINTS = process.env.PRINTS || 'C:/Users/harre/Desktop/LICITAPLENA/licitaplena/_historico/minha-empresa-20261226';
fs.mkdirSync(PRINTS, { recursive: true });
const U = '11111111-1111-4111-8111-111111111111', ORG = 'aaaaaaaa-0000-4000-8000-000000000001', EMP = 'aaaaaaaa-0000-4000-8000-000000000002';
const CNPJ = '11222333000181';
let empresa = { id: EMP, razao_social: 'Papelaria Exemplo LTDA', cnpj: '11.222.333/0001-81' };
const EMP2 = 'aaaaaaaa-0000-4000-8000-000000000003';
const outraEmpresa = { id: EMP2, razao_social: 'Mercearia Exemplo Nova LTDA', cnpj: '33.000.167/0001-01' };
const cnpjsPedidos = new Set();
let segurarParticipacoes = null; // promessa que atrasa a resposta, para trocar a empresa no meio da carga
const base = { uf: 'AM', modalidade: 'Pregão - Eletrônico' };
const linhas = [
  { ...base, id_compra: 'EX1', numero_item: 1, orgao_nome: 'EXEMPLO — Prefeitura de Manaus', descricao: 'PAPEL A4, 75 g/m²', ordem_classificacao: 1, valor_homologado: 24.9, quantidade_homologada: 400, valor_estimado: 28, data_resultado: '2026-03-10' },
  { ...base, id_compra: 'EX1', numero_item: 2, orgao_nome: 'EXEMPLO — Prefeitura de Manaus', descricao: 'CANETA ESFEROGRÁFICA AZUL', classificacao: 2, valor_lance: 1.3, vencedor_valor: 1.1, vencedor_nome: 'EXEMPLO CONCORRENTE LTDA', quantidade: 1000, data_resultado: '2026-03-10' },
  { ...base, id_compra: 'EX2', numero_item: 1, orgao_nome: 'EXEMPLO — Tribunal Regional Eleitoral do Amazonas', descricao: 'PAPEL A4, 75 g/m²', ordem_classificacao: 1, valor_homologado: 25.5, quantidade_homologada: 300, valor_estimado: 29, data_resultado: '2026-06-02' },
  { uf: 'PA', modalidade: 'Dispensa', id_compra: 'EX3', numero_item: 4, orgao_nome: 'EXEMPLO — Universidade Federal do Pará', descricao: 'GRAMPEADOR DE MESA 26/6', ordem_classificacao: 1, valor_homologado: 32, quantidade_homologada: 40, valor_estimado: 35, data_resultado: '2026-09-15' },
];
const contratos = [{ numero_controle_pncp: 'EX-CT-1', numero: '12/2026', objeto: 'EXEMPLO — Fornecimento de papel A4', orgao_nome: 'EXEMPLO — Prefeitura de Manaus', uf: 'AM', data_assinatura: '2026-03-20', vigencia_inicio: '2026-03-20', vigencia_fim: '2027-03-19', valor_global: 9960 }];
const res = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(body) });
const falhas = [];
const passo = async (nome, fn) => {
  try { await fn(); console.log('OK  ', nome); } catch (e) {
    falhas.push(nome); console.log('FALHA', nome, '-', e.message.split('\n')[0]);
    if (process.env.DEPURAR) console.log('[tela]', await p.innerHTML('#minha-empresa').catch(() => '?'));
  }
};
let p;
const exigir = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const nav = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await nav.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(([u]) => {
    localStorage.setItem('sb-lsqjamqvmrcyrvowndiu-auth-token', JSON.stringify({ access_token: 'T', refresh_token: 'R', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u, email: 'teste@exemplo.test' } }));
    sessionStorage.setItem('lp_trava_aprovado', JSON.stringify({ usuario: u, ate: Date.now() + 3600000 }));
  }, [U]);
  await ctx.route('https://brasilapi.com.br/**', (route) => route.fulfill({ status: 404, body: '' }));
  await ctx.route('https://lsqjamqvmrcyrvowndiu.supabase.co/**', async (route) => {
    const r = route.request(), u = new URL(r.url()), m = r.method();
    if (m === 'OPTIONS') return res(route, 200, {});
    const objeto = /vnd\.pgrst\.object/.test(r.headers().accept || '');
    if (u.pathname === '/auth/v1/user') return res(route, 200, { id: U, email: 'teste@exemplo.test' });
    if (u.pathname === '/rest/v1/rpc/bootstrap_operacao') return res(route, 200, ORG);
    if (u.pathname === '/rest/v1/clientes') return res(route, 200, objeto ? { id: U, status: 'aprovado', plano: 'empresa' } : [{ id: U, status: 'aprovado', plano: 'empresa' }]);
    if (u.pathname === '/rest/v1/operacao_empresas') return res(route, 200, empresa ? [empresa, ...(empresa.cnpj ? [outraEmpresa] : [])] : []);
    if (u.pathname === '/rest/v1/rpc/analise_cnpj_participacoes') { cnpjsPedidos.add(JSON.parse(r.postData() || '{}').p_cnpj); if (segurarParticipacoes) await segurarParticipacoes; return res(route, 200, linhas); }
    if (u.pathname === '/rest/v1/historico_contratos_fornecedor') { cnpjsPedidos.add(String(u.searchParams.get('fornecedor_ni')).replace(/^eq\./, '')); return res(route, 200, contratos); }
    return res(route, 200, objeto ? {} : []);
  });
  await ctx.route(SITE + '/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/analise-cnpj') return res(route, 200, { ok: true });
    if (u.pathname === '/api/sancoes-cnpj') return res(route, 200, { cnpj: CNPJ, sancoes: [], hoje: '2026-12-26' });
    if (u.pathname === '/api/despesas-fornecedor') return res(route, 200, { erro: 'indisponível agora' });
    return res(route, 200, {});
  });
  p = await ctx.newPage();
  const errosConsole = [];
  p.on('pageerror', (e) => falhas.push('erro de página: ' + e.message));
  p.on('console', (c) => { if (c.type() === 'error') errosConsole.push(c.text()); });
  if (process.env.DEPURAR) { p.on('requestfailed', (r) => console.log('[falhou]', r.url())); p.on('pageerror', (e) => console.log('[erro]', e.stack)); }

  const abrir = async () => {
    await p.goto(`${SITE}/painel.html`);
    await p.click('nav button[data-alvo="minha-empresa"]');
  };
  const imprimir = async (nome) => {
    for (const largura of [1440, 390]) {
      await p.setViewportSize({ width: largura, height: largura === 390 ? 844 : 900 });
      await p.waitForTimeout(400);
      exigir(!(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)), `rolagem horizontal em ${largura}px`);
      await p.screenshot({ path: path.join(PRINTS, `${nome}-${largura}.png`), fullPage: largura === 1440 ? false : true });
    }
    await p.setViewportSize({ width: 1440, height: 900 });
  };

  await passo('com CNPJ: abre direto o histórico da empresa ativa (sem digitar nada)', async () => {
    await abrir();
    await p.locator('#me-resultado .acn-onde-atua').waitFor({ timeout: 30000 });
    const topo = await p.textContent('#me-topo');
    exigir(/Papelaria Exemplo LTDA/.test(topo) && /11\.222\.333\/0001-81/.test(topo), 'faixa da empresa: ' + topo);
    const texto = await p.innerText('#me-resultado');
    for (const t of ['Desempenho em licitações', 'Contratos com o governo', 'Onde atua', 'EXEMPLO — Prefeitura de Manaus']) exigir(texto.includes(t), `faltou "${t}"`);
    exigir(cnpjsPedidos.size === 1 && cnpjsPedidos.has(CNPJ), 'CNPJs consultados: ' + [...cnpjsPedidos]);
    exigir(!(await p.locator('#minha-empresa input').count()), 'tela não deve ter campo para digitar outro CNPJ');
    await imprimir('01-historico');
  });
  await passo('Atualizar histórico monta de novo sem erro', async () => {
    await p.click('#me-atualizar');
    await p.locator('#me-resultado .acn-onde-atua').waitFor({ timeout: 30000 });
  });
  await passo('trocar a empresa no meio da carga: fica o histórico da empresa nova', async () => {
    let soltar;
    segurarParticipacoes = new Promise((r) => { soltar = r; });
    await p.click('#me-atualizar');
    await p.locator('#me-resultado .carregando').waitFor({ timeout: 15000 });
    // Mesma troca que o seletor do topo faz: grava a empresa ativa e avisa as telas.
    await p.evaluate((id) => { localStorage.setItem('licitaplena_empresa_operacional_id', id); window.dispatchEvent(new CustomEvent('lp:empresa-ativa', { detail: { empresaId: id } })); }, EMP2);
    segurarParticipacoes = null;
    soltar();
    await p.waitForFunction(() => /Mercearia Exemplo Nova LTDA/.test(document.getElementById('me-topo').textContent), null, { timeout: 30000 });
    await p.locator('#me-resultado .acn-onde-atua').waitFor({ timeout: 30000 });
    exigir(cnpjsPedidos.has('33000167000101'), 'não consultou o CNPJ novo: ' + [...cnpjsPedidos]);
    exigir(/33\.000\.167\/0001-01/.test(await p.textContent('#me-topo')), 'faixa ainda com o CNPJ antigo');
  });
  await passo('sem CNPJ: estado vazio com link para cadastrar', async () => {
    empresa = { id: EMP, razao_social: 'Papelaria Exemplo LTDA', cnpj: null };
    await abrir();
    await p.locator('#me-resultado .me-vazio').waitFor({ timeout: 15000 });
    exigir(await p.getAttribute('#me-resultado .me-vazio-link', 'href') === 'operacao.html', 'link para operacao.html');
    exigir(await p.isHidden('#me-topo'), 'faixa da empresa deveria sumir');
    await imprimir('02-sem-cnpj');
  });
  await passo('conta sem empresa: convite para cadastrar a empresa', async () => {
    empresa = null;
    await abrir();
    await p.locator('#me-resultado .me-vazio').waitFor({ timeout: 15000 });
    exigir(/Cadastrar minha empresa/.test(await p.textContent('#me-resultado')), 'texto do convite');
  });
  const relevantes = errosConsole.filter((t) => !/favicon|Failed to load resource/i.test(t));
  console.log('erros de console:', relevantes.length ? relevantes : 'nenhum');
  await nav.close();
  if (falhas.length) { console.log('FALHAS:', falhas); process.exit(1); }
})();
