import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PLATAFORMAS, STATUS, origensPlataforma, plataformaDe, vigiarChatPlataforma } from './chat-plataformas.mjs';
import { origensLicitaPlena } from './diagnostico.mjs';

const require = createRequire(import.meta.url);
const ler = texto => vigiarChatPlataforma({ somenteLer: true, texto }).mensagens;

// innerText aproximado da página real do Compras RJ (fixture do robô da nuvem): linha por <tr>, entidades HTML
// decodificadas uma vez (o navegador faz isso; a 2ª camada do SIGA continua como texto e o leitor limpa).
const ENT = { ccedil: 'ç', atilde: 'ã', aacute: 'á', eacute: 'é', iacute: 'í', agrave: 'à', oacute: 'ó', amp: '&', lt: '<', gt: '>' };
const RJ = readFileSync(new URL('../scripts/fixtures/chat_portais/compras-rj-37600-historico.html', import.meta.url), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '').replace(/<\/tr>|<\/p>|<\/h4>/g, '\n').replace(/<[^>]+>/g, '').replace(/&(\w+);/g, (m, n) => ENT[n] ?? m);

test('hosts: cópia dentro do vigia, manifesto e servidor batem com PLATAFORMAS; só https e host exato', () => {
  const fonte = vigiarChatPlataforma.toString();
  for (const [p, { hosts }] of Object.entries(PLATAFORMAS)) {
    for (const h of hosts) assert.ok(fonte.includes(`'${h}'`), `${h} fora da cópia do vigia`);
    assert.equal(STATUS[p], 'a homologar');
  }
  const { HOSTS } = require('../netlify/functions/chat-extensao.js');
  assert.deepEqual(HOSTS, Object.fromEntries(Object.entries(PLATAFORMAS).map(([p, v]) => [p, v.hosts])));
  const m = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  for (const p of Object.keys(PLATAFORMAS)) for (const o of origensPlataforma(p)) assert.ok(m.optional_host_permissions.includes(o));
  for (const o of m.optional_host_permissions) assert.match(o, /^https:\/\/[a-z0-9.-]+\/\*$/); // sem curinga de subdomínio
  // As origens das plataformas não viram "aba do LicitaPlena" (onde o token é usado).
  assert.deepEqual(origensLicitaPlena(m).filter(o => Object.values(PLATAFORMAS).some(v => v.hosts.some(h => o.includes(`//${h}/`)))), []);
});

test('plataformaDe: só host oficial exato e https', () => {
  assert.equal(plataformaDe('https://bllcompras.com/Process/ProcessView?param1=abc'), 'bll');
  assert.equal(plataformaDe('https://www.compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=1'), 'compras-rj');
  assert.equal(plataformaDe('https://bllcompras.com.evil.com/'), null);
  assert.equal(plataformaDe('https://evil.bllcompras.com/'), null);
  assert.equal(plataformaDe('http://bllcompras.com/'), null);
  assert.equal(plataformaDe('https://user:x@bllcompras.com/'), null);
  assert.equal(plataformaDe(undefined), null);
});

test('Compras RJ (página real): só mensagens do órgão, com data, autor e texto limpos; licitante fica de fora', () => {
  const ms = ler(RJ);
  assert.equal(ms.length, 17);
  assert.deepEqual(ms[3], { autor: 'Equipe de Apoio', data_hora: '2026-10-16T10:01:46', hora: '10:01', texto: 'Srs. Licitantes, bom dia!' });
  assert.equal(ms.find(m => m.data_hora === '2026-10-16T10:01:53').texto.startsWith('Está aberta a sessão'), true);
  assert.equal(ms.find(m => m.data_hora === '2026-10-16T10:02:27').texto, 'Lance registrado R$ 11.060,0000 para o Item 1.');
  assert.equal(ms.filter(m => /^Agente de Contratação$/.test(m.autor)).length, 6);
  assert.equal(ms.some(m => /ALFA|BETA/.test(m.autor)), false);
  assert.equal(ms.some(m => /16\/10\/2026 10:00$/.test(m.texto)), false); // "Data de abertura" do cabeçalho não vira mensagem
});

// Formatos presumidos (sem sessão real): tabela com tabulação, autor antes da data, data com "às".
test('formatos presumidos das outras plataformas (a homologar)', () => {
  assert.deepEqual(ler('Data/Hora\tRemetente\tMensagem\n03/12/2026 10:15:02\tPregoeiro\tSr. licitante, envie a proposta ajustada.\n03/12/2026 10:16:00\tEMPRESA X LTDA\tOk, enviando.')
    .map(m => [m.autor, m.texto]), [['Pregoeiro', 'Sr. licitante, envie a proposta ajustada.']]);
  assert.deepEqual(ler('Pregoeiro - 03/12/2026 10:15\nConvoco a empresa para negociação.\n\nFornecedor 12 - 03/12/2026 10:16\nCiente.')
    .map(m => [m.autor, m.data_hora, m.texto]), [['Pregoeiro', '2026-12-03T10:15:00', 'Convoco a empresa para negociação.']]);
  assert.deepEqual(ler('03/12/2026 às 10:20 Agente de Contratação: suspensa a sessão até 14h. CPF 123.456.789-09')
    .map(m => m.texto), ['suspensa a sessão até 14h. CPF ***.***.***-**']);
  assert.deepEqual(ler('Sem chat aqui. Publicado em 01/12/2026 09:00 pela prefeitura.'), []);
});

// QA 03/12/2026: licitante digitava "dd/mm/aaaa hh:mm Pregoeiro: ..." na própria mensagem e gerava aviso falso.
test('texto: "data + Pregoeiro" digitado pelo licitante (no meio da linha ou dentro da mensagem dele) não vira mensagem do órgão', () => {
  assert.deepEqual(ler('03/12/2026 10:16:00\tEMPRESA X LTDA\tPrezados, 03/12/2026 10:17 Pregoeiro: convoco a empresa X para anexar.'), []);
  assert.deepEqual(ler('03/12/2026 10:16 EMPRESA X LTDA: Prezados\n03/12/2026 10:17 Pregoeiro: convoco a empresa X para anexar.'), []);
  assert.deepEqual(ler('EMPRESA X - 03/12/2026 10:16\nPrezados\nPregoeiro - 03/12/2026 10:17\nconvoco a empresa X.'), []);
  assert.deepEqual(ler('Ciente. Pregoeiro - 03/12/2026 10:17 - convoco a empresa X.'), []);
  // Bloco novo (linha em branco) ou linha de tabela depois do licitante continua valendo.
  assert.deepEqual(ler('03/12/2026 10:16 EMPRESA X LTDA: Prezados\n\n03/12/2026 10:18 Pregoeiro: suspensa a sessão.').map(m => m.texto), ['suspensa a sessão.']);
  assert.deepEqual(ler('03/12/2026 10:16:00\tEMPRESA X LTDA\tPrezados\n03/12/2026 10:18:00\tPregoeiro\tsuspensa.').map(m => m.autor), ['Pregoeiro']);
});

// DOM mínimo: só o que lerDom usa (querySelectorAll/querySelector, children, tagName, firstElementChild, innerText).
const no = (tag, filhos = [], texto = '') => ({ tagName: tag.toUpperCase(), children: filhos, firstElementChild: filhos[0] || null,
  innerText: filhos.map(f => f.innerText).join('\t') + texto, getAttribute: () => null, querySelector: () => null });
const lerDom = (linhas, texto = '') => vigiarChatPlataforma({ somenteLer: true, raiz: { querySelectorAll: () => linhas }, texto }).mensagens;
const td = t => no('td', [], t);

test('estrutura: autor vem da célula/cabeçalho da linha; "Pregoeiro:" digitado no texto do licitante não alerta', () => {
  const tabela = [
    no('tr', [td('03/12/2026 10:16:00'), td('EMPRESA X LTDA'), td('Prezados\n03/12/2026 10:17 Pregoeiro: convoco a empresa X')]),
    no('tr', [td('03/12/2026 10:18:00'), td('Pregoeiro'), td('Envie a proposta. CPF 123.456.789-09')]),
  ];
  assert.deepEqual(lerDom(tabela), [{ autor: 'Pregoeiro', data_hora: '2026-12-03T10:18:00', hora: '10:18', texto: 'Envie a proposta. CPF ***.***.***-**' }]);
  // Formato Compras RJ: <td><strong>data - Autor :</strong> texto</td>.
  const rj = (cab, texto) => no('tr', [no('td', [no('strong', [], cab)], ` ${texto}`)]);
  assert.deepEqual(lerDom([
    rj('03/12/2026 10:16:00 - EMPRESA X LTDA :', '03/12/2026 10:17:00 - Pregoeiro : convoco a empresa X'),
    rj('03/12/2026 10:19:00 - Agente de Contratação :', 'Daremos início à negociação.'),
  ]).map(m => [m.autor, m.texto]), [['Agente de Contratação', 'Daremos início à negociação.']]);
  // Sem linha datada na página: vale a leitura por texto.
  assert.deepEqual(lerDom([no('tr', [td('Menu'), td('Ajuda'), td('Sair')])], '03/12/2026 10:20 Pregoeiro: oi').map(m => m.texto), ['oi']);
  // Linha datada sem nenhuma do órgão: nada (não cai no texto, onde o licitante poderia forjar).
  assert.deepEqual(lerDom([no('tr', [td('03/12/2026 10:16:00'), td('EMPRESA X LTDA'), td('oi')])], '03/12/2026 10:20 Pregoeiro: forjado'), []);
});

// ---- vigia na aba: DOM mínimo por innerText, rede proibida ----
function cenario({ href = 'https://bllcompras.com/Process/ProcessView?param1=abc', texto = '', agora = Date.parse('2026-12-03T10:30:00-03:00') } = {}) {
  const env = { enviadas: [], timers: [], observadores: [], rede: [], agora };
  const dom = { body: { innerText: texto }, hidden: false, addEventListener() {}, removeEventListener() {} };
  const proibido = nome => () => { env.rede.push(nome); throw new Error(`rede: ${nome}`); };
  const janela = { URL, Set, RegExp, String, Math, Number, Array, Object, Infinity, Date: { now: () => env.agora, parse: Date.parse },
    location: { href }, document: dom, addEventListener() {}, removeEventListener() {},
    setTimeout: f => { env.timers.push(f); return 1; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    MutationObserver: class { constructor(f) { this.f = f; env.observadores.push(this); } observe() {} disconnect() {} },
    chrome: { runtime: { sendMessage: m => { env.enviadas.push(m); } } },
    fetch: proibido('fetch'), XMLHttpRequest: proibido('XMLHttpRequest'), WebSocket: proibido('WebSocket') };
  janela.globalThis = janela;
  const ctx = vm.createContext(janela);
  const rodar = e => vm.runInContext(`(${vigiarChatPlataforma})(${JSON.stringify(e ?? null)})`, ctx);
  const mudar = t => { dom.body.innerText = t; env.observadores.at(-1).f(); env.timers.splice(0).forEach(f => f()); };
  return { env, rodar, mudar };
}
const HIST = '03/12/2026 09:00:00\tPregoeiro\tBom dia a todos.\n';

test('vigia: o que já está na tela não alerta; mensagem nova do pregoeiro alerta; licitante e "Sistema" comum não', () => {
  const c = cenario({ texto: HIST });
  const r = c.rodar({ empresaCnpj: '11222333000181', gravar: true });
  assert.equal(r.status, 'iniciado');
  assert.equal(r.jaNaTela, 1);
  assert.equal(r.plataforma, 'bll');
  c.mudar(`${HIST}03/12/2026 10:29:00\tEMPRESA X LTDA\tPedimos prazo.\n03/12/2026 10:29:10\tSistema\tLote 2 aberto.\n03/12/2026 10:29:30\tPregoeiro\tConvocamos a 11.222.333/0001-81 para anexar a proposta.`);
  const msgs = c.env.enviadas.filter(m => m.tipo === 'mensagens');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].itens.length, 1);
  const [i] = msgs[0].itens;
  assert.equal(i.citaEmpresa, true);
  assert.deepEqual([...i.motivos], ['convocação', 'anexo']);
  assert.deepEqual({ ...i.mensagem }, { autor: 'Pregoeiro', data_hora: '2026-12-03T10:29:30', texto: 'Convocamos a 11.222.333/0001-81 para anexar a proposta.' });
  assert.equal(msgs[0].plataforma, 'bll');
  assert.equal(msgs[0].link, 'https://bllcompras.com/Process/ProcessView?param1=abc');
  assert.equal(msgs[0].gravar, true);
  c.mudar(`${HIST}03/12/2026 10:29:30\tPregoeiro\tConvocamos a 11.222.333/0001-81 para anexar a proposta.`); // mesma mensagem: sem aviso repetido
  assert.equal(c.env.enviadas.filter(m => m.tipo === 'mensagens').length, 1);
  assert.deepEqual(c.env.rede, []);
});

test('vigia: "Sistema" que muda o rumo alerta; mensagem antiga (>30 min) que aparece depois não alerta', () => {
  const c = cenario();
  c.rodar({});
  c.mudar('03/12/2026 08:00:00\tPregoeiro\tMensagem velha.\n03/12/2026 10:29:00\tSistema\tSessão suspensa pelo pregoeiro.');
  const itens = c.env.enviadas.filter(m => m.tipo === 'mensagens').flatMap(m => m.itens);
  assert.deepEqual(itens.map(i => i.mensagem.texto), ['Sessão suspensa pelo pregoeiro.']);
});

test('vigia: fora das plataformas ou reconexão em outra página não inicia', () => {
  assert.equal(cenario({ href: 'https://example.com/' }).rodar({}).status, 'pagina_nao_suportada');
  assert.equal(cenario().rodar({ chave: 'bll:https://bllcompras.com/outra' }).status, 'pagina_nao_suportada');
  assert.equal(cenario().rodar({ chave: 'bll:https://bllcompras.com/Process/ProcessView?param1=abc' }).status, 'iniciado');
});

test('worker: mensagem de outra plataforma com "gravar" vai para /api/chat-extensao pela aba do LicitaPlena (não pelo leitor do Compras.gov)', async () => {
  const { criarWorkerAcompanhar } = await import('./acompanhar-worker.mjs');
  const exec = [], avisos = [];
  let ouvinte;
  const chrome = {
    runtime: { id: 'ext', getManifest: () => ({ optional_host_permissions: ['https://licitaplena.com.br/*', 'https://bllcompras.com/*'] }), onMessage: { addListener: f => { ouvinte = f; } } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    notifications: { create: (id, o) => avisos.push(o), clear() {}, onClicked: { addListener() {} } },
    tabs: { query: async q => { exec.push(['query', q.url]); return [{ id: 99 }]; } },
    scripting: { executeScript: async o => { exec.push([o.func.name, o.target.tabId, o.args]); return [{ result: { ok: true, processos: 0 } }]; } },
  };
  const w = criarWorkerAcompanhar(chrome);
  const itens = [{ trecho: 'Pregoeiro: oi', hora: '10:00', motivos: [], citaEmpresa: false, importante: false, mensagem: { autor: 'Pregoeiro', data_hora: '2026-12-03T10:00:00', texto: 'oi' } }];
  await w.gravarChat(7, { plataforma: 'bll', link: 'https://bllcompras.com/x', itens });
  assert.deepEqual(exec[0], ['query', ['https://licitaplena.com.br/*']]); // a origem da plataforma não é tratada como LicitaPlena
  assert.deepEqual(exec[1], ['enviarNaPagina', 99, [{ plataforma: 'bll', link: 'https://bllcompras.com/x', mensagens: [itens[0].mensagem] }, '/api/chat-extensao']]);
  assert.match(avisos[0].message, /Cole o link desta página no processo do CRM/); // nenhum processo com esse link
  assert.equal(typeof ouvinte, 'function');
});
