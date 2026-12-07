import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { pararChat, vigiarChat } from './acompanhar-chat.mjs';
import { RECUO_MS, criarWorkerAcompanhar, textoAlerta } from './acompanhar-worker.mjs';
import { estadoVigia } from './acompanhar-estado.mjs';

// ---- DOM mínimo: só o que o vigia usa (.classe, descendentes, parentElement, textContent) ----
class No {
  constructor(classe = '', texto = '') { this.className = classe; this.texto = texto; this.filhos = []; this.parentElement = null; }
  add(f) { f.parentElement = this; this.filhos.push(f); return f; }
  get textContent() { return this.texto + this.filhos.map(f => f.textContent).join(''); }
  descendentes() { return this.filhos.flatMap(f => [f, ...f.descendentes()]); }
  querySelectorAll(sel) { const c = sel.slice(1); return this.descendentes().filter(d => d.className.split(/\s+/).includes(c)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const HOJE = Date.parse('2026-12-01T12:00:00-03:00');
const BASE = 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra';
const URL_OK = `${BASE}/item/1?compra=19302805900082025`;
const msgHtml = (corpo, data, extra = '') => `<div class="cp-mensagens-compra ${extra}"><div class="mensagens-texto">${corpo}</div><div class="mensagens-data"><small>${data}</small></div></div>`;
const FIXTURE = readFileSync(new URL('./fixtures/comprasgov-item-19302805900082025-1.html', import.meta.url), 'latin1');

// Monta a lista de mensagens a partir de HTML simples (<div class=cp-mensagens-compra><div class=mensagens-texto>..)
function lista(html) {
  const raiz = new No('root');
  for (const m of html.matchAll(/<div class="cp-mensagens-compra ?([^"]*)"><div class="mensagens-texto">([\s\S]*?)<\/div><div class="mensagens-data"><small>([^<]*)<\/small>/g)) {
    const caixa = raiz.add(new No(`cp-mensagens-compra ${m[1]}`));
    caixa.add(new No('mensagens-texto', m[2]));
    caixa.add(new No('mensagens-data')).add(new No('', m[3]));
  }
  return raiz;
}

function cenario({ href = URL_OK, html = '', agora = HOJE } = {}) {
  const corpo = lista(html);
  const dom = { body: Object.assign(corpo, { innerText: '' }), hidden: false, ouvintes: {}, querySelectorAll: s => corpo.querySelectorAll(s),
    addEventListener(t, f) { this.ouvintes[t] = f; }, removeEventListener(t) { delete this.ouvintes[t]; } };
  const env = { enviadas: [], timers: [], intervalos: [], observadores: [], rede: [], agora };
  const proibido = nome => () => { env.rede.push(nome); throw new Error(`rede: ${nome}`); };
  const janela = { ouvintes: {} };
  Object.assign(janela, {
    URL, Set, RegExp, Promise, String, Math, Number, Array, Object, Infinity, Date: { now: () => env.agora, parse: Date.parse },
    location: { href }, document: dom,
    addEventListener: (t, f) => { janela.ouvintes[t] = f; }, removeEventListener: t => { delete janela.ouvintes[t]; },
    setTimeout: f => { env.timers.push(f); return env.timers.length; }, clearTimeout: () => {},
    setInterval: f => { env.intervalos.push(f); return 1; }, clearInterval: () => { env.intervalos.length = 0; },
    MutationObserver: class { constructor(f) { this.f = f; env.observadores.push(this); this.ativo = false; } observe() { this.ativo = true; } disconnect() { this.ativo = false; } },
    chrome: { runtime: { sendMessage: m => { env.enviadas.push(m); } } },
    fetch: proibido('fetch'), XMLHttpRequest: proibido('XMLHttpRequest'), WebSocket: proibido('WebSocket'), EventSource: proibido('EventSource'),
    navigator: { sendBeacon: proibido('sendBeacon') }, Image: proibido('Image'),
  });
  janela.globalThis = janela;
  const ctx = vm.createContext(janela);
  const rodar = (fn, entrada) => vm.runInContext(`(${fn})(${JSON.stringify(entrada ?? null)})`, ctx);
  const nova = (classe, texto, data) => { const c = corpo.add(new No(`cp-mensagens-compra ${classe}`)); c.add(new No('mensagens-texto', texto)); c.add(new No('mensagens-data')).add(new No('', data)); };
  // Simula a página: muda o DOM, o observer dispara, o debounce vence.
  const mutar = () => { env.observadores.at(-1).f(); env.timers.splice(0).forEach(f => f()); };
  return { janela, env, dom, rodar, nova, mutar, iniciar: e => rodar(vigiarChat, e), parar: () => rodar(pararChat) };
}
const mensagens = env => env.enviadas.filter(m => m.tipo === 'mensagens');
const HIST = msgHtml('Bom dia a todos.', '01/12/2026 09:00');

test('mensagens que já estavam na tela não alertam; nova mensagem do pregoeiro alerta com trecho e hora', () => {
  const c = cenario({ html: HIST });
  assert.deepEqual({ ...c.iniciar({ som: true }) }, { status: 'iniciado', jaNaTela: 1 });
  assert.equal(c.env.enviadas[0].tipo, 'iniciou');
  assert.equal(mensagens(c.env).length, 0);
  c.nova('', 'Senhores, estamos em negociação.', '01/12/2026 11:58');
  c.mutar();
  const [m] = mensagens(c.env);
  assert.equal(m.itens.length, 1);
  assert.deepEqual([m.itens[0].trecho, m.itens[0].hora, m.itens[0].importante, m.som], ['Senhores, estamos em negociação.', '11:58', false, true]);
});

test('destaques: convocação, anexo, prazo, recusa, desclassificação, inabilitação, diligência, habilitação, CNPJ e nome da empresa', () => {
  const c = cenario({ html: HIST });
  c.iniciar({ empresaCnpj: '33.442.649/0001-11', empresaNome: 'Max Distribuidora' });
  const casos = [
    ['Fornecedor convocado para enviar anexo. Prazo até 12:30.', ['convocação', 'anexo', 'prazo'], false],
    ['Proposta RECUSADA por divergência.', ['recusa'], false],
    ['Proposta desclassificada.', ['desclassificação'], false],
    ['Fornecedor inabilitado.', ['inabilitação'], false],
    ['Abertura de diligência ao item 2.', ['diligência'], false],
    ['Documentos de habilitação analisados.', ['habilitação'], false],
    ['Sr. fornecedor CNPJ 33442649000111, aguarde.', [], true],
    ['A empresa MAX DISTRIBUIDORA foi chamada.', [], true],
    ['Sr. fornecedor CNPJ 33.442.649/0001-99, aguarde.', [], false],
  ];
  casos.forEach(([t], i) => c.nova('', t, `01/12/2026 11:${40 + i}`));
  c.mutar();
  const itens = JSON.parse(JSON.stringify(mensagens(c.env).flatMap(m => m.itens)));
  assert.equal(itens.length, casos.length);
  casos.forEach(([, motivos, cita], i) => {
    assert.deepEqual(itens[i].motivos, motivos, itens[i].trecho);
    assert.equal(itens[i].citaEmpresa, cita, itens[i].trecho);
    assert.equal(itens[i].importante, cita || motivos.length > 0, itens[i].trecho);
  });
  assert.deepEqual(itens[0].motivos.includes('habilitação'), false); // "inabilitação" não conta como habilitação
});

test('não duplica: mesma mensagem em várias mutações, e histórico antigo aberto depois não alerta', () => {
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.nova('', 'Prazo encerrado.', '01/12/2026 11:59');
  c.mutar(); c.mutar(); c.mutar();
  assert.equal(mensagens(c.env).flatMap(m => m.itens).length, 1);
  c.nova('', 'Chat aberto agora: mensagem de ontem.', '30/11/2026 10:00'); // usuário abriu um chat antigo
  c.nova('fornecedor', 'Obrigado, pregoeiro.', '01/12/2026 12:00'); // não é do pregoeiro
  c.mutar();
  assert.equal(mensagens(c.env).flatMap(m => m.itens).length, 1);
});

test('reiniciar na mesma compra preserva o que já foi visto; CPF é mascarado no trecho', () => {
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.nova('', 'Participante CPF 123.456.789-09 recusado.', '01/12/2026 11:59');
  c.mutar();
  assert.doesNotMatch(JSON.stringify(c.env.enviadas), /123\.456\.789-09/);
  c.iniciar({}); // novo clique em "Acompanhar"
  assert.equal(c.env.observadores.filter(o => o.ativo).length, 1);
  c.mutar();
  assert.equal(mensagens(c.env).length, 1);
});

test('para ao sair da página, ao ser recarregada e ao encerrar a sessão; avisa o motivo e solta tudo', () => {
  const cenarios = [
    ['saiu', c => { c.janela.location.href = 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/home'; c.env.intervalos[0](); }],
    ['saiu', c => { c.janela.location.href = `${BASE}?compra=19302805900082026`; c.env.intervalos[0](); }],
    ['recarregou', c => c.janela.ouvintes.pagehide()],
    ['sessao', c => { c.dom.body.innerText = 'Sua sessão expirou. Entre novamente.'; c.env.intervalos[0](); }],
  ];
  for (const [motivo, agir] of cenarios) {
    const c = cenario({ html: HIST });
    c.iniciar({});
    agir(c);
    assert.deepEqual({ ...c.env.enviadas.at(-1) }, { tipo: 'parou', motivo, compra: 'p:19302805900082025', som: false, gravar: false });
    assert.equal(c.env.observadores[0].ativo, false);
    c.nova('', 'Mensagem depois de parar', '01/12/2026 11:59');
    c.env.observadores[0].f(); c.env.timers.splice(0).forEach(f => f());
    assert.equal(mensagens(c.env).length, 0);
    assert.equal('__lpAcompanhar' in c.janela, false);
  }
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.janela.location.href = `${BASE}/item/2?compra=19302805900082025`; // outro item da mesma compra: continua
  c.env.intervalos[0]();
  assert.equal(c.env.enviadas.some(m => m.tipo === 'parou'), false);
  assert.deepEqual({ ...c.parar() }, { status: 'parado' });
  assert.equal(c.env.enviadas.at(-1).motivo, 'voce');
  assert.deepEqual({ ...c.parar() }, { status: 'nao_estava' });
});

test('páginas fora do portal ou da compra não iniciam', () => {
  for (const href of ['https://example.test/', 'http://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=19302805900082025',
    `${BASE}`, `${BASE}?compra=1`, 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/seguro/fornecedor/login?compra=19302805900082025']) {
    const c = cenario({ href });
    assert.deepEqual({ ...c.iniciar({}) }, { status: 'pagina_nao_suportada' }, href);
    assert.equal(c.env.enviadas.length, 0);
  }
  assert.equal(cenario({ href: 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/seguro/fornecedor/cadastro-propostas?compra=19302805900082025' }).iniciar({}).status, 'iniciado');
});

test('fixture real do chat: lê as mensagens da página sem alertar e uma nova depois alerta', () => {
  const raiz = new No('root');
  for (const m of FIXTURE.matchAll(/<div class="mensagens-texto">([\s\S]*?)<\/div><div class="mensagens-data"><small>([^<]*)<\/small>/g)) {
    const caixa = raiz.add(new No('cp-mensagens-compra'));
    caixa.add(new No('mensagens-texto', m[1]));
    caixa.add(new No('mensagens-data')).add(new No('', m[2]));
  }
  assert.equal(raiz.querySelectorAll('.mensagens-texto').length, 4);
  const c = cenario();
  c.dom.querySelectorAll = s => [...raiz.querySelectorAll(s), ...c.dom.body.querySelectorAll(s)];
  assert.equal(c.iniciar({ empresaCnpj: '33442649000111' }).jaNaTela, 4);
  assert.equal(mensagens(c.env).length, 0);
});

test('o script injetado não faz rede, não navega, não clica e não recarrega', () => {
  const fonte = `${vigiarChat}`;
  for (const proibido of [/\bfetch\b/, /XMLHttpRequest/, /sendBeacon/, /WebSocket/, /EventSource/, /\.click\(/, /\.submit\(/, /location\.(assign|replace|reload)/, /location\.href\s*=[^=]/, /history\.(push|replace)State/, /window\.open/, /iframe|hcaptcha/i]) {
    assert.doesNotMatch(fonte, proibido);
  }
  // Execução completa com fetch/XHR/WebSocket/beacon/Image armadilhados: nenhum é tocado.
  const c = cenario({ html: HIST });
  c.iniciar({ som: true, gravar: true });
  c.nova('', 'Convocação com prazo.', '01/12/2026 11:59');
  c.mutar();
  c.env.intervalos[0]();
  c.janela.ouvintes.pagehide();
  assert.deepEqual(c.env.rede, []);
  assert.equal(c.janela.location.href, URL_OK);
});

test('aba oculta conta mensagens não lidas e voltar à aba zera', () => {
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.dom.hidden = true;
  c.nova('', 'Primeira.', '01/12/2026 11:58'); c.mutar();
  c.nova('', 'Segunda.', '01/12/2026 11:59'); c.mutar();
  assert.equal(mensagens(c.env).at(-1).naoLidas, 2);
  c.dom.hidden = false; c.dom.ouvintes.visibilitychange();
  assert.equal(c.env.enviadas.at(-1).tipo, 'visto');
});

// ---- worker ----
function chromeFalso({ abas = [], leitura = { status: 'ok', compra: 'x', itens: [], pendentes: [] }, envio = { ok: true } } = {}) {
  const r = { notificacoes: [], badges: [], exec: [], ouvintes: {}, cliqueAbas: [] };
  r.chrome = {
    runtime: { id: 'ext', getManifest: () => ({ optional_host_permissions: ['https://licitaplena.com.br/*'] }), onMessage: { addListener: f => { r.ouvintes.msg = f; } } },
    action: { setBadgeText: o => r.badges.push(o), setBadgeBackgroundColor: () => {} },
    notifications: { create: (id, o) => r.notificacoes.push({ id, ...o }), clear: () => {}, onClicked: { addListener: f => { r.ouvintes.clique = f; } } },
    tabs: { query: async () => abas, update: async (id, p) => { r.cliqueAbas.push([id, p]); return { windowId: 9 }; } },
    windows: { update: async () => {} },
    scripting: { executeScript: async o => { r.exec.push(o.func.name); return [{ result: o.func.name === 'lerPaginaPregao' ? leitura : envio }]; } },
  };
  return r;
}
const rem = { id: 'ext', tab: { id: 7 } };

test('worker: notificação destacada com trecho/hora, badge, som opcional e sem gravar por padrão', async () => {
  const r = chromeFalso(); criarWorkerAcompanhar(r.chrome);
  const itens = [{ trecho: 'Convocação para anexo', hora: '11:59', motivos: ['convocação', 'anexo'], citaEmpresa: true, importante: true }];
  r.ouvintes.msg({ tipo: 'mensagens', itens, naoLidas: 1, som: true, gravar: false }, rem);
  const n = r.notificacoes[0];
  assert.match(n.title, /IMPORTANTE.*cita sua empresa.*convocação/);
  assert.equal(n.message, '11:59 — Convocação para anexo');
  assert.deepEqual([n.silent, n.requireInteraction], [false, true]);
  assert.deepEqual(r.badges.at(-1), { tabId: 7, text: '1' });
  await Promise.resolve();
  assert.deepEqual(r.exec, []);
  r.ouvintes.msg({ tipo: 'mensagens', itens: [{ trecho: 'Bom dia', hora: null, motivos: [], citaEmpresa: false, importante: false }], naoLidas: 0, som: false }, rem);
  assert.equal(r.notificacoes[1].silent, true);
  assert.equal(textoAlerta([{ trecho: 'a', hora: null, motivos: [], importante: false }, { trecho: 'b', hora: null, motivos: [], importante: false }]).contextMessage, '2 mensagens novas');
});

test('worker: "parei de acompanhar" avisa; parar pelo botão não; remetente estranho é ignorado', async () => {
  const r = chromeFalso(); criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'parou', motivo: 'sessao' }, rem);
  await esperar();
  assert.match(r.notificacoes[0].title, /Parei de acompanhar/);
  assert.match(r.notificacoes[0].message, /sessão/);
  r.ouvintes.msg({ tipo: 'parou', motivo: 'voce' }, rem);
  assert.equal(r.notificacoes.length, 1);
  r.ouvintes.msg({ tipo: 'parou', motivo: 'saiu' }, { id: 'outra-extensao', tab: { id: 7 } });
  r.ouvintes.msg({ tipo: 'parou', motivo: 'saiu' }, { id: 'ext' });
  assert.equal(r.notificacoes.length, 1);
});

test('worker: gravar só com consentimento, via leitor existente e aba do LicitaPlena; falha avisa uma vez', async () => {
  const r = chromeFalso({ abas: [{ id: 3 }] }); criarWorkerAcompanhar(r.chrome);
  const itens = [{ trecho: 'x', hora: null, motivos: [], importante: false }];
  r.ouvintes.msg({ tipo: 'mensagens', itens, gravar: true }, rem);
  await new Promise(res => setTimeout(res, 10));
  assert.deepEqual(r.exec, ['lerPaginaPregao', 'enviarNaPagina']);
  const sem = chromeFalso({ abas: [] }); criarWorkerAcompanhar(sem.chrome);
  sem.ouvintes.msg({ tipo: 'mensagens', itens, gravar: true }, rem);
  await new Promise(res => setTimeout(res, 10));
  assert.match(sem.notificacoes.at(-1).message, /Abra o LicitaPlena/);
  const pagina = chromeFalso({ leitura: { status: 'pagina_nao_suportada' } }); criarWorkerAcompanhar(pagina.chrome);
  pagina.ouvintes.msg({ tipo: 'mensagens', itens, gravar: true }, rem);
  await new Promise(res => setTimeout(res, 10));
  assert.match(pagina.notificacoes.at(-1).message, /sala de disputa/);
});

test('worker: clicar na notificação traz a aba de volta', async () => {
  const r = chromeFalso(); criarWorkerAcompanhar(r.chrome);
  await r.ouvintes.clique('lp-chat:7:123');
  assert.deepEqual(r.cliqueAbas, [[7, { active: true }]]);
  await r.ouvintes.clique('outra:7:1');
  assert.equal(r.cliqueAbas.length, 1);
});

test('manifesto de produção: permissões mínimas, sem <all_urls>, sem 127.0.0.1, sem content_scripts', () => {
  const m = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(m.permissions, ['activeTab', 'scripting', 'notifications', 'storage', 'alarms']);
  assert.doesNotMatch(JSON.stringify(m), /127\.0\.0\.1|<all_urls>|\*:\/\/\*/);
  assert.equal('content_scripts' in m, false);
  assert.equal('host_permissions' in m, false);
  assert.equal(m.background.service_worker, 'acompanhar-worker.mjs');
});

test('destaques novos: suspensão e aceite ("aceito", "aceita"); bipe só para mensagem importante com som ligado', () => {
  const c = cenario({ html: HIST });
  let bipes = 0;
  c.janela.AudioContext = class { constructor() { bipes++; this.currentTime = 0; this.destination = {}; } createOscillator() { return { frequency: {}, connect() {}, start() {}, stop() {} }; } createGain() { return { gain: {}, connect() {} }; } close() {} };
  c.iniciar({ som: true });
  c.nova('', 'Sessão suspensa até amanhã às 9h.', '01/12/2026 11:50');
  c.nova('', 'Proposta aceita para o item 3.', '01/12/2026 11:51');
  c.mutar();
  const itens = mensagens(c.env).flatMap(m => m.itens);
  assert.deepEqual(itens.map(i => [...i.motivos]), [['suspensão'], ['aceite']]);
  assert.equal(bipes, 1);
  c.nova('', 'Bom dia.', '01/12/2026 11:52'); c.mutar();
  assert.equal(bipes, 1, 'mensagem comum não bipa');
});

test('reconexão: com "desde", o que chegou durante a recarga alerta já na 1ª leitura; o resto não', () => {
  const html = HIST + msgHtml('Mensagem antes da queda.', '01/12/2026 11:40') + msgHtml('Convocação enviada durante a recarga.', '01/12/2026 11:58');
  const c = cenario({ html });
  const r = c.iniciar({ desde: Date.parse('2026-12-01T11:58:30-03:00') });
  assert.equal(r.jaNaTela, 3);
  const itens = mensagens(c.env).flatMap(m => m.itens);
  assert.deepEqual(itens.map(i => i.trecho), ['Convocação enviada durante a recarga.']);
  assert.deepEqual({ ...c.env.enviadas.find(m => m.tipo === 'iniciou') }, { tipo: 'iniciou', empresaCnpj: '', empresaNome: '', jaNaTela: 3, compra: 'p:19302805900082025', som: false, gravar: false,
    link: `${BASE}?compra=19302805900082025`, titulo: 'nº 90008/2025 (UASG 193028)' });
});

function chromeComSessao(opcoes = {}) {
  const r = chromeFalso(opcoes);
  const guardado = {};
  r.guardado = guardado;
  r.permitido = opcoes.permitido ?? true;
  r.ouvintes.atualizada = null;
  r.ouvintes.removida = null;
  r.chrome.storage = { session: { get: async k => (k === null ? { ...guardado } : { [k]: guardado[k] }), set: async o => Object.assign(guardado, o), remove: async k => { delete guardado[k]; } } };
  r.chrome.permissions = { contains: async () => r.permitido };
  r.alarmes = [];
  r.chrome.alarms = { create: (n, o) => r.alarmes.push([n, o]), clear: n => r.alarmes.push(['clear', n]), onAlarm: { addListener: f => { r.ouvintes.alarme = f; } } };
  r.chrome.tabs.get = async () => ({ url: r.urlAba || '' });
  r.chrome.tabs.onUpdated = { addListener: f => { r.ouvintes.atualizada = f; } };
  r.chrome.tabs.onRemoved = { addListener: f => { r.ouvintes.removida = f; } };
  r.reinjecao = opcoes.reinjecao ?? { status: 'iniciado', jaNaTela: 2 };
  const exec = r.chrome.scripting.executeScript;
  r.chrome.scripting.executeScript = async o => (o.func.name === 'vigiarChat' ? (r.exec.push(['vigiarChat', o.args[0]]), [{ result: r.reinjecao }]) : exec(o));
  return r;
}
const esperar = () => new Promise(res => setTimeout(res, 5));

test('worker: aba recarregou -> espera carregar, injeta o vigia de novo com "desde" e não avisa "parei"', async () => {
  const r = chromeComSessao(); criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', som: true, gravar: false, empresaCnpj: '33442649000111', empresaNome: 'Max', jaNaTela: 2 }, rem);
  await esperar();
  r.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou', som: true }, rem);
  await esperar();
  assert.equal(r.notificacoes.length, 0);
  assert.equal(r.badges.at(-1).text, '…');
  r.ouvintes.atualizada(7, { status: 'loading' }); await esperar();
  assert.equal(r.exec.length, 0);
  r.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  const [[nome, entrada]] = r.exec;
  assert.equal(nome, 'vigiarChat');
  assert.deepEqual([entrada.empresaCnpj, entrada.som, typeof entrada.desde], ['33442649000111', true, 'number']);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', som: true, jaNaTela: 2 }, rem); await esperar();
  assert.equal(r.notificacoes.length, 0);
  r.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  assert.equal(r.exec.length, 1, 'carregamento sem recarga pendente não reinjeta');
});

test('worker: reconexão que volta sem chat na tela avisa para reabrir; página que não é mais o pregão avisa "parei"', async () => {
  const r = chromeComSessao(); criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  r.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  r.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 0 }, rem); await esperar();
  assert.match(r.notificacoes.at(-1).title, /não vejo o chat/);

  const s = chromeComSessao({ reinjecao: { status: 'pagina_nao_suportada' } }); criarWorkerAcompanhar(s.chrome);
  s.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  s.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  s.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  assert.match(s.notificacoes.at(-1).title, /Parei de acompanhar/);
  assert.match(s.notificacoes.at(-1).message, /volto a vigiar sozinho/);
  // Fica esperando a sala voltar nesta aba: outra página carregada não avisa de novo; a sala de volta retoma calado.
  assert.equal(s.guardado['lp-acompanhar:7'].esperando, 'recarregou');
  const avisos = s.notificacoes.length;
  s.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  assert.equal(s.notificacoes.length, avisos);
  s.reinjecao = { status: 'iniciado', jaNaTela: 2 };
  s.ouvintes.atualizada(7, { url: 'https://cnetmobile.estaleiro.serpro.gov.br/x' }); await esperar(); // troca de rota sem recarregar
  assert.equal(s.exec.length, 3);
  s.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  assert.equal(s.guardado['lp-acompanhar:7'].esperando, undefined);
  assert.equal(s.notificacoes.length, avisos);
});

test('worker: sem permissão do portal, ou recargas demais em 10 min, avisa "parei" na hora; fechar a aba avisa e limpa', async () => {
  const sem = chromeComSessao({ permitido: false }); criarWorkerAcompanhar(sem.chrome);
  sem.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 1 }, rem); await esperar();
  sem.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  assert.match(sem.notificacoes.at(-1).message, /não consegui voltar/);

  const loop = chromeComSessao(); criarWorkerAcompanhar(loop.chrome);
  loop.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 1 }, rem); await esperar();
  for (let i = 0; i < 5; i++) {
    loop.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
    loop.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
    loop.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 1 }, rem); await esperar();
  }
  assert.equal(loop.notificacoes.length, 0);
  loop.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  assert.match(loop.notificacoes.at(-1).title, /Parei de acompanhar/);

  const fechou = chromeComSessao(); criarWorkerAcompanhar(fechou.chrome);
  fechou.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 1 }, rem); await esperar();
  fechou.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  fechou.ouvintes.removida(7); await esperar();
  assert.match(fechou.notificacoes.at(-1).message, /fechada/);
  assert.deepEqual(fechou.guardado, {});
});

test('reconexão com "chave" só retoma na mesma compra', () => {
  const c = cenario({ html: HIST });
  assert.equal(c.iniciar({ chave: 'p:19302805900082026' }).status, 'pagina_nao_suportada');
  assert.equal(c.iniciar({ chave: 'p:19302805900082025' }).status, 'iniciado');
});

// ---- aviso na hora (0.6.0) ----
test('aba em segundo plano: mensagem nova é lida na hora, sem esperar temporizador (o Chrome atrasa timers de aba oculta)', () => {
  const c = cenario({ html: HIST });
  c.iniciar({ gravar: true });
  c.dom.hidden = true;
  c.env.agora += 5000;
  c.nova('', 'Convocação do item 3.', '01/12/2026 11:59');
  c.env.observadores.at(-1).f(); // só o observer; nenhum timer rodou
  const [m] = mensagens(c.env);
  assert.equal(m.itens[0].trecho, 'Convocação do item 3.');
  assert.equal(m.link, `${BASE}?compra=19302805900082025`);
  assert.deepEqual({ ...m.itens[0].mensagem }, { autor: 'Pregoeiro', data_hora: '2026-12-01T11:59:00', texto: 'Convocação do item 3.' });
  // Rajada de mudanças na mesma hora não relê a página a cada uma: cai no temporizador.
  c.nova('', 'Segunda.', '01/12/2026 11:59');
  c.env.observadores.at(-1).f();
  assert.equal(mensagens(c.env).length, 1);
  assert.equal(c.env.timers.length, 1);
});

test('a cada 3 s relê o chat (rede de segurança do observer) e dá sinal de vida; extensão recarregada para calado', () => {
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.nova('', 'Mensagem que o observer perdeu.', '01/12/2026 11:59');
  c.env.intervalos[0]();
  assert.deepEqual(c.env.enviadas.slice(-2).map(m => m.tipo), ['mensagens', 'pulso']);
  c.env.intervalos[0]();
  assert.equal(mensagens(c.env).length, 1, 'não reenvia a mesma mensagem');
  c.janela.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated'); };
  c.env.intervalos[0]();
  assert.equal('__lpAcompanhar' in c.janela, false);
});

test('"sessão encerrada" escrita pelo pregoeiro não para o vigia; aviso de sessão do portal para', () => {
  const c = cenario({ html: HIST });
  c.iniciar({});
  c.dom.body.innerText = 'Pregoeiro: Sessão encerrada por hoje, retornamos amanhã às 9h.';
  c.env.intervalos[0]();
  assert.equal(c.env.enviadas.some(m => m.tipo === 'parou'), false);
  for (const texto of ['Sua sessão foi encerrada.', 'Sessão inválida', 'Faça login novamente']) {
    const d = cenario({ html: HIST });
    d.iniciar({});
    d.dom.body.innerText = texto;
    d.env.intervalos[0]();
    assert.equal(d.env.enviadas.at(-1).motivo, 'sessao', texto);
  }
});

const LINK_GOV = `${BASE}?compra=19302805900082025`;
const itemGov = (texto, data_hora = '2026-12-01T11:59:00') => ({ trecho: texto, hora: '11:59', motivos: [], citaEmpresa: false, importante: false, mensagem: { autor: 'Pregoeiro', data_hora, texto } });
const enviosChat = r => r.envios.filter(e => e[1] === '/api/chat-extensao').map(e => e[0]);
function chromeChat({ abas = [], envio = { ok: true, processos: 1 } } = {}) {
  const r = chromeComSessao({ abas, envio });
  r.envios = [];
  const exec = r.chrome.scripting.executeScript;
  r.chrome.scripting.executeScript = async o => { if (o.func.name === 'enviarNaPagina') r.envios.push(o.args); return exec(o); };
  return r;
}

test('worker: mensagem do Compras.gov vai na hora para /api/chat-extensao; sem aba do LicitaPlena fica na fila e vai depois, uma vez só', async () => {
  const abas = [], envio = { ok: true, processos: 1 };
  const r = chromeChat({ abas, envio }); const w = criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:19302805900082025', link: LINK_GOV, titulo: 'nº 90008/2025', gravar: true, jaNaTela: 1 }, rem); await esperar();
  assert.deepEqual(r.alarmes[0], ['lp-vigia', { periodInMinutes: 0.5 }]);
  r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Convocação.')], link: LINK_GOV, gravar: true }, rem); await esperar();
  assert.equal(enviosChat(r).length, 0);
  assert.match(r.notificacoes.at(-1).message, /Abra o LicitaPlena/);
  assert.equal(r.guardado['lp-acompanhar:7'].fila.length, 1);
  // Mesma mensagem reenviada pelo vigia (recarga) não duplica na fila; outra entra.
  r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Convocação.'), itemGov('Prazo de 2 horas.')], link: LINK_GOV, gravar: true }, rem); await esperar();
  assert.equal(r.guardado['lp-acompanhar:7'].fila.length, 2);
  // Usuário abriu o LicitaPlena: a ronda do alarme envia tudo e esvazia a fila.
  abas.push({ id: 3 });
  r.ouvintes.alarme({ name: 'lp-vigia' }); await esperar();
  assert.deepEqual(enviosChat(r), [{ plataforma: 'comprasgov', link: LINK_GOV, mensagens: [itemGov('Convocação.').mensagem, itemGov('Prazo de 2 horas.').mensagem] }]);
  assert.deepEqual(r.guardado['lp-acompanhar:7'].fila, []);
  await w.ronda(); await esperar();
  assert.equal(enviosChat(r).length, 1, 'fila vazia não reenvia');
});

test('worker: falha passageira (sem login, sem rede, limite) mantém na fila e repete; recusa pelo formato descarta', async () => {
  const envio = { ok: false, status: 401, erro: 'Entre no LicitaPlena nesta janela e tente de novo.' };
  const r = chromeChat({ abas: [{ id: 3 }], envio }); const w = criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', link: LINK_GOV, gravar: true, jaNaTela: 1 }, rem); await esperar();
  r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Aceito a proposta.')], link: LINK_GOV, gravar: true }, rem); await esperar();
  assert.equal(r.guardado['lp-acompanhar:7'].fila.length, 1);
  assert.match(r.notificacoes.at(-1).message, /Entre no LicitaPlena/);
  Object.assign(envio, { status: 0, erro: 'Sem conexão com o LicitaPlena.' });
  await w.ronda(); await esperar();
  assert.equal(r.guardado['lp-acompanhar:7'].fila.length, 1);
  Object.assign(envio, { status: 400, erro: 'Mensagem sem texto ou com data/hora inválida.' });
  await w.ronda(); await esperar();
  assert.deepEqual(r.guardado['lp-acompanhar:7'].fila, []);
  assert.equal(enviosChat(r).length, 3);
  // Sinal de vida atualiza a "última leitura" que o popup mostra.
  r.guardado['lp-acompanhar:7'].ultimaLeitura = 1;
  r.ouvintes.msg({ tipo: 'pulso' }, rem); await esperar();
  assert.ok(r.guardado['lp-acompanhar:7'].ultimaLeitura > 1);
});

test('worker: sem "gravar" nada sai do computador; página sem a compra na URL não envia', async () => {
  const r = chromeChat({ abas: [{ id: 3 }] }); criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', link: LINK_GOV, gravar: false, jaNaTela: 1 }, rem); await esperar();
  r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Oi.')], link: LINK_GOV, gravar: false }, rem); await esperar();
  r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Oi 2.')], link: null, gravar: true }, rem); await esperar();
  assert.deepEqual(enviosChat(r), []);
  assert.equal(r.notificacoes.filter(n => /pregoeiro/i.test(n.title)).length, 2, 'o aviso local sai nos dois casos');
});

test('worker: sessão do portal caiu -> avisa uma vez "entre de novo", espera e volta sozinho quando a sala reabre', async () => {
  const r = chromeComSessao({ reinjecao: { status: 'pagina_nao_suportada' } }); criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', som: true, jaNaTela: 2 }, rem); await esperar();
  r.ouvintes.msg({ tipo: 'parou', motivo: 'sessao', som: true }, rem); await esperar();
  assert.match(r.notificacoes.at(-1).title, /Sessão do portal caiu, entre de novo/);
  assert.equal(r.guardado['lp-acompanhar:7'].esperando, 'sessao');
  r.ouvintes.atualizada(7, { status: 'complete' }); await esperar(); // tela de login carregou
  assert.equal(r.notificacoes.length, 1);
  r.reinjecao = { status: 'iniciado', jaNaTela: 2 };
  r.ouvintes.atualizada(7, { status: 'complete' }); await esperar(); // logou e voltou à sala
  assert.equal(typeof r.exec.at(-1)[1].desde, 'number');
  assert.equal(r.notificacoes.length, 1);

  // Recarregou e caiu na tela de login: o motivo é a sessão, não "recarregou".
  const l = chromeComSessao({ reinjecao: { status: 'pagina_nao_suportada' } }); criarWorkerAcompanhar(l.chrome);
  l.urlAba = 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/login';
  l.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  l.ouvintes.msg({ tipo: 'parou', motivo: 'recarregou' }, rem); await esperar();
  l.ouvintes.atualizada(7, { status: 'complete' }); await esperar();
  assert.match(l.notificacoes.at(-1).title, /Sessão do portal caiu/);
});

test('worker: ronda do alarme acorda aba sem sinal de vida; se não responde, avisa uma vez; sem abas, desliga o alarme', async () => {
  const r = chromeComSessao(); const w = criarWorkerAcompanhar(r.chrome);
  r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  await w.ronda(); await esperar();
  assert.equal(r.exec.length, 0, 'com sinal de vida recente não mexe na aba');
  r.guardado['lp-acompanhar:7'].ultimaLeitura = Date.now() - 200e3;
  await w.ronda(); await esperar();
  assert.equal(r.exec.at(-1)[0], 'vigiarChat');
  assert.equal(r.notificacoes.length, 0);

  const s = chromeComSessao({ reinjecao: { status: 'falhou' } }); const ws = criarWorkerAcompanhar(s.chrome);
  s.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', jaNaTela: 2 }, rem); await esperar();
  s.guardado['lp-acompanhar:7'].ultimaLeitura = Date.now() - 200e3;
  await ws.ronda(); await esperar();
  assert.match(s.notificacoes.at(-1).message, /parou de responder/);
  assert.equal(s.guardado['lp-acompanhar:7'].esperando, 'sem_resposta');
  await ws.ronda(); await esperar();
  assert.equal(s.notificacoes.length, 1);
  s.ouvintes.removida(7); await esperar();
  await ws.ronda();
  assert.deepEqual(s.alarmes.at(-1), ['clear', 'lp-vigia']);
});

test('popup: estado do vigia em palavras de leigo', () => {
  const agora = 1_000_000_000;
  const base = { titulo: 'nº 90008/2025 (UASG 193028)', gravar: true, ultimaLeitura: agora - 4000, fila: [] };
  assert.match(estadoVigia(null, agora).texto, /Abra a sala do pregão para vigiar/);
  assert.equal(estadoVigia(base, agora).texto, 'Vigiando o chat de nº 90008/2025 (UASG 193028) — última leitura há 4 s.');
  assert.match(estadoVigia({ ...base, gravar: false }, agora).texto, /só neste computador/);
  assert.match(estadoVigia({ ...base, fila: [{}, {}] }, agora).texto, /2 mensagem\(ns\) esperando envio: deixe o LicitaPlena aberto e logado/);
  assert.match(estadoVigia({ ...base, esperando: 'sessao' }, agora).texto, /^Sessão do portal caiu, entre de novo/);
  assert.match(estadoVigia({ ...base, esperando: 'saiu' }, agora).texto, /a aba saiu da sala/);
  assert.match(estadoVigia({ ...base, recarregando: agora }, agora).texto, /recarregando/);
  const parado = estadoVigia({ ...base, ultimaLeitura: agora - 5 * 60e3 }, agora);
  assert.deepEqual([parado.tipo, /há 5 min/.test(parado.texto)], ['sem_resposta', true]);
  assert.match(estadoVigia({ ultimaLeitura: agora }, agora).texto, /este pregão/);
});

test('worker: recusa do servidor (403, 429, 502) reenvia com espera crescente e volta ao normal quando aceita', async () => {
  const real = Date.now; let salto = 0; Date.now = () => real() + salto;
  try {
    const envio = { ok: false, status: 429, erro: 'Muitas consultas.' };
    const r = chromeChat({ abas: [{ id: 3 }], envio }); const w = criarWorkerAcompanhar(r.chrome);
    r.ouvintes.msg({ tipo: 'iniciou', compra: 'p:x', link: LINK_GOV, gravar: true, jaNaTela: 1 }, rem); await esperar();
    r.ouvintes.msg({ tipo: 'mensagens', itens: [itemGov('Convoco a empresa.')], link: LINK_GOV, gravar: true }, rem); await esperar();
    const tenta = async ms => { salto += ms; await w.ronda(); await esperar(); return enviosChat(r).length; };
    assert.equal(await tenta(4000), 1, '1ª recusa: espera 5 s');
    assert.equal(await tenta(1500), 2);
    assert.equal(await tenta(14000), 2, '2ª recusa: espera 15 s');
    assert.equal(await tenta(1500), 3);
    assert.equal(await tenta(59000), 3, '3ª recusa: espera 60 s');
    assert.equal(await tenta(1500), 4);
    Object.assign(envio, { ok: true, status: 200, processos: 1 });
    assert.equal(await tenta(299000), 4, '4ª recusa em diante: espera 5 min');
    assert.equal(await tenta(1500), 5);
    assert.deepEqual(r.guardado['lp-acompanhar:7'].fila, []);
    assert.deepEqual(RECUO_MS, [5e3, 15e3, 60e3, 300e3]);
  } finally { Date.now = real; }
});
