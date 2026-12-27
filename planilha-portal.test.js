const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('./planilha-itens');

test('arquivo para o portal: colunas genéricas, total em centavos, antifórmula e aspas', () => {
  const csv = P.gerarCsvPortal([
    { identificador: '1', descricao: 'Caneta; azul', marca: 'X', modelo: 'Y', unidade: 'UN', quantidade: '500.000', valorUnitario: '1.10' },
    { identificador: '2', descricao: '=cmd', quantidade: '2.500', valorUnitario: '0.33' },
    { identificador: '3', descricao: 'Sem oferta', quantidade: '3.000', valorUnitario: null },
  ]);
  assert.equal(csv, '﻿item;descricao;marca;modelo;unidade;quantidade;valor_unitario;valor_total\r\n'
    + '1;"Caneta; azul";X;Y;UN;500;1,10;550,00\r\n'
    + "2;'=cmd;;;;2,5;0,33;0,83\r\n" // 2,5 × 0,33 = 0,825 → meio para cima
    + '3;Sem oferta;;;;3;;\r\n');
  assert.equal(P.gerarCsvPortal([]), '﻿item;descricao;marca;modelo;unidade;quantidade;valor_unitario;valor_total\r\n');
});

test('arquivo do portal com lote: coluna lote na frente e linhas agrupadas pelo lote', () => {
  const P = require('./planilha-itens.js');
  const csv = P.gerarCsvPortal([
    { identificador: '3', descricao: 'Solto', quantidade: '1', valorUnitario: '1.00', lote: null },
    { identificador: '2', descricao: 'B', quantidade: '1', valorUnitario: '1.00', lote: '10' },
    { identificador: '1', descricao: 'A', quantidade: '1', valorUnitario: '1.00', lote: '2' },
  ]);
  assert.deepEqual(csv.split('\r\n').slice(0, 4).map((l) => l.split(';').slice(0, 2).join(';')), ['\uFEFFlote;item', '2;1', '10;2', ';3']);
});

test('arquivo do portal: lotes "a" e "A" não se intercalam (desempate pelo nome exato)', () => {
  const csv = P.gerarCsvPortal([{ identificador: '1', lote: 'a' }, { identificador: '2', lote: 'A' }, { identificador: '3', lote: 'a' }]);
  assert.deepEqual(csv.split('\r\n').slice(1, 4).map((l) => l.split(';')[0]), ['A', 'a', 'a']);
});
