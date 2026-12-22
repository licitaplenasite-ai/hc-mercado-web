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
