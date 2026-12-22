'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('./propostas-cadastro.js');

const base = { item: '1', descricao: 'Caneta', quantidade: '10', unidade: 'UN', estimado: '2.5', valorUnitario: null, marca: null, modelo: null, fabricante: null, piso: null, referencia: null };

test('lerValor aceita vírgula, milhar e 4 casas; recusa 5 casas e lixo', () => {
  assert.strictEqual(P.lerValor('11,87'), 118700n);
  assert.strictEqual(P.lerValor('1.234,5678'), 12345678n);
  assert.strictEqual(P.lerValor('R$ 0,0525'), 525n);
  assert.strictEqual(P.lerValor('11.875'), 118750n); // texto canônico: ponto é decimal
  assert.strictEqual(P.lerValor('1,23456'), null);
  assert.strictEqual(P.lerValor('1.234.567'), null);
  assert.strictEqual(P.lerValor('abc'), null);
  assert.strictEqual(P.lerValor(''), null);
  assert.strictEqual(P.canonico(118700n), '11.87');
  assert.strictEqual(P.canonico(120000n), '12');
  assert.strictEqual(P.reais4(12345678n), '1.234,5678');
});

test('total arredonda meio para cima em centavos', () => {
  assert.strictEqual(P.totalCentavos('3', '0.3333'), 100n); // 0,9999 -> R$ 1,00
  assert.strictEqual(P.totalCentavos('10', '2.4995'), 2500n); // 24,995 -> 25,00
  assert.strictEqual(P.totalCentavos('2.5', '4'), 1000n);
  assert.strictEqual(P.totalCentavos(null, '4'), null);
  assert.strictEqual(P.reais2(123456n), 'R$ 1.234,56');
});

test('avisos: acima do estimado, abaixo do piso, valor e piso inválidos', () => {
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2,5' }), []);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2,5001' }).map((a) => a.tipo), ['acima_do_estimado']);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2', piso: '2,10' }).map((a) => a.tipo), ['abaixo_do_piso']);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2', piso: '2' }), []);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: 'dois' }).map((a) => a.tipo), ['valor_invalido']);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '0' }).map((a) => a.tipo), ['valor_invalido']);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2', piso: 'x' }).map((a) => a.tipo), ['piso_invalido']);
  // Sem estimado (sigiloso): não compara.
  assert.deepStrictEqual(P.avisosItem({ ...base, estimado: null, valorUnitario: '999' }), []);
});

test('texto longo para o portal avisa, nunca corta', () => {
  const longo = 'M'.repeat(51);
  assert.deepStrictEqual(P.avisosItem({ ...base, valorUnitario: '2', modelo: longo }).map((a) => a.tipo), ['limite_modelo']);
  // Marca + fabricante juntos no mesmo campo: "BIC / Société BIC" conta inteiro.
  const i = { ...base, valorUnitario: '2', marca: 'A'.repeat(30), fabricante: 'B'.repeat(20) };
  assert.strictEqual(P.marcaPortal(i).length, 53);
  assert.deepStrictEqual(P.avisosItem(i).map((a) => a.tipo), ['limite_marca']);
  assert.strictEqual(P.marcaPortal({ marca: 'BIC', fabricante: 'bic' }), 'BIC');
  const { lote, pendentes } = P.montarLote([{ ...base, valorUnitario: '2', modelo: longo }]);
  assert.strictEqual(lote.length, 0);
  assert.match(pendentes[0].motivos[0], /51 caracteres/);
});

test('Usar e Usar todos não sobrescrevem o que o cliente digitou', () => {
  const itens = [
    { ...base, item: '1', valorUnitario: '3', referencia: '2.1' },
    { ...base, item: '2', valorUnitario: '', referencia: '2.2' },
    { ...base, item: '3', valorUnitario: null, referencia: null },
    { ...base, item: '4', valorUnitario: null, referencia: '1.23456' },
  ];
  const todos = P.usarReferencia(itens);
  assert.strictEqual(todos.usados, 1);
  assert.deepStrictEqual(todos.itens.map((i) => i.valorUnitario), ['3', '2.2', null, null]);
  assert.strictEqual(itens[1].valorUnitario, '', 'não muda a lista original');
  const um = P.usarReferencia(itens, '1');
  assert.strictEqual(um.usados, 0);
  assert.strictEqual(P.usarReferencia(itens, '2').itens[1].valorUnitario, '2.2');
});

test('montarLote sai no formato do /api/proposta-lote e da extensão', () => {
  const { lote, pendentes } = P.montarLote([
    { ...base, item: '001', valorUnitario: '2,4', marca: ' BIC ', modelo: 'Cristal', fabricante: 'Société BIC', piso: '2' },
    { ...base, item: '2', valorUnitario: null },
    { ...base, item: '3', valorUnitario: '9' },
    { ...base, item: '3', valorUnitario: '1' },
    { ...base, item: 'x', valorUnitario: '1' },
  ]);
  assert.deepStrictEqual(lote, [{ item: '1', quantidade: '10', valorUnitario: '2.4', marca: 'BIC', modelo: 'Cristal', fabricante: 'Société BIC', valorMinimo: '2' }]);
  assert.deepStrictEqual(pendentes.map((p) => p.item), ['3', '3', 'x']);
  // Valor no formato que preencher-proposta.mjs aceita (\d+(\.\d{1,4})?).
  assert.match(lote[0].valorUnitario, /^\d+(\.\d{1,4})?$/);
  assert.deepStrictEqual(P.montarLote('lixo').lote, []);
});

test('status: pronta só com item cotado e sem problema', () => {
  assert.strictEqual(P.statusProposta([{ ...base }]), 'rascunho');
  assert.strictEqual(P.statusProposta([{ ...base, valorUnitario: '2' }, { ...base, item: '2' }]), 'pronta');
  assert.strictEqual(P.statusProposta([{ ...base, valorUnitario: '2' }, { ...base, item: '2', valorUnitario: '9' }]), 'rascunho');
});

test('mesclarComPncp: edital do PNCP, digitado do salvo; sigiloso sem estimado; item sumido fica', () => {
  const pncp = [
    { numero: 1, descricao: 'Caneta', quantidade: 10, unidade: 'UN', valorUnitarioEstimado: 2.123456, codigoCatalogo: '123' },
    { numero: 2, descricao: 'Lápis', quantidade: 5, unidade: 'CX', valorUnitarioEstimado: 9, orcamentoSigiloso: true },
  ];
  const salvos = [{ item: '1', descricao: 'antiga', valorUnitario: '2', marca: 'BIC' }, { item: '9', descricao: 'Retirado', valorUnitario: '1' }];
  const m = P.mesclarComPncp(pncp, salvos);
  assert.deepStrictEqual(m.map((i) => i.item), ['1', '2', '9']);
  assert.strictEqual(m[0].descricao, 'Caneta');
  assert.strictEqual(m[0].estimado, '2.1235');
  assert.strictEqual(m[0].valorUnitario, '2');
  assert.strictEqual(m[0].marca, 'BIC');
  assert.strictEqual(m[0].codigoCatalogo, '123');
  assert.strictEqual(m[1].estimado, null);
});

test('referenciaPncp: link oficial, número de controle ou nada', () => {
  assert.deepStrictEqual(P.referenciaPncp({ url_origem: 'https://pncp.gov.br/app/editais/12345678000199/2026/0042' }), { cnpj: '12345678000199', ano: '2026', sequencial: '42' });
  assert.deepStrictEqual(P.referenciaPncp({ url_origem: 'https://outro.site/x', origem_externa_id: '12345678000199-1-000042/2026' }), { cnpj: '12345678000199', ano: '2026', sequencial: '42' });
  assert.strictEqual(P.referenciaPncp({ url_origem: 'https://pncp.gov.br.mal.com/app/editais/12345678000199/2026/1', numero: '33/2026' }), null);
  assert.strictEqual(P.referenciaPncp(null), null);
});
