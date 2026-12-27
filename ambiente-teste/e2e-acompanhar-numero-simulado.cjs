/* global document, localStorage, sessionStorage, window */
// Pedido do dono (27/12): fechou cliente novo, acha o edital só com UASG (ou cidade) + número do pregão no Encontrar
// Licitações e põe no Hoje da empresa escolhida (HCM ou o cliente), sem duplicar. Supabase e /api simulados por rota
// do Playwright (sem banco local). Sirva a pasta em 127.0.0.1:8899 (python -m http.server 8899 --bind 127.0.0.1).
//   SITE=http://127.0.0.1:8899 node ambiente-teste/e2e-acompanhar-numero-simulado.cjs
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/harre/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const SITE = process.env.SITE || 'http://127.0.0.1:8899';
const PRINTS = process.env.PRINTS || 'C:/Users/harre/Desktop/LICITAPLENA/_historico/prints-acompanhar-numero';
require('node:fs').mkdirSync(PRINTS, { recursive: true });
const U = '11111111-1111-4111-8111-111111111111', ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const HCM = 'aaaaaaaa-0000-4000-8000-0000000000a1', CLIENTE = 'aaaaaaaa-0000-4000-8000-0000000000b2';
const ID = '04011805000191-1-000067/2026', ID_FEDERAL = '00394544000185-1-001345/2026';
// Itens no formato da busca do PNCP (api/search), como vieram da consulta real de 27/12.
const item = (o) => ({ title: 'Edital', description: 'Objeto', orgao_nome: 'MUNICIPIO DE TABATINGA', municipio_nome: 'Tabatinga', uf: 'AM', data_fim_vigencia: '2027-01-20T09:00', data_publicacao_pncp: '2026-12-10T10:00', modalidade_licitacao_nome: 'Pregão - Eletrônico', esfera_id: 'M', ...o });
const TABATINGA = item({ numero: '026', ano: '2026', unidade_codigo: '2649', numero_controle_pncp: ID, description: '[LICITANET] Aquisição de gêneros alimentícios para a merenda escolar de Tabatinga/AM' });
const JUARA = item({ numero: '026', ano: '2026', unidade_codigo: '01', orgao_nome: 'MUNICIPIO DE JUARA', municipio_nome: 'Juara', uf: 'MT', numero_controle_pncp: '15072663000199-1-000107/2026' });
const OUTRO_TABATINGA = item({ numero: '25', ano: '2026', unidade_codigo: '2649', numero_controle_pncp: '04011805000191-1-000063/2026' });
const FEDERAL = item({ numero: '90005', ano: '2026', unidade_codigo: '257025', orgao_nome: 'MINISTERIO DA SAUDE', esfera_id: 'F', numero_controle_pncp: ID_FEDERAL, description: 'Aquisição de medicamentos para o DSEI Alto Rio Solimões' });
// Banco simulado: processos por empresa. HCM já tem este edital ARQUIVADO (some do Hoje): reacompanhar não cria outro.
const processos = [{ id: 'aaaaaaaa-0000-4000-8000-0000000000c3', organizacao_id: ORG, empresa_id: HCM, origem_externa_id: ID, objeto: 'Merenda Tabatinga', status: 'arquivado', decisao: 'em_analise', observacoes: '' }];
const gravados = [];
const res = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }, body: body === null ? '' : JSON.stringify(body) });
const falhas = [];
const passo = async (nome, fn) => { try { await fn(); console.log('OK   ', nome); } catch (e) { falhas.push(nome); console.log('FALHA', nome, '-', e.message.split('\n')[0]); } };
const exigir = (c, m) => { if (!c) throw new Error(m); };
const eq = (u, campo) => (u.searchParams.get(campo) || '').replace(/^eq\./, '');

(async () => {
  const nav = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await nav.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(([u, emp]) => {
    localStorage.setItem('sb-lsqjamqvmrcyrvowndiu-auth-token', JSON.stringify({ access_token: 'T', refresh_token: 'R', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u, email: 'teste@exemplo.test' } }));
    sessionStorage.setItem('lp_trava_aprovado', JSON.stringify({ usuario: u, ate: Date.now() + 3600000 }));
    if (!localStorage.getItem('licitaplena_empresa_operacional_id')) localStorage.setItem('licitaplena_empresa_operacional_id', emp);
  }, [U, HCM]);
  await ctx.route('https://lsqjamqvmrcyrvowndiu.supabase.co/**', async (route) => {
    const r = route.request(), u = new URL(r.url()), m = r.method();
    if (m === 'OPTIONS') return res(route, 200, {});
    const objeto = /vnd\.pgrst\.object/.test(r.headers().accept || '');
    const um = (x) => res(route, 200, objeto ? x : [x]);
    if (u.pathname === '/auth/v1/user') return res(route, 200, { id: U, email: 'teste@exemplo.test' });
    if (u.pathname === '/rest/v1/rpc/bootstrap_operacao') return res(route, 200, ORG);
    if (u.pathname === '/rest/v1/rpc/meu_plano') return res(route, 200, { nome: 'Assessoria', max_cnpjs: 3 });
    if (u.pathname === '/rest/v1/clientes') return um({ id: U, status: 'aprovado', plano: 'assessoria', nome: 'Teste' });
    if (u.pathname === '/rest/v1/operacao_empresas') return res(route, 200, [{ id: CLIENTE, razao_social: 'Cliente Novo Comércio LTDA', cnpj: '00000000000191' }, { id: HCM, razao_social: 'HCM LTDA', cnpj: '00000000000272' }]);
    if (u.pathname === '/rest/v1/operacao_processos') {
      if (m === 'POST') {
        const linha = { id: 'aaaaaaaa-0000-4000-8000-0000000000d' + gravados.length, ...JSON.parse(r.postData()) };
        processos.push(linha); gravados.push({ m, linha });
        return um(linha);
      }
      if (m === 'PATCH') {
        const id = eq(u, 'id'), mudanca = JSON.parse(r.postData());
        const p = processos.find((x) => x.id === id); if (p) Object.assign(p, mudanca);
        gravados.push({ m, id, mudanca });
        return res(route, 204, null);
      }
      const lista = processos.filter((p) => (!eq(u, 'empresa_id') || p.empresa_id === eq(u, 'empresa_id')) && (!eq(u, 'origem_externa_id') || p.origem_externa_id === eq(u, 'origem_externa_id')) && (!eq(u, 'id') || p.id === eq(u, 'id')));
      if (objeto) return lista.length ? res(route, 200, lista[0]) : res(route, 406, { code: 'PGRST116', details: 'The result contains 0 rows', message: 'JSON object requested, multiple (or no) rows returned' });
      return res(route, 200, lista);
    }
    return res(route, 200, objeto ? {} : []);
  });
  const buscas = [];
  await ctx.route(SITE + '/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/pncp-proxy') {
      const alvo = new URL(u.searchParams.get('url'));
      const q = (alvo.searchParams.get('q') || '').toLowerCase();
      buscas.push(q);
      // Como a API real: só número ou só código curto volta vazio; "UASG número" e "número cidade" acham.
      const items = /^\d+(\/\d{4})?$/.test(q) ? null
        : q.includes('257025') ? [FEDERAL]
        : q.includes('tabatinga') ? [OUTRO_TABATINGA, TABATINGA, JUARA] : [];
      return items === null ? route.fulfill({ status: 200, body: '' }) : res(route, 200, { items, total: items.length });
    }
    return res(route, 200, {});
  });
  const p = await ctx.newPage();
  const erros = [];
  p.on('pageerror', (e) => erros.push('erro de página: ' + e.message));
  if (process.env.DEPURAR) p.on('console', (c) => console.log('[console]', c.text()));
  p.on('dialog', (d) => d.accept());
  const print = (n) => p.screenshot({ path: path.join(PRINTS, n), fullPage: false });
  const cartao = (id) => p.locator(`#op-resultado .boletim-card[data-id="${id}"]`).first();
  const prontoParaAcompanhar = (id) => p.waitForFunction((i) => document.querySelector(`#op-resultado .boletim-card[data-id="${i}"] .select-status-licitacao:not([disabled])`), id, { timeout: 20000 });

  try {
    await passo('busca livre "Tabatinga 026/2026" nas palavras-chave acha só o pregão 026/2026 de Tabatinga', async () => {
      await p.goto(SITE + '/painel.html#oportunidades');
      await p.locator('#op-palavras').waitFor({ state: 'visible', timeout: 30000 });
      await p.fill('#op-palavras', 'Tabatinga 026/2026');
      await p.click('#op-buscar');
      await cartao(ID).waitFor({ timeout: 20000 });
      exigir(await p.locator('#op-resultado .boletim-card').count() === 1, 'esperava 1 cartão (Juara e o 25/2026 ficam fora)');
      exigir(await p.locator('#op-numero').evaluate((d) => d.open), '"Já tenho o número" deveria abrir com os campos preenchidos');
      exigir(await p.inputValue('#op-numero-uasg') === 'tabatinga' && await p.inputValue('#op-numero-num') === '026/2026', 'campos não preenchidos');
      exigir(/Acompanhar/.test(await p.textContent('#op-numero-status')), await p.textContent('#op-numero-status'));
      await print('01-tabatinga-1440.png');
    });
    await passo('sem achado pelo número, cai na busca comum sem "Não achamos"; período e lei nem tentam o número', async () => {
      for (const texto of ['Juarez 999/2026', 'material escolar 2024/2025', 'lei 14133/2021']) {
        buscas.length = 0;
        await p.fill('#op-palavras', texto);
        await p.click('#op-buscar');
        await p.locator('#op-resultado .aviso').filter({ hasText: /Nenhuma oportunidade/ }).waitFor({ timeout: 20000 });
        exigir(!/Não achamos/.test(await p.textContent('#op-numero-status')), texto + ': mostrou "Não achamos" na busca livre');
        exigir(buscas.includes(texto.toLowerCase()), texto + ': busca comum não rodou: ' + buscas.join(' | '));
        if (texto !== 'Juarez 999/2026') exigir(buscas.length === 1, texto + ': tentou a busca pelo número: ' + buscas.join(' | '));
      }
    });
    await passo('UASG federal + pregão pelos campos acha o edital (a busca só pelo número volta vazia e é pulada)', async () => {
      buscas.length = 0;
      await p.fill('#op-numero-uasg', '257025'); await p.fill('#op-numero-num', '90005/2026');
      await p.click('#op-numero-buscar');
      await cartao(ID_FEDERAL).waitFor({ timeout: 20000 });
      exigir(buscas[0] === '257025 90005/2026', 'primeira busca deveria ser "UASG número": ' + buscas.join(' | '));
      exigir(/compra=25702505900052026$/.test(await p.locator('#op-resultado .aviso a').getAttribute('href')), 'link do Compras.gov');
    });
    await passo('"Acompanhar" pergunta para qual empresa e oferece "+ Cadastrar empresa"', async () => {
      await p.fill('#op-palavras', 'tabatinga 026/2026');
      await p.click('#op-buscar');
      await cartao(ID).waitFor({ timeout: 20000 });
      await prontoParaAcompanhar(ID);
      await cartao(ID).locator('.btn-acompanhar').click();
      const empresa = cartao(ID).locator('.boletim-campo-empresa');
      exigir(await empresa.isVisible(), 'escolha de empresa não apareceu');
      const nomes = await empresa.locator('option').allInnerTexts();
      exigir(nomes.join('|') === 'Cliente Novo Comércio LTDA|HCM LTDA', 'empresas: ' + nomes.join('|'));
      exigir(await empresa.locator('select').inputValue() === HCM, 'empresa ativa (HCM) deveria vir marcada');
      exigir(await empresa.locator('a.link-cadastrar-empresa').getAttribute('href') === 'operacao.html?nova=empresa', 'link de cadastro');
      await print('02-escolher-empresa-1440.png');
    });
    await passo('escolhe o cliente novo e marca Participando: cria o processo NESSA empresa, com o link do PNCP', async () => {
      await cartao(ID).locator('.boletim-campo-empresa select').selectOption(CLIENTE);
      await prontoParaAcompanhar(ID);
      exigir(await p.inputValue('#op-empresa') === CLIENTE, 'seletor do topo não acompanhou a troca');
      await cartao(ID).locator('.select-status-licitacao').selectOption('participando');
      await p.getByText(/Acompanhamento salvo para Cliente Novo Comércio LTDA\. Já aparece no Hoje/).waitFor({ timeout: 20000 });
      const posts = gravados.filter((g) => g.m === 'POST');
      exigir(posts.length === 1, 'esperava 1 processo criado, veio ' + posts.length);
      const l = posts[0].linha;
      exigir(l.empresa_id === CLIENTE && l.organizacao_id === ORG && l.origem_externa_id === ID, 'empresa/origem errada: ' + JSON.stringify(l));
      exigir(l.url_origem === 'https://pncp.gov.br/app/editais/04011805000191/2026/67', 'url_origem: ' + l.url_origem);
      exigir(l.status === 'preparacao' && l.decisao === 'participar', 'status: ' + l.status + '/' + l.decisao);
      await cartao(ID).locator('.link-sistema').waitFor({ timeout: 10000 });
      exigir(/empresa=aaaaaaaa-0000-4000-8000-0000000000b2&processo=/.test(await cartao(ID).locator('.link-sistema').getAttribute('href')), 'link para o Hoje');
      await print('03-cliente-participando-1440.png');
    });
    await passo('mesma empresa de novo: só muda o status, não cria outro processo', async () => {
      await cartao(ID).locator('.select-status-licitacao').selectOption('interesse');
      await p.getByText(/Acompanhamento salvo para Cliente Novo Comércio LTDA/).waitFor({ timeout: 20000 });
      await p.waitForTimeout(300);
      exigir(gravados.filter((g) => g.m === 'POST').length === 1, 'duplicou o processo');
      exigir(processos.filter((x) => x.empresa_id === CLIENTE && x.origem_externa_id === ID).length === 1, 'mais de um processo do edital no cliente');
    });
    await passo('HCM já tinha este edital arquivado: reacompanhar avisa e reaproveita o mesmo processo', async () => {
      await cartao(ID).locator('.boletim-campo-empresa select').selectOption(HCM);
      await prontoParaAcompanhar(ID);
      exigir(await cartao(ID).locator('.select-status-licitacao').inputValue() === '', 'arquivado não deveria aparecer como acompanhado');
      await cartao(ID).locator('.select-status-licitacao').selectOption('interesse');
      await p.getByText(/já estava no Hoje de HCM LTDA: atualizamos o status, sem criar outro/).waitFor({ timeout: 20000 });
      exigir(gravados.filter((g) => g.m === 'POST').length === 1, 'criou processo novo na HCM');
      const patch = gravados.filter((g) => g.m === 'PATCH' && g.id === processos[0].id).pop();
      exigir(patch && patch.mudanca.status === 'triagem', 'processo arquivado não voltou para triagem');
      await print('04-hcm-reaproveitado-1440.png');
    });
    await passo('celular (390): campos e escolha de empresa sem rolagem lateral', async () => {
      await p.setViewportSize({ width: 390, height: 844 });
      await p.reload();
      // No celular os filtros ficam na gaveta: o leigo toca em "Filtros" antes de digitar.
      await p.waitForTimeout(800);
      if (!await p.locator('#op-palavras').isVisible()) await p.locator('.filtros-abrir[aria-controls="op-coluna-filtros"]').click();
      await p.locator('#op-palavras').waitFor({ state: 'visible' });
      await p.fill('#op-palavras', 'Tabatinga 026/2026');
      await p.click('#op-buscar');
      await cartao(ID).waitFor({ timeout: 20000 });
      await prontoParaAcompanhar(ID);
      await cartao(ID).locator('.btn-acompanhar').click();
      await cartao(ID).locator('.boletim-campo-empresa select').waitFor({ state: 'visible' });
      exigir(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'rolagem lateral em 390');
      await cartao(ID).scrollIntoViewIfNeeded();
      await print('05-escolher-empresa-390.png');
      await p.locator('#op-numero').scrollIntoViewIfNeeded();
      await print('06-ja-tenho-numero-390.png');
    });
    await passo('"+ Cadastrar empresa" abre Minhas empresas já no cadastro do CNPJ', async () => {
      await p.setViewportSize({ width: 1440, height: 900 });
      await cartao(ID).locator('a.link-cadastrar-empresa').click();
      await p.waitForURL(/operacao\.html\?nova=empresa/);
      await p.locator('#modal-empresa.aberto #nova-empresa-cnpj').waitFor({ state: 'visible', timeout: 20000 });
      await print('07-cadastrar-empresa-1440.png');
    });
    await passo('sem erro de página', async () => { exigir(!erros.length, erros.join(' | ')); });
  } finally {
    await nav.close();
  }
  console.log(falhas.length ? `FALHOU: ${falhas.length}` : 'TUDO OK');
  process.exit(falhas.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
