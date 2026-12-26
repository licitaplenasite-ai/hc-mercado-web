/* global document, getComputedStyle, requestAnimationFrame, Event, history, location -- usados só dentro de p.evaluate (rodam no navegador) */
// Auditoria das barras de filtro do /app (26/12, dono: "os filtros têm que funcionar 100% e ficar alinhados no
// computador, celular e iPad"). Abre cada tela de verdade (HTML/CSS/JS reais) com o Supabase SIMULADO por page.route:
// sessão falsa no localStorage, cadastro "aprovado" e listas de exemplo. Nada sai para o banco de produção.
//   node ambiente-teste/auditoria-filtros.cjs            (PRINTS=<pasta> para mudar onde ficam os prints)
// Mede, de 320 px ao desktop (e celular deitado, 844x390), cada barra .barra-filtros e cada coluna .filtros-coluna
// visível (aberta como gaveta onde for gaveta): controles da mesma linha com a mesma altura e a mesma base, nenhum
// controle saindo da barra e nenhuma rolagem horizontal na página. Cada largura abre a tela do zero. Depois exercita os
// filtros (cada select na última opção e de volta, "todos os estados", buscar com 5.000 editais de exemplo, limpar) e
// falha se a página congelar (> 3 s sem responder), se Limpar não voltar tudo ao início ou se der erro no console.
//   RAIZ_SITE=<pasta> serve outra cópia do site (prints "antes"); DESCOBRIR=1 marca barras antigas sem a classe.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const RAIZ = path.resolve(process.env.RAIZ_SITE || path.resolve(__dirname, '..'));
const PRINTS = process.env.PRINTS || 'C:/Users/harre/Desktop/LICITAPLENA/licitaplena/_historico/auditoria-filtros-20261226';
// Larguras da TELA (a casca tira 232 px do menu acima de 768): 320 e 390 celular, 768/820 iPad em pé, 844x390 celular
// deitado, 834/1180 iPad Air, 1131/1132 os dois lados da troca coluna/gaveta (899/900 de tela útil), 1024 iPad deitado,
// 1440 computador.
const LARGURAS = [[320, 700], [390, 844], [768, 1024], [820, 1180], [834, 1194], [844, 390], [1024, 768], [1131, 800], [1132, 800], [1180, 820], [1440, 900]];
const SO = process.env.SO ? process.env.SO.split(',') : null; // SO=boletim,orgao: só essas telas
fs.mkdirSync(PRINTS, { recursive: true });

// Telas do pedido (Convênios e Emendas fica com outro agente), abertas DENTRO da casca (app.html): a largura útil é a
// do iframe (no iPad de 820 px sobra 588 px ao lado do menu), igual ao que o cliente vê. O admin abre solto.
const TELAS = [
  { id: 'boletim', url: '/app#/painel#boletim' },
  { id: 'oportunidades', url: '/app#/painel#oportunidades' },
  { id: 'hoje', url: '/app#/sistema' },
  { id: 'dashboard', url: '/app#/painel#dashboard' },
  { id: 'prospeccao', url: '/app#/prospeccao' },
  { id: 'processos', url: '/app#/processos' },
  { id: 'funil', url: '/app#/painel#kanban' },
  { id: 'quadros', url: '/app#/quadros' },
  { id: 'mercado', url: '/app#/painel#diagnostico' },
  { id: 'concorrente', url: '/app#/painel#empresa' },
  { id: 'orgaos', url: '/app#/orgao' },
  { id: 'precos', url: '/app#/painel#precos' },
  { id: 'obra', url: '/app#/orcamento-obra' },
  { id: 'minhas-propostas', url: '/app#/propostas' },
  { id: 'chat-pregoeiro', url: '/app#/painel#chat-pregoeiro' },
  { id: 'admin', url: '/admin.html', clique: 'Clientes e assinaturas' },
  { id: 'painel-solto', url: '/painel.html#oportunidades' }, // painel aberto fora da casca (link antigo /painel)
];

// ---- Supabase simulado ----
const UID = '00000000-0000-4000-8000-00000000a001', EMAIL = 'exemplo@licitaplena.test';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: UID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp: 4102444800, aal: 'aal2', amr: [{ method: 'totp', timestamp: 1766700000 }] })}.YXNzaW5hdHVyYQ`;
const USUARIO = { id: UID, email: EMAIL, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: { nome: 'Exemplo' }, factors: [{ id: 'fator-exemplo', factor_type: 'totp', status: 'verified' }], // admin exige 2FA: sessão já em aal2
  created_at: '2026-01-01T00:00:00Z' };
const SESSAO = { access_token: JWT, refresh_token: 'exemplo', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user: USUARIO };
// Um registro "coringa": responde a qualquer .maybeSingle()/.single() (cadastro aprovado, admin dono, perfil).
const OBJETO = { id: UID, status: 'aprovado', email: EMAIL, nome: 'Empresa de Exemplo', role: 'dono', permissoes: null, plano: 'empresa', ufs: ['AM'], uf: 'AM', palavras_chave: ['limpeza'], cnpj: '00000000000191', razao_social: 'Empresa de Exemplo LTDA' };
const PLANO = { nome: 'Empresa', situacao: 'ativa', bloqueado: false, em_teste: false, recursos: {}, uso: {} };

// "Brasil inteiro": 5.000 editais de exemplo, paginados como o PostgREST (offset/limit + content-range).
const TOTAL_EXEMPLO = 5000;
const UFS = ['AM', 'PA', 'SP', 'RJ', 'MG', 'BA', 'RS', 'PR', 'CE', 'PE', 'GO', 'DF'];
const edital = (i) => ({ numero_controle_pncp: `00000000000191-1-${String(i).padStart(6, '0')}/2026`, description: `EXEMPLO ${i}: aquisição de material de limpeza e expediente`, title: `Pregão de exemplo ${i}`,
  objeto: `EXEMPLO ${i}: aquisição de material de limpeza e expediente`, uf: UFS[i % UFS.length], municipio_nome: 'Cidade de Exemplo', orgao_nome: `Prefeitura de Exemplo ${i % 300}`,
  data_fim_vigencia: '2027-03-10T17:00:00', data_publicacao_pncp: '2026-12-20T10:00:00', modalidade_licitacao_nome: 'Pregão - Eletrônico' });

function respostaSupabase(rota) {
  const req = rota.request(), url = req.url(), aceita = (req.headers().accept || '');
  const json = (corpo, extra = {}) => rota.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/0', 'access-control-allow-origin': '*', ...extra }, body: JSON.stringify(corpo) });
  if (req.method() === 'OPTIONS') return rota.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  if (/\/auth\/v1\/user/.test(url)) return json(USUARIO);
  if (/\/auth\/v1\/token/.test(url)) return json(SESSAO);
  if (/\/auth\/v1\//.test(url)) return json({});
  if (/\/rest\/v1\/rpc\/meu_plano/.test(url)) return json(PLANO);
  if (/vnd\.pgrst\.object/.test(aceita)) return json(OBJETO);
  // .maybeSingle() em GET pede lista e pega o 1º: cadastro e admin respondem o registro coringa.
  if (/\/rest\/v1\/(clientes|admins)\?/.test(url)) return json([OBJETO]);
  if (/\/storage\/v1\//.test(url)) return json([]);
  if (/\/rest\/v1\/oportunidades_abertas\?/.test(url)) {
    const q = new URL(url).searchParams, de = Number(q.get('offset') || 0), ate = Math.min(TOTAL_EXEMPLO, de + Number(q.get('limit') || 1000));
    const linhas = []; for (let i = de; i < ate; i++) linhas.push({ chave: String(i), dado: edital(i) });
    return json(/select=chave/.test(url) ? [] : linhas, { 'content-range': `${de}-${Math.max(de, ate - 1)}/${TOTAL_EXEMPLO}` });
  }
  return json([]);
}

function servidor() {
  const tipos = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (u.pathname === '/api/pncp-proxy') return res.end(JSON.stringify({ items: Array.from({ length: 500 }, (_, i) => edital(i)), total: 500 }));
      return res.end('{}');
    }
    let arq = path.join(RAIZ, decodeURIComponent(u.pathname));
    if (!arq.startsWith(RAIZ)) { res.writeHead(403); return res.end(); }
    if (!path.extname(arq) && fs.existsSync(arq + '.html')) arq += '.html';
    fs.readFile(arq, (erro, dado) => {
      if (erro) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': tipos[path.extname(arq)] || 'application/octet-stream' });
      res.end(dado);
    });
  });
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s)));
}

// Mede no navegador cada .barra-filtros visível. Devolve a lista de problemas (texto) e quantas barras mediu.
function medir() {
  const visivel = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const problemas = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) problemas.push(`página rola na horizontal (${doc.scrollWidth} > ${doc.clientWidth})`);
  const topo = document.querySelector('body > header, .app-topo');
  if (topo && visivel(topo) && topo.scrollWidth > topo.clientWidth + 1) problemas.push(`topo vaza (${topo.scrollWidth} > ${topo.clientWidth})`);
  const barras = [...document.querySelectorAll('.barra-filtros, .filtros-coluna')].filter(visivel);
  for (const barra of barras) {
    const nome = barra.id ? '#' + barra.id : '.' + [...barra.classList].join('.');
    const caixa = barra.getBoundingClientRect();
    if (barra.scrollWidth > barra.clientWidth + 1 && getComputedStyle(barra).overflowX !== 'auto') problemas.push(`${nome}: conteúdo vaza da barra (${barra.scrollWidth} > ${barra.clientWidth})`);
    // Sem o <select> nativo escondido atrás de um seletor próprio (1x1 px, só para leitor de tela).
    const ctrls = [...barra.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, button, .btn')].filter(visivel)
      .filter((el) => el.getBoundingClientRect().width > 2 && el.getBoundingClientRect().height > 2 && getComputedStyle(el).opacity !== '0')
      .filter((el) => !el.closest('details:not([open]), .seletor-ufs-menu, .ms-painel'))
      .filter((el) => { // na coluna que rola, só o que está à vista (o resto passa por baixo do rodapé)
        const rolo = el.closest('.filtros-coluna-corpo'); if (!rolo) return true;
        const c = rolo.getBoundingClientRect(), r = el.getBoundingClientRect(); return r.top >= c.top - 1 && r.bottom <= c.bottom + 1;
      });
    for (const el of ctrls) {
      const r = el.getBoundingClientRect();
      if (r.right > caixa.right + 1 || r.left < caixa.left - 1) problemas.push(`${nome}: ${el.id || el.tagName.toLowerCase()} sai da barra`);
    }
    // Linhas: controles cujo centro vertical bate (±4 px). Na mesma linha, alturas iguais (±2 px).
    const linhas = [];
    for (const el of ctrls) {
      const r = el.getBoundingClientRect(), meio = r.top + r.height / 2;
      const l = linhas.find((x) => Math.abs(x.meio - meio) <= 4 || (r.top < x.base && r.bottom > x.topo));
      if (l) { l.els.push([el, r]); l.topo = Math.min(l.topo, r.top); l.base = Math.max(l.base, r.bottom); } else linhas.push({ meio, topo: r.top, base: r.bottom, els: [[el, r]] });
    }
    for (const l of linhas) {
      const alt = l.els.map(([, r]) => Math.round(r.height));
      if (Math.max(...alt) - Math.min(...alt) > 2) problemas.push(`${nome}: alturas diferentes na mesma linha (${l.els.map(([e, r]) => (e.id || e.tagName.toLowerCase()) + '=' + Math.round(r.height)).join(', ')})`);
      const bases = l.els.map(([, r]) => Math.round(r.bottom));
      if (Math.max(...bases) - Math.min(...bases) > 2) problemas.push(`${nome}: controles desalinhados na linha (base ${Math.min(...bases)}..${Math.max(...bases)})`);
    }
  }
  return { barras: barras.length, problemas };
}

// Só com DESCOBRIR=1: marca como barra todo menor bloco com 2+ filtros visíveis (antes do padrão existir).
function descobrir() {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const ctrls = [...document.querySelectorAll('select, input[type=text], input[type=search], input[type=date], input[type=number], input:not([type])')].filter(vis).filter((x) => !x.closest('header, nav, [role=dialog], dialog'));
  const achados = new Set();
  for (const c of ctrls) {
    let a = c.parentElement;
    while (a && a !== document.body && ctrls.filter((x) => a.contains(x)).length < 2) a = a.parentElement;
    if (a && a !== document.body) achados.add(a);
  }
  return [...achados].map((a) => { a.classList.add('barra-filtros'); return (a.id ? '#' + a.id : '') + '.' + [...a.classList].filter((k) => k !== 'barra-filtros').join('.') + ' [' + ctrls.filter((x) => a.contains(x)).map((x) => x.id || x.name || x.tagName).join(',') + ']'; });
}

// Responde ao clique em até 3 s? (congelou = o laço de eventos não volta)
async function responde(p) {
  const t = Date.now();
  await Promise.race([p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => ok(1)))), new Promise((_, nao) => setTimeout(() => nao(new Error('congelou > 3 s')), 3000))]);
  return Date.now() - t;
}

// Exercita os filtros visíveis da tela: cada select vai para a última opção e para "todos" (valor vazio), cada
// seletor múltiplo marca tudo, clica no botão de buscar/aplicar se houver, e depois em Limpar.
async function exercitar(f, p) {
  const notas = [];
  // Gaveta (tela estreita): abre pelo botão "Filtros" antes de mexer.
  const abrir = f.locator('.filtros-abrir:visible');
  if (await abrir.count()) { await abrir.first().click(); await p.waitForTimeout(300); }
  const barras = f.locator('.barra-filtros:visible, .filtros-coluna:visible');
  const n = await barras.count();
  for (let i = 0; i < n; i++) {
    const barra = barras.nth(i);
    await barra.evaluate((el) => el.querySelectorAll('details:not([data-filtro-avulso])').forEach((d) => { d.open = true; }));
    const selects = barra.locator('select');
    for (let j = 0; j < await selects.count(); j++) {
      const s = selects.nth(j);
      if (await s.evaluate((el) => !!el.closest('[data-filtro-avulso], details:not([open])') || el.disabled)) continue;
      const valores = await s.evaluate((el) => [...el.options].map((o) => o.value));
      if (!valores.length) continue;
      // Pelo DOM + evento change (o que o usuário dispara), sem esperar animação de componente próprio por cima.
      const escolher = (vals) => s.evaluate((el, v) => { [...el.options].forEach((o) => { o.selected = v.includes(o.value); }); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, vals);
      if (await s.evaluate((el) => el.multiple)) await escolher(valores.filter(Boolean)); // "Brasil inteiro": todas as opções
      else { await escolher([valores[valores.length - 1]]); await responde(p); await escolher([valores[0]]); }
      await responde(p);
    }
    const textos = barra.locator('input[type=text]:visible, input:not([type]):visible, input[type=search]:visible');
    if (await textos.count()) await textos.first().fill('limpeza').catch(() => {});
    const botaoBusca = barra.locator('button:visible').filter({ hasText: /^\s*(Buscar|Filtrar|Aplicar|Pesquisar|Abrir ficha)/i });
    if (await botaoBusca.count()) {
      await botaoBusca.first().click({ timeout: 3000 }).catch((e) => notas.push('ERRO buscar: ' + e.message.split('\n')[0]));
      await p.waitForTimeout(1500);
      notas.push('buscou e respondeu em ' + (await responde(p)) + ' ms');
      if (await abrir.count() && await abrir.first().isVisible()) { await abrir.first().click(); await p.waitForTimeout(300); } // a gaveta fecha ao pesquisar
    }
    const limpar = barra.locator('.filtros-limpar:visible, button:visible:text-is("Limpar"), button:visible:text-is("Limpar filtros")');
    if (await limpar.count()) {
      await limpar.first().click({ timeout: 3000 }).catch(() => {});
      await responde(p);
      const sujos = await barra.evaluate((el) => [...el.querySelectorAll('input, select')].filter((c) => !c.closest('.seletor-ufs, [data-filtro-avulso]') && c.type !== 'hidden' && c.type !== 'submit')
        .filter((c) => (c.type === 'checkbox' ? c.checked !== c.defaultChecked : c.tagName === 'SELECT'
          ? [...c.options].some((o, k) => o.selected !== (o.defaultSelected || (!c.multiple && k === 0 && ![...c.options].some((x) => x.defaultSelected))))
          : c.value !== c.defaultValue)).map((c) => c.id || c.name || c.tagName));
      notas.push(sujos.length ? 'ERRO limpar deixou preenchido: ' + sujos.join(', ') : 'limpar voltou tudo ao início');
    }
  }
  return notas;
}

// Gaveta como janela modal (revisão 26/12): foco entra no título já no clique, Esc fecha com o foco fora dela, Tab
// não sai, e trocar de seção ou esconder a seção com ela aberta solta a trava de rolagem da página.
async function gaveta(f, p) {
  const abrir = f.locator('.filtros-abrir:visible');
  if (!await abrir.count()) return [];
  const notas = [];
  const travada = () => f.evaluate(() => document.documentElement.classList.contains('filtros-gaveta-aberta'));
  const aberta = () => f.evaluate(() => !!document.querySelector('.filtros-coluna.gaveta-aberta'));
  await abrir.first().click();
  const foco = await f.evaluate(() => document.activeElement && document.activeElement.classList.contains('filtros-coluna-titulo'));
  notas.push(foco ? 'foco no título ao abrir' : 'ERRO foco não entrou na gaveta');
  await p.waitForTimeout(300);
  for (let i = 0; i < 40; i++) await p.keyboard.press('Tab');
  const dentro = await f.evaluate(() => !!document.activeElement.closest('.filtros-coluna'));
  await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Shift+Tab');
  const dentro2 = await f.evaluate(() => !!document.activeElement.closest('.filtros-coluna'));
  notas.push(dentro && dentro2 ? 'Tab preso na gaveta' : 'ERRO Tab saiu da gaveta');
  await f.evaluate(() => document.activeElement.blur());
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  notas.push(!await aberta() && !await travada() ? 'Esc fecha com foco fora' : 'ERRO Esc com foco fora não fechou');
  await abrir.first().click(); await p.waitForTimeout(300);
  await f.evaluate(() => { location.hash = '#gaveta-teste'; });
  await p.waitForTimeout(300);
  notas.push(!await travada() ? 'trocar de seção solta a rolagem' : 'ERRO trocar de seção deixou a página travada');
  await f.evaluate(() => { history.back(); }); // volta para a seção dos filtros
  await p.waitForTimeout(800);
  if (await abrir.first().isVisible()) {
    await abrir.first().click(); await p.waitForTimeout(300);
    await f.evaluate(() => { document.querySelector('.layout-filtros').style.display = 'none'; });
    await p.waitForTimeout(300);
    notas.push(!await travada() ? 'seção escondida solta a rolagem' : 'ERRO seção escondida deixou a página travada');
    await f.evaluate(() => { document.querySelector('.layout-filtros').style.display = ''; });
  }
  return notas;
}

// Tela ativa da casca (iframe .casca-tela.ativa) ou a própria página (admin).
// Topo com conta de nome comprido (exemplo): o caso que vazava 52 px no iPad ao vivo (26/12).
function nomeComprido() {
  const nome = document.querySelector('#header-user-nome, .topo-conta .header-usuario-nome');
  if (nome) nome.textContent = 'Nome Comprido de Exemplo da Silva Santos';
  const empresa = document.querySelector('#header-badge-empresa, .topo-conta .header-badge:not(.header-badge-plano)');
  if (empresa) empresa.textContent = 'EMPRESA DE EXEMPLO COMERCIO LTDA';
  const plano = document.querySelector('#header-badge-plano, .topo-conta .header-badge-plano');
  if (plano) plano.textContent = 'Dono (ilimitado)';
}

async function quadro(p, tela) {
  const el = await p.$('iframe.casca-tela.ativa');
  const f = el ? await el.contentFrame() : p.mainFrame();
  await f.waitForLoadState('load');
  await f.evaluate(nomeComprido);
  if (tela && tela.clique) { await f.getByText(tela.clique, { exact: true }).first().click(); await p.waitForTimeout(800); } // aba onde ficam os filtros
  return f;
}

// Contexto com sessão falsa e Supabase simulado (também usado por sondas avulsas: require deste arquivo).
async function contexto(nav, largura = 1440) {
  const ctx = await nav.newContext({ viewport: { width: largura, height: 900 }, locale: 'pt-BR' });
  await ctx.addInitScript(([s]) => { try { localStorage.setItem('sb-lsqjamqvmrcyrvowndiu-auth-token', s); } catch { /* sem armazenamento */ } }, [JSON.stringify(SESSAO)]);
  await ctx.route(/supabase\.co\//, respostaSupabase);
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  return ctx;
}
module.exports = { servidor, contexto, medir, quadro, gaveta };

if (require.main === module) (async () => {
  const srv = await servidor();
  const SITE = `http://127.0.0.1:${srv.address().port}`;
  const nav = await chromium.launch({ channel: process.env.NAVEGADOR || 'msedge', headless: true });
  const relatorio = [];
  for (const tela of TELAS.filter((t) => !SO || SO.includes(t.id))) {
    const ctx = await contexto(nav);
    const p = await ctx.newPage();
    const erros = [];
    p.on('pageerror', (e) => erros.push('pageerror: ' + e.message.slice(0, 160)));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|fonts\./.test(m.text())) erros.push('console: ' + m.text().slice(0, 160)); });
    const linha = { tela: tela.id, medidas: {}, filtros: [], erros };
    try {
      for (const [w, h] of LARGURAS) {
        await p.setViewportSize({ width: w, height: h });
        await p.goto('about:blank');
        await p.goto(SITE + tela.url, { waitUntil: 'load', timeout: 30000 });
        await p.waitForTimeout(2500);
        const f = await quadro(p, tela);
        if (process.env.DESCOBRIR) linha.candidatos = await f.evaluate(descobrir);
        linha.medidas[w + 'x' + h] = await f.evaluate(medir);
        const alvo = f.locator('.filtros-coluna:visible, .barra-filtros:visible').first();
        const caminho = path.join(PRINTS, `${tela.id}-${w}.png`);
        if (await alvo.count()) await alvo.scrollIntoViewIfNeeded().catch(() => {});
        await p.screenshot({ path: caminho });
        // Gaveta: abre, mede e fotografa aberta.
        const abrir = f.locator('.filtros-abrir:visible');
        if (await abrir.count()) {
          await abrir.first().click(); await p.waitForTimeout(350);
          linha.medidas[w + 'x' + h + ' gaveta'] = await f.evaluate(medir);
          await p.screenshot({ path: path.join(PRINTS, `${tela.id}-${w}-gaveta.png`) });
          await p.keyboard.press('Escape'); await p.waitForTimeout(300);
        }
      }
      await p.setViewportSize({ width: 1440, height: 900 });
      await p.goto(SITE + tela.url, { waitUntil: 'load', timeout: 30000 });
      await p.waitForTimeout(2500);
      const f = await quadro(p, tela);
      if (process.env.DESCOBRIR) await f.evaluate(descobrir);
      linha.filtros = await exercitar(f, p);
      await p.setViewportSize({ width: 390, height: 844 });
      await p.goto(SITE + tela.url, { waitUntil: 'load', timeout: 30000 });
      await p.waitForTimeout(2500);
      const fc = await quadro(p, tela);
      if (process.env.DESCOBRIR) await fc.evaluate(descobrir);
      linha.filtros.push(...(await exercitar(fc, p)).map((x) => 'celular: ' + x));
      await p.goto('about:blank'); // mesma URL só com # não recarrega: a gaveta aberta pelo exercitar() ficava por cima
      await p.goto(SITE + tela.url, { waitUntil: 'load', timeout: 30000 });
      await p.waitForTimeout(2500);
      linha.filtros.push(...(await gaveta(await quadro(p, tela), p)).map((x) => 'gaveta: ' + x));
    } catch (e) { linha.filtros.push('ERRO: ' + e.message.split('\n')[0]); }
    relatorio.push(linha);
    const prob = Object.entries(linha.medidas).flatMap(([w, m]) => m.problemas.map((x) => `${w}px ${x}`));
    const barras = Object.values(linha.medidas).map((m) => m.barras).join('/');
    const falhou = prob.length || erros.length || linha.filtros.some((x) => /ERRO/.test(x));
    console.log(`${falhou ? 'FALHA' : 'ok   '} ${tela.id.padEnd(17)} barras ${barras}  ${linha.filtros.join('; ')}`);
    for (const x of linha.candidatos || []) console.log('        ? ' + x);
    for (const x of [...prob, ...erros]) console.log('        - ' + x);
    await ctx.close();
  }
  fs.writeFileSync(path.join(PRINTS, 'resultado.json'), JSON.stringify(relatorio, null, 2));
  await nav.close(); srv.close();
  const total = relatorio.reduce((s, l) => s + Object.values(l.medidas).reduce((a, m) => a + m.problemas.length, 0) + l.erros.length + l.filtros.filter((x) => /ERRO/.test(x)).length, 0);
  console.log(total ? `\n${total} problema(s).` : '\nTudo alinhado e funcionando.');
  process.exit(total ? 1 : 0);
})();
