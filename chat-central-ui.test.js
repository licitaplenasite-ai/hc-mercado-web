'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./chat-central-ui.js');
const V = require('./vigiar-chat-ui.js');

const P1 = '11111111-1111-4111-8111-111111111111', P2 = '22222222-2222-4222-8222-222222222222';
const linha = (id, extra = {}) => ({ id, processo_id: P1, empresa_id: 'e', tipo: 'chat', alerta: true, detalhe: {},
  resumo: `Mensagem no chat do pregão: "texto ${id}"`, ocorrido_em: '2026-12-22T13:00:00Z', detectado_em: '2026-12-22T13:00:30Z', ...extra });

test('grupoDe: item do detalhe, item ou grupo escrito no resumo, senão mensagens gerais', () => {
  assert.equal(C.grupoDe({ detalhe: { item: 3 } }).rotulo, 'Item 3');
  assert.equal(C.grupoDe({ resumo: 'Mensagem no chat do pregão (item 12): "Boa tarde"' }).rotulo, 'Item 12');
  assert.equal(C.grupoDe({ resumo: 'O pregoeiro citou a sua empresa (ALFA) no chat (G1): "x"' }).rotulo, 'Grupo 1');
  assert.equal(C.grupoDe({ resumo: 'Mensagem no chat do pregão (lote 2): "x"' }).rotulo, 'Lote 2');
  assert.equal(C.grupoDe({ detalhe: { item: 0 }, resumo: 'Mensagem no chat do pregão: "o lote (item 9) foi aceito"' }).rotulo, C.SEM_ITEM, 'texto da mensagem não vira grupo');
});

test('mensagens: junta a mesma mensagem do robô e da extensão e ordena como chat', () => {
  const lista = C.mensagens([
    linha('b', { ocorrido_em: '2026-12-22T13:05:00Z', resumo: 'Mensagem no chat do pregão: "segunda"' }),
    linha('a', { resumo: 'Mensagem no chat do pregão: "primeira"' }),
    linha('a2', { resumo: 'Mensagem no chat do pregão: "Primeira"', ocorrido_em: '2026-12-22T13:00:20Z' }),
    { ...linha('x'), tipo: 'prazo' },
  ]);
  assert.deepEqual(lista.map((m) => m.texto), ['primeira', 'segunda']);
});

test('mensagens: destaque e marcações vêm do detalhe e do resumo', () => {
  const [m] = C.mensagens([linha('c', { detalhe: { cita_empresa: true, autor: 'Sistema', link: 'https://x.gov.br/sala' },
    resumo: 'Mensagem no chat do pregão (para outro licitante): "convoco"' })]);
  assert.equal(m.citaEmpresa, true);
  assert.equal(m.pregoeiro, false);
  assert.equal(m.paraOutro, true);
  assert.equal(m.texto, 'convoco');
});

test('agrupar: grupo com mensagem mais recente primeiro, ordem de chat dentro', () => {
  const lista = C.mensagens([
    linha('1', { detalhe: { item: 1 }, ocorrido_em: '2026-12-22T13:00:00Z', resumo: 'x: "um"' }),
    linha('2', { detalhe: { item: 2 }, ocorrido_em: '2026-12-22T13:01:00Z', resumo: 'x: "dois"' }),
    linha('3', { detalhe: { item: 1 }, ocorrido_em: '2026-12-22T13:02:00Z', resumo: 'x: "tres"' }),
  ]);
  const g = C.agrupar(lista);
  assert.deepEqual(g.map((x) => x.rotulo), ['Item 1', 'Item 2']);
  assert.deepEqual(g[0].mensagens.map((m) => m.texto), ['um', 'tres']);
});

test('naoLida e contarNaoLidas: alerta, lidas da faixa, corte geral e corte por pregão', () => {
  const lista = C.mensagens([
    linha('1', { resumo: 'x: "a"' }),
    linha('2', { resumo: 'x: "b"', alerta: false }),
    linha('3', { resumo: 'x: "c"', processo_id: P2, detectado_em: '2026-12-22T14:00:00Z' }),
    linha('4', { resumo: 'x: "d"', processo_id: P2, detectado_em: '2026-12-22T15:00:00Z', ocorrido_em: '2026-12-22T15:00:00Z' }),
  ]);
  assert.deepEqual(C.contarNaoLidas(lista, {}), { total: 3, porPregao: { [P1]: 1, [P2]: 2 } });
  assert.equal(C.contarNaoLidas(lista, { lidas: new Set(['1']) }).total, 2, 'lida na faixa some daqui');
  assert.equal(C.contarNaoLidas(lista, { lidoAte: '2026-12-22T14:30:00Z' }).total, 1, '"Marcar todas" da faixa vale aqui');
  assert.deepEqual(C.contarNaoLidas(lista, { cortes: { [P2]: '2026-12-22T14:00:00Z' } }).porPregao, { [P1]: 1, [P2]: 1 });
});

test('marcarPregao: corte é agora ou a mensagem mais nova do pregão (relógio atrasado)', () => {
  const lista = C.mensagens([linha('9', { detectado_em: '2026-12-22T20:00:00Z' })]);
  const agora = Date.parse('2026-12-22T19:00:00Z');
  const cortes = C.marcarPregao({ [P2]: 'x' }, P1, lista, agora);
  assert.equal(cortes[P1], '2026-12-22T20:00:00.000Z');
  assert.equal(cortes[P2], 'x', 'não mexe no outro pregão');
  assert.equal(C.contarNaoLidas(lista, { cortes }).total, 0);
  assert.equal(C.marcarPregao({}, P2, lista, agora)[P2], '2026-12-22T19:00:00.000Z');
});

test('pedacosComCnpj: acha o CNPJ da empresa com e sem pontuação, só o dela', () => {
  const p = C.pedacosComCnpj('Convoco 12.345.678/0001-95 e 12345678000195; não 98.765.432/0001-10.', '12.345.678/0001-95');
  assert.deepEqual(p.filter((x) => x.cnpj).map((x) => x.t), ['12.345.678/0001-95', '12345678000195']);
  assert.equal(p.map((x) => x.t).join(''), 'Convoco 12.345.678/0001-95 e 12345678000195; não 98.765.432/0001-10.');
  assert.deepEqual(C.pedacosComCnpj('sem cnpj', null), [{ t: 'sem cnpj', cnpj: false }]);
  assert.deepEqual(C.pedacosComCnpj('', '12345678000195'), [{ t: '', cnpj: false }]);
});

test('linkDaSala: só http(s); mensagem mais nova, depois processo, depois monitor', () => {
  const lista = [{ link: 'https://velho.gov.br' }, { link: 'javascript:alert(1)' }, { link: 'https://novo.gov.br/sala' }];
  assert.equal(C.linkDaSala({ url_origem: 'https://p.gov.br' }, null, lista), 'https://novo.gov.br/sala');
  assert.equal(C.linkDaSala({ url_origem: 'javascript:alert(1)' }, { link_portal: 'https://m.gov.br/' }, []), 'https://m.gov.br/');
  assert.equal(C.linkDaSala({}, null, []), '');
});

test('cobertura: mesma regra do dossiê (nuvem ou precisa da extensão)', () => {
  assert.equal(C.cobertura({}, { id_compra: '07000303003232026' }, V.portalDe).rotulo, 'Na nuvem');
  const ext = C.cobertura({ url_origem: 'https://www.bllcompras.com/Process/1' }, null, V.portalDe);
  assert.equal(ext.rotulo, 'Precisa da extensão');
  assert.match(ext.dica, /^bllcompras\.com: .*extensão/);
});

test('contador só conta a janela da faixa (12 h) ou o que chegou depois de ligar o vigia; a tela lista o histórico', () => {
  const agora = Date.parse('2026-12-22T20:00:00Z');
  const lista = C.mensagens([
    linha('velha', { resumo: 'x: "velha"', detectado_em: '2026-12-01T10:00:00Z', ocorrido_em: '2026-12-01T10:00:00Z' }),
    linha('depois', { resumo: 'x: "depois do vigia"', detectado_em: '2026-12-20T10:00:00Z', ocorrido_em: '2026-12-20T10:00:00Z' }),
    linha('recente', { resumo: 'x: "recente"', detectado_em: '2026-12-22T19:00:00Z', ocorrido_em: '2026-12-22T19:00:00Z' }),
  ]);
  assert.equal(lista.length, 3, 'a tela mostra tudo');
  assert.equal(C.contarNaoLidas(lista, { agora }).total, 1, 'sem vigia: só a janela');
  assert.equal(C.contarNaoLidas(lista, { agora, desde: { [P1]: '2026-12-15T00:00:00Z' } }).total, 2, 'depois de ligar o vigia conta');
  assert.equal(C.contarNaoLidas(lista, { agora, desde: { [P1]: null } }).total, 1);
  assert.equal(C.JANELA_MS, require('./aviso-chat.js').JANELA_MS, 'mesma janela da faixa');
});

test('carregar: sem empresa ativa válida não lê nada (não mistura CNPJs); com empresa filtra por ela', async () => {
  const semLer = { from: () => { throw new Error('não devia ler'); } };
  assert.deepEqual(await C.carregar(semLer, ''), { semEmpresa: true });
  assert.deepEqual(await C.carregar(semLer, null), { semEmpresa: true });
  assert.deepEqual(await C.carregar(semLer, 'todas'), { semEmpresa: true });
  const filtros = [];
  const q = (dados) => { const o = { select: () => o, in: () => o, order: () => o, eq: (c, v) => { filtros.push([c, v]); return o; },
    limit: async () => ({ data: dados }), maybeSingle: async () => ({ data: null }), then: (f) => Promise.resolve({ data: [] }).then(f) }; return o; };
  const sb = { from: (t) => q(t === 'operacao_processos' ? [{ id: P2, empresa_id: P1, chat_vigiar: true }] : [linha('m', { processo_id: P2 })]) };
  const d = await C.carregar(sb, P1);
  assert.ok(filtros.some(([c, v]) => c === 'empresa_id' && v === P1), 'filtra pela empresa ativa');
  assert.equal(d.processos.length, 1);
  assert.equal(d.lista.length, 1);
});

test('linkSeguro: recusa esquemas perigosos e disfarçados, aceita http(s) em qualquer caixa', () => {
  for (const v of ['JavaScript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:msgbox(1)', '//host.com/x', '', null]) {
    assert.equal(C.linkSeguro(v), '', String(v));
  }
  assert.equal(C.linkSeguro('HTTPS://Compras.gov.br/sala'), 'https://compras.gov.br/sala');
  assert.equal(C.linkSeguro('  https://x.gov.br  '), 'https://x.gov.br/');
});

test("rotuloSala: link do PNCP é edital, não sala", () => {
  const { rotuloSala } = require("./chat-central-ui.js");
  assert.equal(rotuloSala("https://pncp.gov.br/app/editais/00509968000148/2026/1765"), "Ver edital no PNCP");
  assert.equal(rotuloSala("https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/seguro/fornecedor/disputa?compra=1"), "Abrir sala no portal");
});
