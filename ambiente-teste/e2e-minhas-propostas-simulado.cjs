/* global document, localStorage, sessionStorage */
// Smoke de propostas.html com Supabase e /api simulados por rota do Playwright (sem banco local). Sirva a pasta em 127.0.0.1:8897.
//   SITE=http://127.0.0.1:8897 node ambiente-teste/e2e-minhas-propostas-simulado.cjs   (SEM_TABELA=1 testa o aviso do SQL)
const path = require('node:path');
const { chromium } = (() => { try { return require('C:/Users/harre/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright-core'); } catch { return require('playwright'); } })();
const SITE = process.env.SITE || 'http://127.0.0.1:8897';
const PRINTS = 'C:/Users/harre/Desktop/LICITAPLENA/_historico/prints-minhas-propostas';
require('node:fs').mkdirSync(PRINTS, { recursive: true });
const U = '11111111-1111-4111-8111-111111111111', ORG = 'aaaaaaaa-0000-4000-8000-000000000001', EMP = 'aaaaaaaa-0000-4000-8000-000000000002', PROC = 'aaaaaaaa-0000-4000-8000-000000000004', EMP2 = 'aaaaaaaa-0000-4000-8000-000000000003';
const processo = { id: PROC, organizacao_id: ORG, empresa_id: EMP, numero: '90033/2026', objeto: 'Aquisição de material de expediente', orgao: 'Tribunal Regional Eleitoral do Amazonas', url_origem: 'https://pncp.gov.br/app/editais/05958619000129/2026/42', origem_externa_id: '05958619000129-1-000042/2026', modalidade: 'Pregão - Eletrônico', data_sessao: null, chat_vigiar: false, sistema: 'Compras.gov' };
let emailVigia = null, patchVigia = null, kit = [{ identificador: '3', valor_unitario_proposta: '30.00', marca: 'Kit Marca', participar: true }];
const itensPncp = [
  { numero: 1, descricao: 'Caneta esferográfica azul, ponta média 1,0 mm, corpo transparente', quantidade: 500, unidade: 'Unidade', valorUnitarioEstimado: 1.2345, codigoCatalogo: '123456' },
  { numero: 2, descricao: 'Papel A4 75 g/m², resma com 500 folhas', quantidade: 200, unidade: 'Resma', valorUnitarioEstimado: 28.9, codigoCatalogo: '654321' },
  { numero: 3, descricao: 'Grampeador de mesa 26/6, capacidade 25 folhas', quantidade: 20, unidade: 'Unidade', valorUnitarioEstimado: 35, orcamentoSigiloso: false },
];
let tabela = process.env.SEM_TABELA === '1' ? 'ausente' : 'ok', salvo = null;
const res = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(body) });
const falhas = [];
const passo = async (nome, fn) => { try { await fn(); console.log('OK  ', nome); } catch (e) { falhas.push(nome); console.log('FALHA', nome, '-', e.message.split('\n')[0]); } };
const exigir = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const nav = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await nav.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([u]) => {
    localStorage.setItem('sb-lsqjamqvmrcyrvowndiu-auth-token', JSON.stringify({ access_token: 'T', refresh_token: 'R', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u, email: 'teste@exemplo.test' } }));
    sessionStorage.setItem('lp_trava_aprovado', JSON.stringify({ usuario: u, ate: Date.now() + 3600000 }));
  }, [U]);
  await ctx.route('https://lsqjamqvmrcyrvowndiu.supabase.co/**', async (route) => {
    const r = route.request(), u = new URL(r.url()), m = r.method();
    if (m === 'OPTIONS') return res(route, 200, {});
    const objeto = /vnd\.pgrst\.object/.test(r.headers().accept || '');
    if (u.pathname === '/auth/v1/user') return res(route, 200, { id: U, email: 'teste@exemplo.test' });
    if (u.pathname === '/rest/v1/rpc/bootstrap_operacao') return res(route, 200, ORG);
    if (u.pathname === '/rest/v1/clientes') return res(route, 200, objeto ? { id: U, status: 'aprovado' } : [{ id: U, status: 'aprovado', plano: 'empresa' }]);
    if (u.pathname === '/rest/v1/operacao_empresas') return res(route, 200, [{ id: EMP, razao_social: 'Papelaria Exemplo LTDA', cnpj: '12345678000195' }, { id: EMP2, razao_social: 'Segunda Empresa LTDA', cnpj: null }]);
    if (u.pathname === '/rest/v1/operacao_itens_resultado') return res(route, 200, kit);
    if (u.pathname === '/rest/v1/rpc/definir_email_aviso_chat') { emailVigia = JSON.parse(r.postData()).p_email; return res(route, 200, null); }
    if (u.pathname === '/rest/v1/operacao_processos' && m === 'PATCH') { patchVigia = JSON.parse(r.postData()); Object.assign(processo, patchVigia); return res(route, 204, null); }
    if (u.pathname === '/rest/v1/operacao_processos') return res(route, 200, objeto ? processo : [processo]);
    if (u.pathname === '/rest/v1/operacao_propostas') {
      if (tabela === 'ausente') return res(route, 404, { code: 'PGRST205', message: "Could not find the table 'public.operacao_propostas' in the schema cache" });
      if (m === 'POST') { salvo = JSON.parse(r.postData()); return res(route, 201, [{ processo_id: salvo.processo_id }]); }
      const linha = salvo && { ...salvo, operacao_processos: { numero: processo.numero, objeto: processo.objeto, orgao: processo.orgao, empresa_id: EMP, chat_vigiar: processo.chat_vigiar } };
      if (objeto) return linha ? res(route, 200, linha) : res(route, 406, { code: 'PGRST116', details: 'The result contains 0 rows', message: 'JSON object requested, multiple (or no) rows returned' });
      return res(route, 200, linha ? [linha] : []);
    }
    return res(route, 200, objeto ? {} : []);
  });
  await ctx.route(SITE + '/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/pncp-itens') return res(route, 200, { erro: null, itens: itensPncp });
    if (u.pathname === '/api/comprasgov-precos') await new Promise((ok) => setTimeout(ok, 1200)); // dá tempo de digitar antes da referência chegar
    if (u.pathname === '/api/comprasgov-precos') return res(route, 200, { ok: true, dados: { estatisticas: { mediana: u.searchParams.get('codigoItemCatalogo') === '123456' ? 1.1 : 27.5, quantidadePrecos: 9 } } });
    return res(route, 200, {});
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => falhas.push('erro de página: ' + e.message));
  if (process.env.DEPURAR) p.on('console', (c) => console.log('[console]', c.text()));
  p.on('dialog', (d) => d.accept());
  const print = (n) => p.screenshot({ path: path.join(PRINTS, n), fullPage: true });

  if (tabela === 'ausente') {
    await passo('sem o SQL rodado: avisa claro e não deixa salvar', async () => {
      await p.goto(`${SITE}/propostas.html?processo=${PROC}`);
      await p.locator('#ed-itens tr[data-item="1"]').waitFor({ timeout: 20000 });
      exigir(/operacao_propostas\.sql/.test(await p.textContent('#aviso')), 'aviso do SQL: ' + await p.textContent('#aviso'));
      exigir(await p.isDisabled('#btn-salvar'), 'salvar deveria estar desligado');
      await print('01-sem-sql.png');
    });
  } else {
    await passo('abre com os 3 itens, traz o valor do kit e a referência não apaga o que está sendo digitado', async () => {
      await p.goto(`${SITE}/propostas.html?processo=${PROC}`);
      await p.locator('#ed-itens tr[data-item="3"]').waitFor({ timeout: 20000 });
      exigir(await p.inputValue('tr[data-item="3"] [data-campo="valorUnitario"]') === '30,0000', 'kit item 3');
      exigir(await p.inputValue('tr[data-item="3"] [data-campo="marca"]') === 'Kit Marca', 'kit marca item 3');
      await p.click('tr[data-item="2"] [data-campo="marca"]');
      await p.keyboard.type('Chamex');
      await p.waitForFunction(() => document.querySelectorAll('[data-usar]').length === 2, null, { timeout: 15000 });
      exigir(await p.inputValue('tr[data-item="2"] [data-campo="marca"]') === 'Chamex', 'digitação apagada pela referência');
      exigir(await p.evaluate(() => document.activeElement?.dataset?.campo) === 'marca', 'perdeu o foco');
      await p.keyboard.press('Tab');
      exigir((await p.textContent('#ed-titulo')).includes('90033/2026'), 'título');
      exigir((await p.textContent('#ed-empresa')) === 'Empresa: Papelaria Exemplo LTDA · CNPJ 12.345.678/0001-95', 'empresa no cabeçalho: ' + await p.textContent('#ed-empresa'));
      exigir(await p.isHidden('#ed-troca'), 'aviso de troca sem a empresa ter mudado');
      exigir(await p.evaluate(() => window.__lpTemAlteracoes()) === true, 'casca não sabe que há marca digitada');
      await print('02-itens-carregados.png');
    });
    await passo('digitar valor com 4 casas calcula o total; acima do estimado avisa', async () => {
      const v = p.locator('tr[data-item="1"] [data-campo="valorUnitario"]');
      await v.fill('1,2399'); await v.press('Tab');
      await p.locator('tr[data-aviso="1"]').waitFor();
      exigir(/acima do estimado/.test(await p.textContent('tr[data-aviso="1"]')), 'aviso estimado');
      await v.fill('1,1999'); await v.press('Tab');
      await p.waitForFunction(() => !document.querySelector('tr[data-aviso="1"]'));
      exigir((await p.textContent('tr[data-item="1"] [data-total]')).trim() === 'R$ 599,95', 'total: ' + await p.textContent('tr[data-item="1"] [data-total]'));
      exigir(await p.inputValue('tr[data-item="1"] [data-campo="valorUnitario"]') === '1,1999', 'mostra 4 casas');
    });
    await passo('"1.234" sem vírgula avisa e não deixa salvar até corrigir', async () => {
      const v = p.locator('tr[data-item="1"] [data-campo="valorUnitario"]');
      await v.fill('1.234'); await v.press('Tab');
      await p.locator('tr[data-aviso="1"]').waitFor();
      exigir(/1\.234,00/.test(await p.textContent('tr[data-aviso="1"]')), 'aviso ambíguo');
      exigir(await p.inputValue('tr[data-item="1"] [data-campo="valorUnitario"]') === '1.234', 'manteve o digitado');
      exigir(await p.isDisabled('#btn-salvar'), 'salvar deveria estar desligado');
      await print('03a-valor-ambiguo.png');
      await v.fill('1,1999'); await v.press('Tab');
      await p.waitForFunction(() => !document.querySelector('tr[data-aviso="1"]'));
      exigir(!(await p.isDisabled('#btn-salvar')), 'salvar religado');
    });
    await passo('piso acima do valor avisa; texto longo avisa e não corta', async () => {
      const piso = p.locator('tr[data-item="1"] [data-campo="piso"]');
      await piso.fill('1,50'); await piso.press('Tab');
      await p.locator('tr[data-aviso="1"]').waitFor();
      exigir(/abaixo do seu piso/.test(await p.textContent('tr[data-aviso="1"]')), 'aviso piso');
      await piso.fill('1,10'); await piso.press('Tab');
      const longo = 'Modelo ' + 'X'.repeat(60);
      const mod = p.locator('tr[data-item="1"] [data-campo="modelo"]');
      await mod.fill(longo); await mod.press('Tab');
      await p.locator('tr[data-aviso="1"]').waitFor();
      exigir(await p.inputValue('tr[data-item="1"] [data-campo="modelo"]') === longo, 'texto cortado');
      await print('03-avisos.png');
      await mod.fill('Cristal 1.0'); await mod.press('Tab');
      await p.fill('tr[data-item="1"] [data-campo="marca"]', 'BIC'); await p.press('tr[data-item="1"] [data-campo="marca"]', 'Tab');
    });
    await passo('Usar todos só preenche o item 2 (vazio) e não toca no item 1', async () => {
      await p.click('#btn-usar-todos');
      exigir(await p.inputValue('tr[data-item="1"] [data-campo="valorUnitario"]') === '1,1999', 'sobrescreveu item 1');
      exigir(await p.inputValue('tr[data-item="2"] [data-campo="valorUnitario"]') === '27,5000', 'item 2: ' + await p.inputValue('tr[data-item="2"] [data-campo="valorUnitario"]'));
      exigir(/não mudaram/.test(await p.textContent('#aviso')), 'aviso usar todos');
    });
    await passo('salvar grava itens com 4 casas e status pronta', async () => {
      await p.click('#btn-salvar');
      await p.waitForFunction(() => /Proposta salva/.test(document.getElementById('aviso').textContent), null, { timeout: 10000 });
      exigir(salvo && salvo.status === 'pronta' && salvo.organizacao_id === ORG, 'status salvo: ' + salvo?.status);
      const i1 = salvo.itens.find((i) => i.item === '1');
      exigir(salvo.itens.find((i) => i.item === '2').marca === 'Chamex' && !salvo.itens.some((i) => 'doKit' in i), 'item 2/doKit');
      exigir(i1.valorUnitario === '1.1999' && i1.piso === '1.1' && i1.marca === 'BIC' && !('refEstado' in i1), 'item 1 salvo: ' + JSON.stringify(i1));
      const { montarLote } = require('../propostas-cadastro.js');
      const lote = montarLote(salvo.itens);
      exigir(lote.lote.length === 3 && lote.lote[0].valorUnitario === '1.1999' && lote.lote[0].valorMinimo === '1.1', 'lote: ' + JSON.stringify(lote));
      await print('04-salva-pronta.png');
    });
    await passo('proposta pronta abre a janela do vigia com o e-mail e liga o vigia (P6)', async () => {
      await p.locator('dialog.lp-vigia-janela').waitFor({ timeout: 10000 });
      exigir(await p.inputValue('dialog.lp-vigia-janela [name="email_aviso_chat"]') === 'teste@exemplo.test', 'e-mail não veio preenchido');
      exigir(/Proposta salva/.test(await p.textContent('#aviso')), 'aviso da proposta sumiu com a janela');
      // Processo sem data da sessão: a janela também pede a data (sem ela o banco não sabe quando ligar o vigia).
      await p.fill('dialog.lp-vigia-janela [name="data_sessao"]', '2026-12-30T09:00');
      await print('04b-janela-vigia.png');
      await p.click('dialog.lp-vigia-janela button[type="submit"]');
      await p.locator('#ed-vigia:not([hidden])').waitFor({ timeout: 10000 });
      exigir(emailVigia === 'teste@exemplo.test' && patchVigia?.chat_vigiar === true, 'vigia: ' + JSON.stringify({ emailVigia, patchVigia }));
      exigir(/Vigia do chat marcado/.test(await p.textContent('#ed-vigia')), 'selo do vigia');
      exigir(await p.getAttribute('#ed-vigia a', 'href') === 'painel.html#chat-pregoeiro', 'link do chat');
      await print('04c-vigia-ligado.png');
      patchVigia = null;
      // O convite do aviso no celular (confirm aceito acima) abre a gaveta por cima: clica direto no botão.
      await p.evaluate(() => document.getElementById('btn-salvar').click());
      await p.waitForTimeout(1500);
      exigir(!patchVigia && !(await p.locator('dialog.lp-vigia-janela').count()), 'salvar de novo mexeu no vigia já ligado');
    });
    await passo('lista Minhas propostas mostra a proposta pronta', async () => {
      await p.goto(`${SITE}/propostas.html`);
      await p.locator('#lista-corpo table').waitFor({ timeout: 15000 });
      const t = await p.textContent('#lista-corpo');
      exigir(/Pronta para preencher/.test(t) && /3 de 3/.test(t) && /🔔 Marcado/.test(t), 'lista: ' + t);
      await print('05-lista.png');
    });
    await passo('"Vou participar": só os itens escolhidos aparecem; "Usar todas" não mexe nos escondidos', async () => {
      salvo = null;
      kit = [{ identificador: '3', valor_unitario_proposta: '30.00', marca: 'Kit Marca', participar: true }, { identificador: '2', participar: false }];
      await p.goto(`${SITE}/propostas.html?processo=${PROC}`);
      await p.locator('#ed-itens tr[data-item="3"]').waitFor({ timeout: 20000 });
      exigir(await p.locator('tr[data-item="2"]').count() === 0 && await p.locator('tr[data-item="1"]').count() === 1, 'item 2 (fora da escolha) apareceu');
      exigir(/Mostrando só os 2 itens/.test(await p.textContent('#aviso')), 'aviso da escolha: ' + await p.textContent('#aviso'));
      exigir((await p.textContent('#btn-escolha')).includes('+1'), 'botão mostrar todos');
      await p.waitForFunction(() => document.querySelectorAll('[data-usar]').length === 1, null, { timeout: 15000 });
      await p.click('#btn-usar-todos');
      await p.click('#btn-escolha');
      await p.locator('tr[data-item="2"]').waitFor();
      exigir(await p.inputValue('tr[data-item="2"] [data-campo="valorUnitario"]') === '', 'item escondido recebeu a referência');
      await print('05a-so-escolhidos.png');
      kit = [{ identificador: '3', valor_unitario_proposta: '30.00', marca: 'Kit Marca', participar: true }];
    });
    await passo('empresa ativa trocada em outra tela: avisa de quem é a proposta e oferece as duas saídas', async () => {
      await p.evaluate((e) => localStorage.setItem('licitaplena_empresa_operacional_id', e), EMP2);
      await p.goto(`${SITE}/propostas.html?processo=${PROC}`);
      await p.locator('#ed-troca:not([hidden])').waitFor({ timeout: 15000 });
      const t = await p.textContent('#ed-troca');
      exigir(/da Papelaria Exemplo LTDA/.test(t) && /ativa agora é Segunda Empresa LTDA/.test(t), 'aviso: ' + t);
      exigir(await p.getAttribute('#ed-troca a', 'href') === 'propostas.html', 'link para a lista da empresa ativa');
      exigir(await p.evaluate(() => window.__lpTemAlteracoes()) === false, 'recém-aberta não tem alteração');
      await print('05b-troca-empresa.png');
      await p.click('#ed-troca [data-ficar]');
      exigir(await p.isHidden('#ed-troca') && await p.evaluate(() => localStorage.getItem('licitaplena_empresa_operacional_id')) === EMP, 'continuar não voltou a empresa da proposta');
    });
    await passo('celular 375: cartões legíveis', async () => {
      await p.setViewportSize({ width: 375, height: 812 });
      await p.goto(`${SITE}/propostas.html?processo=${PROC}`);
      await p.locator('#ed-itens tr[data-item="3"]').waitFor({ timeout: 20000 });
      const larg = await p.evaluate(() => document.documentElement.scrollWidth);
      exigir(larg <= 380, 'rolagem horizontal no celular: ' + larg);
      await p.evaluate((e) => localStorage.setItem('licitaplena_empresa_operacional_id', e), EMP2);
      await p.reload();
      await p.locator('#ed-troca:not([hidden])').waitFor({ timeout: 15000 });
      exigir(await p.evaluate(() => document.documentElement.scrollWidth) <= 380, 'aviso de troca abre rolagem no celular');
      await print('06b-celular-troca.png');
      await print('06-celular.png');
    });
  }
  await nav.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join(' | ')}` : 'TUDO OK');
  process.exit(falhas.length ? 1 : 0);
})();
