/* global document, localStorage, window */
// E2E (B1 e B3 do estudo de 21/12): "Vigiar chat" direto no cartão do Encontrar Licitações (cria o processo e marca o
// vigia num clique, continua "Vigiando" depois de recarregar) e "Não quero ver" no filtro do Boletim (grava, some da
// lista, aparece no resumo e volta preenchido depois de recarregar). Prints 1280 e 375.
//   node ambiente-teste/servidor.cjs
//   node ambiente-teste/e2e-vigiar-cartao.cjs
// Banco LOCAL (subir.cjs). Nenhum e-mail sai: o botão "Enviar e-mail de teste" não é clicado.
const path = require('node:path'), { spawnSync } = require('node:child_process');
process.env.PRINTS = process.env.PRINTS || 'C:/Users/harre/Desktop/LICITAPLENA/_historico/prints-vigiar-cartao';
const { passo, exigir, novaPagina, seed, SITE, PRINTS, resultados } = require('./e2e.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/harre/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const psql = (sql) => { const r = spawnSync('docker', ['exec', '-i', 'supabase_db_licitaplena-teste', 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' }); if (r.status !== 0) throw new Error('psql: ' + r.stderr); return r.stdout.trim(); };
const EMP = seed.ids.empA1;
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const usados = new Set(psql(`select origem_externa_id from operacao_processos where empresa_id=${q(EMP)} and origem_externa_id is not null`).split('\n'));
const objeto = (e) => psql(`select objeto from oportunidades_abertas where numero_controle_pncp=${q(e)}`);
const palavra = (e) => (objeto(e).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z]{8,}/g) || ['contratacao']).sort((a, b) => b.length - a.length)[0];
const modalidade = (e) => psql(`select coalesce(dado->>'modalidadeNome', '') from oportunidades_abertas where numero_controle_pncp=${q(e)}`);
const EDITAL = seed.editais.find((e) => !usados.has(e) && !/inexig|credenc/i.test(modalidade(e)));
const vigia = () => psql(`select coalesce(chat_vigiar::text, 'sem processo') from operacao_processos where empresa_id=${q(EMP)} and origem_externa_id=${q(EDITAL)}`);
const limpar = () => psql(`delete from operacao_processos where empresa_id=${q(EMP)} and origem_externa_id=${q(EDITAL)}`);

async function buscar(p) {
  await p.goto(SITE + '/painel.html#oportunidades');
  await p.evaluate((id) => localStorage.setItem('licitaplena_empresa_operacional_id', id), EMP);
  await p.reload();
  await p.fill('#op-palavras', palavra(EDITAL));
  await p.click('#op-buscar');
  const card = p.locator(`#op-resultado [data-id="${EDITAL}"]`).first();
  await card.waitFor({ timeout: 30000 });
  await p.waitForFunction(() => document.querySelector('#op-resultado .select-status-licitacao:not([disabled])'));
  return card;
}

(async () => {
  require('node:fs').mkdirSync(PRINTS, { recursive: true });
  exigir(EDITAL, 'seed sem edital fora do Funil da empresa A1');
  const nav = await chromium.launch({ channel: process.env.NAVEGADOR === 'chrome' ? 'chrome' : 'msedge', headless: true });
  const p = await novaPagina(nav, seed.usuarios.gestor);
  // PNCP ao vivo é externo (502 quando o portal cai): o teste usa só a base local do robô.
  await p.route('**/api/pncp-proxy**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0 }) }));
  limpar();
  try {
    await p.setViewportSize({ width: 1280, height: 900 });
    await passo('Vigiar chat no cartão: pede o e-mail, cria o processo e marca o vigia num clique', p, async () => {
      const card = await buscar(p);
      const botao = card.locator('.btn-vigiar-chat');
      exigir(/Vigiar chat/.test(await botao.innerText()), 'cartão sem o botão Vigiar chat');
      await botao.click();
      const janela = p.locator('dialog.lp-vigia-janela');
      await janela.waitFor({ timeout: 20000 });
      exigir(/@/.test(await janela.locator('input[name="email_aviso_chat"]').inputValue()), 'e-mail do aviso não veio preenchido');
      if (await janela.locator('input[name="data_sessao"]').count()) await janela.locator('input[name="data_sessao"]').fill('2026-12-30T09:00');
      if (await janela.locator('input[name="url_origem"]').count()) await janela.locator('input[name="url_origem"]').fill('https://www.bllcompras.com/Process/1');
      await p.screenshot({ path: path.join(PRINTS, '01-janela-vigia-1280.png') });
      await janela.locator('button[type="submit"]').click();
      await p.getByText(/Vigia marcado/).waitFor({ timeout: 20000 });
      exigir(vigia() === 'true', 'banco não marcou chat_vigiar: ' + vigia());
      await card.locator('.btn-vigiar-chat', { hasText: 'Vigiando o chat' }).waitFor({ timeout: 5000 });
      await p.screenshot({ path: path.join(PRINTS, '02-vigiando-1280.png') });
    });
    await passo('depois de recarregar, o cartão continua "Vigiando o chat"', p, async () => {
      const card = await buscar(p);
      await card.locator('.btn-vigiar-chat', { hasText: 'Vigiando o chat' }).waitFor({ timeout: 20000 });
    });
    await passo('Boletim: salvar filtro com "Não quero ver" tira o edital da lista e mostra no resumo', p, async () => {
      const termo = palavra(EDITAL);
      await p.goto(SITE + '/painel.html#boletim');
      await p.waitForFunction(() => document.getElementById('bol-salvar'));
      if (!(await p.locator('#bol-config-painel').isVisible())) await p.click('#bol-config-toggle');
      await p.fill('#bol-palavras', termo);
      await p.fill('#bol-excluir', '');
      await p.click('#bol-salvar');
      await p.locator(`#bol-resultado [data-id="${EDITAL}"]`).first().waitFor({ timeout: 40000 });
      await p.click('#bol-config-toggle');
      await p.fill('#bol-excluir', `${termo}; veículo automotor`);
      await p.screenshot({ path: path.join(PRINTS, '03-filtro-exclusao-1280.png') });
      await p.click('#bol-salvar');
      await p.getByText(/Filtro salvo na conta/).waitFor({ timeout: 20000 });
      await p.waitForFunction((id) => !document.querySelector(`#bol-resultado [data-id="${id}"]`), EDITAL, { timeout: 20000 });
      const resumo = await p.locator('#bol-meta-curto').innerText();
      exigir(resumo.includes(`sem: ${termo}, veículo automotor`), 'resumo sem a exclusão completa: ' + resumo);
      await p.screenshot({ path: path.join(PRINTS, '04-boletim-sem-edital-1280.png') });
    });
    await passo('recarregar: a exclusão continua salva na conta e no formulário', p, async () => {
      await p.reload();
      await p.waitForFunction(() => /sem:/.test(document.getElementById('bol-meta-curto').textContent), null, { timeout: 30000 });
      await p.click('#bol-config-toggle');
      const valor = await p.inputValue('#bol-excluir');
      exigir(valor === `${palavra(EDITAL)}, veículo automotor`, 'campo Não quero ver voltou diferente: ' + valor);
      const gravado = psql(`select coalesce((select filtro->>'excluir' from boletim_filtros_empresa where empresa_id=${q(EMP)}), (select boletim_filtro->>'excluir' from clientes where email=${q(seed.usuarios.gestor.email)}))`);
      exigir(gravado === valor, 'banco sem a chave excluir: ' + gravado);
      await p.setViewportSize({ width: 375, height: 800 });
      await p.reload(); // celular abre do zero (o menu lateral do computador não fica aberto por cima)
      await p.waitForFunction(() => /sem:/.test(document.getElementById('bol-meta-curto').textContent), null, { timeout: 30000 });
      await p.click('#bol-config-toggle');
      await p.locator('#bol-excluir').scrollIntoViewIfNeeded();
      exigir(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'página rola na horizontal em 375');
      await p.screenshot({ path: path.join(PRINTS, '05-filtro-375.png'), fullPage: false });
      // Tira a exclusão para não deixar o filtro de teste escondendo editais.
      await p.fill('#bol-excluir', '');
      await p.click('#bol-salvar');
      await p.getByText(/Filtro salvo na conta/).waitFor({ timeout: 20000 });
    });
    await passo('Vigiar chat no celular (375): botão cabe no cartão', p, async () => {
      const card = await buscar(p);
      await card.locator('.btn-vigiar-chat').scrollIntoViewIfNeeded();
      exigir(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'página rola na horizontal em 375');
      await p.screenshot({ path: path.join(PRINTS, '06-cartao-375.png') });
    });
    await passo('console sem erro', null, async () => { exigir(!p.erros.length, p.erros.join(' | ')); });
  } finally {
    limpar();
    await nav.close();
  }
  const falhas = resultados.filter((r) => !r.ok);
  console.log(falhas.length ? `FALHOU: ${falhas.length}` : 'TUDO OK');
  process.exit(falhas.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
