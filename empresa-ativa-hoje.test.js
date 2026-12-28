'use strict';
// Regressão do bug do dono (03/12): com a Tendência escolhida, o Hoje (sistema.html) seguia mostrando processos, prazos,
// certidões, contratos e sanções da HCM e da Raimon. Regra: com um CNPJ escolhido, só ele (mais o que é da organização
// inteira, sem empresa); todas as empresas só quando a pessoa escolhe "Todas as empresas".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { URLSearchParams } = require('node:url');

const HCM = '11111111-1111-4111-8111-111111111111';
const TENDENCIA = '22222222-2222-4222-8222-222222222222';
const RAIMON = '33333333-3333-4333-8333-333333333333';
const CHAVE = 'licitaplena_empresa_operacional_id';

function carregar() {
  // Com o Meu dia de verdade (o seletor de empresa do Hoje mora nele), como no sistema.html.
  const contexto = { globalThis: { URLSearchParams } };
  for (const f of ['app-comercial-core.js', 'app-comercial-controlador.js', 'meu-dia.js']) vm.runInNewContext(fs.readFileSync(f, 'utf8'), contexto);
  return contexto.globalThis;
}

function criarDom() {
  const mapa = new Map();
  const no = (id) => ({ id, hidden: false, disabled: false, value: '', textContent: '', dataset: {}, filhos: [],
    replaceChildren(...n) { this.filhos = n; }, focus() {}, scrollIntoView() {} });
  return {
    getElementById: (id) => { if (!mapa.has(id)) mapa.set(id, no(id)); return mapa.get(id); },
    createElement: () => ({ value: '', textContent: '', className: '', type: '', dataset: {}, filhos: [], attrs: {},
      append(...n) { this.filhos.push(...n); }, replaceChildren(...n) { this.filhos = n; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {} }),
  };
}
const memoria = (inicial = {}) => {
  const m = new Map(Object.entries(inicial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
// O seletor do Meu dia lista todas as empresas como opção: fica fora do que a tela "mostra".
const textos = (no, acc = []) => { if (no.id === 'meu-dia-empresa') return acc; if (no.textContent) acc.push(no.textContent); for (const f of no.filhos || []) textos(f, acc); return acc; };
const botoes = (no, acc = []) => { if (no.dataset?.processo) acc.push(no.dataset.empresa); for (const f of no.filhos || []) botoes(f, acc); return acc; };

// Catálogo como o /api/contextos-operacao devolve: três empresas da mesma conta, um processo cada e alertas de todas.
const CATALOGO = {
  userId: 'u1', accessToken: 't',
  empresas: [{ empresaId: HCM, razaoSocial: 'HCM' }, { empresaId: TENDENCIA, razaoSocial: 'TENDENCIA' }, { empresaId: RAIMON, razaoSocial: 'Raimon' }],
  contextos: [{ empresaId: HCM, processoId: 'p-hcm', numero: '90001/2026' }, { empresaId: TENDENCIA, processoId: 'p-tend', numero: '323/2026' },
    { empresaId: RAIMON, processoId: 'p-rai', numero: '77/2026' }],
  prazos: [{ id: 'z1', empresaId: HCM, processoId: 'p-hcm', titulo: 'Prazo HCM', vencimento: '2026-12-05T13:00:00Z', dias: 2 },
    { id: 'z2', empresaId: TENDENCIA, processoId: 'p-tend', titulo: 'Prazo Tendência', vencimento: '2026-12-05T13:00:00Z', dias: 2 },
    { id: 'z3', empresaId: null, processoId: null, titulo: 'Reunião da organização', vencimento: '2026-12-05T13:00:00Z', dias: 2 }],
  certidoes: [{ empresaId: RAIMON, tipo: 'CND Federal', dias: -1, situacao: 'vencido', vencimento: '2026-12-02' }],
  contratos: [{ empresaId: HCM, tipo: 'vencimento', numero: 'C-HCM', dias: 30, nivel: 30 }],
  sancoes: [{ empresaId: RAIMON, texto: 'Sanção Raimon', cadastro: 'CEIS' }],
};

function criar(storage, kit = { status: 403, corpo: {} }, estadoTela = null) {
  const g = carregar();
  if (estadoTela) g.EstadoTela = estadoTela;
  const dom = criarDom();
  const vistas = [];
  const fetch = async (url) => {
    if (url === '/qa/login') return { ok: true, status: 200, json: async () => ({}) };
    if (url === '/qa/session') return { ok: true, status: 200, json: async () => CATALOGO };
    if (url === '/api/kit-documentos') return { ok: false, status: kit.status, json: async () => kit.corpo };
    throw new Error('rota não prevista: ' + url);
  };
  const ctrl = g.LicitaPlenaComercialControlador.criarControlador({ doc: dom, fetch, storage, kit: { montar: () => ({ fechar() {} }) },
    identificacao: { montar: () => ({ abrir() {}, limpar() {}, fechar() {} }) }, aoMudarVista: (e) => vistas.push(e) });
  return { ctrl, dom, storage, vistas, el: (id) => dom.getElementById(id) };
}
const tela = (t) => ['hoje-meu-dia', 'hoje-lista', 'hoje-alertas'].flatMap((id) => textos(t.el(id))).join(' | ');

test('core: daEmpresa deixa só a empresa escolhida e o que é da organização; "" = todas; null/undefined passam', () => {
  const { LicitaPlenaComercialCore: CORE } = carregar();
  const lista = [{ empresaId: HCM }, { empresaId: TENDENCIA }, { empresaId: null }, {}];
  assert.equal(CORE.daEmpresa(lista, TENDENCIA).length, 3);
  assert.ok(!CORE.daEmpresa(lista, TENDENCIA).some((x) => x.empresaId === HCM));
  assert.equal(CORE.daEmpresa(lista, ''), lista);
  assert.equal(CORE.daEmpresa(null, TENDENCIA), null, 'falha de leitura continua aparecendo como falha');
  assert.equal(CORE.daEmpresa(undefined, TENDENCIA), undefined);
});

test('core: empresaDaVista usa a ativa salva se autorizada; senão a primeira; sem empresa, vazio', () => {
  const { LicitaPlenaComercialCore: CORE } = carregar();
  const empresas = [{ empresaId: HCM }, { empresaId: TENDENCIA }];
  assert.equal(CORE.empresaDaVista(TENDENCIA, empresas), TENDENCIA);
  assert.equal(CORE.empresaDaVista(RAIMON, empresas), HCM, 'empresa sem acesso não vale');
  assert.equal(CORE.empresaDaVista(null, empresas), HCM);
  assert.equal(CORE.empresaDaVista(TENDENCIA, []), '');
});

test('com a Tendência ativa, o Hoje não mostra nada da HCM nem da Raimon', async () => {
  const t = criar(memoria({ [CHAVE]: TENDENCIA }));
  await t.ctrl.entrar('x', 'y');
  assert.deepEqual(botoes(t.el('hoje-lista')), [TENDENCIA]);
  const visto = tela(t);
  assert.match(visto, /TENDENCIA/);
  assert.match(visto, /Prazo Tendência/);
  assert.match(visto, /Reunião da organização/, 'prazo da organização (sem empresa) continua');
  assert.doesNotMatch(visto, /HCM|Raimon|Prazo HCM|C-HCM|Sanção Raimon|CND Federal/);
  assert.equal(t.ctrl.estado().empresaVista, TENDENCIA);
  assert.deepEqual(t.vistas, [TENDENCIA], '"Mudou algo no edital?" pedido só da Tendência');
});

test('"Todas as empresas" mostra as três; voltar a um CNPJ esconde as outras e vira a empresa ativa', async () => {
  const t = criar(memoria({ [CHAVE]: TENDENCIA }));
  await t.ctrl.entrar('x', 'y');
  t.ctrl.filtrarHoje('');
  assert.deepEqual(botoes(t.el('hoje-lista')).sort(), [HCM, TENDENCIA, RAIMON].sort());
  assert.match(tela(t), /Prazo HCM/);
  assert.match(tela(t), /Sanção Raimon/);
  assert.equal(t.storage.getItem(CHAVE), TENDENCIA, '"Todas" só muda esta vista, não a empresa ativa das outras telas');
  assert.equal(t.vistas.at(-1), '');
  t.ctrl.filtrarHoje(HCM);
  assert.deepEqual(botoes(t.el('hoje-lista')), [HCM]);
  assert.doesNotMatch(tela(t), /Tendência|Raimon/);
  assert.equal(t.storage.getItem(CHAVE), HCM);
});

test('sem empresa salva, o Hoje abre na primeira e grava a escolha (nunca em "todas" por padrão)', async () => {
  const t = criar(memoria());
  await t.ctrl.entrar('x', 'y');
  assert.deepEqual(botoes(t.el('hoje-lista')), [HCM]);
  assert.equal(t.storage.getItem(CHAVE), HCM);
});

test('empresa salva sem acesso nesta conta não abre vista vazia nem mistura: cai na primeira autorizada', async () => {
  const t = criar(memoria({ [CHAVE]: '99999999-9999-4999-8999-999999999999' }));
  await t.ctrl.entrar('x', 'y');
  assert.deepEqual(botoes(t.el('hoje-lista')), [HCM]);
});

test('processo que não abre diz o motivo do servidor, sem código HTTP', async () => {
  const t = criar(memoria({ [CHAVE]: TENDENCIA }), { status: 429, corpo: { erro: 'Limite diário atingido. Tente de novo amanhã.' } });
  await t.ctrl.entrar('x', 'y');
  await t.ctrl.abrirProcesso(TENDENCIA, 'p-tend');
  assert.equal(t.el('app-aviso').textContent, 'Não foi possível abrir o processo: Limite diário atingido. Tente de novo amanhã.');
});

test('página sem o seletor do Meu dia (harness QA) não prende a vista numa empresa: mostra todas', async () => {
  const contexto = { globalThis: { URLSearchParams } };
  for (const f of ['app-comercial-core.js', 'app-comercial-controlador.js']) vm.runInNewContext(fs.readFileSync(f, 'utf8'), contexto);
  const dom = criarDom();
  const ctrl = contexto.globalThis.LicitaPlenaComercialControlador.criarControlador({ doc: dom, storage: memoria({ [CHAVE]: TENDENCIA }),
    fetch: async (url) => ({ ok: true, status: 200, json: async () => (url === '/qa/session' ? CATALOGO : {}) }), kit: {}, identificacao: {} });
  await ctrl.entrar('x', 'y');
  assert.deepEqual(botoes(dom.getElementById('hoje-lista')).sort(), [HCM, TENDENCIA, RAIMON].sort());
});

// Abrir na hora (07/12): a chave do salvo leva a empresa ativa, então o catálogo tem de ser guardado depois de ela ser
// escolhida; e sem nada salvo a tela mostra a estrutura (caixas cinzas, sem dado), não uma área vazia.
test('primeira abertura: esqueleto enquanto consulta, e o catálogo é guardado já com a empresa ativa escolhida', async () => {
  const storage = memoria();
  const guardados = [];
  const t = criar(storage, undefined, { lerDados: () => null, guardarDados: (nome, dado) => guardados.push({ nome, empresa: storage.getItem(CHAVE), dado }) });
  const abrindo = t.ctrl.iniciar();
  const caixas = t.el('hoje-lista').filhos;
  assert.equal(caixas.length, 2);
  assert.ok(caixas.every((c) => /hoje-esqueleto/.test(c.className) && c.attrs['aria-hidden'] === 'true'));
  assert.deepEqual(textos(t.el('hoje-lista')), [], 'esqueleto não mostra dado nenhum');
  await abrindo;
  assert.deepEqual(botoes(t.el('hoje-lista')), [HCM], 'o esqueleto dá lugar aos cartões');
  assert.deepEqual(guardados.map((g) => [g.nome, g.empresa]), [['hoje:catalogo', HCM]]);
  assert.equal('accessToken' in guardados[0].dado, false, 'o token nunca vai para o salvo');
});

// 28/12 (dono: "clico em Abrir processo e não abre"): a consulta leva segundos e nada aparecia. Regras: aviso na hora,
// limpo ao abrir; clique duplo não faz duas consultas; abrir avisa o histórico (voltar do Chrome volta ao Hoje).
test('abrir processo mostra "Abrindo o processo…" na hora, limpa ao abrir, clique duplo consulta uma vez e avisa o histórico', async () => {
  const g = carregar();
  const dom = criarDom();
  let consultas = 0, soltar;
  const fetch = async (url) => {
    if (url === '/qa/login') return { ok: true, status: 200, json: async () => ({}) };
    if (url === '/qa/session') return { ok: true, status: 200, json: async () => CATALOGO };
    if (url === '/api/kit-documentos') { consultas++; await new Promise((r) => { soltar = r; }); return { ok: true, status: 200, json: async () => ({ empresa: { id: HCM, razaoSocial: 'HCM' }, processo: { id: 'p-hcm', numero: '90001/2026' }, itens: [] }) }; }
    throw new Error('rota não prevista: ' + url);
  };
  const abertos = [];
  const ctrl = g.LicitaPlenaComercialControlador.criarControlador({ doc: dom, fetch, storage: memoria({ [CHAVE]: HCM }), kit: { montar: () => ({ fechar() {} }) },
    identificacao: { montar: () => ({ abrir() {}, limpar() {}, fechar() {} }) }, aoAbrirProcesso: (c) => abertos.push(c) });
  await ctrl.entrar('x', 'y');
  const p1 = ctrl.abrirProcesso(HCM, 'p-hcm');
  const p2 = ctrl.abrirProcesso(HCM, 'p-hcm');
  assert.equal(p1, p2, 'segundo clique segue a mesma abertura');
  assert.equal(dom.getElementById('app-aviso').textContent, 'Abrindo o processo…');
  await new Promise((r) => setImmediate(r));
  soltar();
  await p1;
  assert.equal(consultas, 1);
  assert.equal(dom.getElementById('app-aviso').textContent, '');
  assert.equal(ctrl.estado().visao, 'processo');
  assert.equal(JSON.stringify(abertos), JSON.stringify([{ empresaId: HCM, processoId: 'p-hcm' }]));
  ctrl.voltarHoje();
  await ctrl.abrirProcesso(HCM, 'p-hcm'); // mesmo processo já montado: só reexibe, mas ganha entrada no histórico de novo
  assert.equal(abertos.length, 2);
});

test('com token do supabase-js à mão, o pedido não espera a consulta da sessão que corre ao fundo', async () => {
  const g = carregar();
  const chamadas = [];
  let soltarSessao;
  const auth = {
    sessao: ({ comCatalogo } = {}) => (comCatalogo ? new Promise((r) => { soltarSessao = () => r({ estado: 'ok', sessao: CATALOGO }); }) : Promise.resolve({ estado: 'ok', sessao: CATALOGO })),
    token: async () => 'tok',
  };
  const fetch = async (url, op) => { chamadas.push([url, op?.headers?.Authorization]); return { ok: false, status: 403, json: async () => ({}) }; };
  const salvo = { lerDados: () => ({ dado: { ...CATALOGO, accessToken: undefined } }), guardarDados() {} };
  const contexto = { globalThis: { URLSearchParams, EstadoTela: salvo } };
  for (const f of ['app-comercial-core.js', 'app-comercial-controlador.js', 'meu-dia.js']) vm.runInNewContext(fs.readFileSync(f, 'utf8'), contexto);
  const dom = criarDom();
  const ctrl = contexto.globalThis.LicitaPlenaComercialControlador.criarControlador({ doc: dom, fetch, storage: memoria({ [CHAVE]: HCM }), autenticacao: auth,
    kit: { montar: () => ({ fechar() {} }) }, identificacao: { montar: () => ({ abrir() {}, limpar() {}, fechar() {} }) } });
  const inicio = ctrl.iniciar();
  await new Promise((r) => setImmediate(r));
  await ctrl.abrirProcesso(HCM, 'p-hcm');
  assert.deepEqual(chamadas, [['/api/kit-documentos', 'Bearer tok']], 'consultou sem esperar o catálogo ao fundo');
  soltarSessao();
  await inicio;
  void g;
});

// Revisão 28/12: saiu da tela (casca) com "Abrindo…" em curso: a abertura é cancelada, o processo não monta escondido,
// o histórico não é avisado e o aviso não fica preso.
test('cancelarAbertura: saiu da tela durante "Abrindo…" — não monta, não avisa o histórico, limpa o aviso', async () => {
  const g = carregar();
  const dom = criarDom();
  let soltar;
  const fetch = async (url) => {
    if (url === '/qa/login') return { ok: true, status: 200, json: async () => ({}) };
    if (url === '/qa/session') return { ok: true, status: 200, json: async () => CATALOGO };
    if (url === '/api/kit-documentos') { await new Promise((r) => { soltar = r; }); return { ok: true, status: 200, json: async () => ({ empresa: { id: HCM, razaoSocial: 'HCM' }, processo: { id: 'p-hcm', numero: '90001/2026' }, itens: [] }) }; }
    throw new Error('rota não prevista: ' + url);
  };
  const abertos = [];
  const ctrl = g.LicitaPlenaComercialControlador.criarControlador({ doc: dom, fetch, storage: memoria({ [CHAVE]: HCM }), kit: { montar: () => ({ fechar() {} }) },
    identificacao: { montar: () => ({ abrir() {}, limpar() {}, fechar() {} }) }, aoAbrirProcesso: (c) => abertos.push(c) });
  await ctrl.entrar('x', 'y');
  ctrl.cancelarAbertura(); // nada em curso: não mexe em nada
  const epocaAntes = ctrl.estado().epoca;
  const p = ctrl.abrirProcesso(HCM, 'p-hcm');
  await new Promise((r) => setImmediate(r));
  ctrl.cancelarAbertura();
  assert.equal(dom.getElementById('app-aviso').textContent, '');
  soltar();
  await p;
  assert.equal(ctrl.estado().visao, 'hoje');
  assert.equal(ctrl.estado().kitMontado, false);
  assert.equal(abertos.length, 0);
  assert.equal(ctrl.estado().epoca, epocaAntes + 2);
});
