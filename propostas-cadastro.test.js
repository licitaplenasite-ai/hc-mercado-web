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

test('digitação: ponto sem vírgula é ambíguo e não vira 1,234 (regressão A1)', () => {
  assert.match(P.lerDigitado('1.234').erro, /ambíguo/);
  assert.match(P.lerDigitado('1.500').erro, /1\.234,00/);
  assert.deepStrictEqual(P.lerDigitado('1.234,00'), { valor: '1234' });
  assert.deepStrictEqual(P.lerDigitado('1,234'), { valor: '1.234' });
  assert.deepStrictEqual(P.lerDigitado('R$ 11,8700'), { valor: '11.87' });
  assert.deepStrictEqual(P.lerDigitado('1500'), { valor: '1500' });
  assert.match(P.lerDigitado('1,23456').erro, /não é um valor válido/);
  assert.strictEqual(P.lerDigitado('  '), null);
  assert.strictEqual(P.lerValor('1.234'), 12340n, 'texto canônico salvo continua com ponto decimal');
});

test('mesclarComPncp pré-preenche com o kit só item sem valor salvo', () => {
  const pncp = [{ numero: 1, descricao: 'A', quantidade: 2 }, { numero: 2, descricao: 'B', quantidade: 3 }, { numero: 3, descricao: 'C', quantidade: 1 }];
  const kit = [
    { identificador: '01', valor_unitario_proposta: '10.00', marca: 'K', modelo: 'M1', fabricante: 'F', valor_unitario_minimo: '9.00' },
    { identificador: '2', valor_unitario_proposta: '20.00', marca: 'K2' },
    { identificador: '3', valor_unitario_proposta: null, marca: 'K3' },
  ];
  const m = P.mesclarComPncp(pncp, [{ item: '2', valorUnitario: '19.5', marca: 'Minha' }], kit);
  assert.deepStrictEqual([m[0].valorUnitario, m[0].marca, m[0].modelo, m[0].fabricante, m[0].piso, m[0].doKit], ['10', 'K', 'M1', 'F', '9', true]);
  assert.deepStrictEqual([m[1].valorUnitario, m[1].marca, m[1].doKit], ['19.5', 'Minha', undefined]);
  assert.deepStrictEqual([m[2].valorUnitario, m[2].marca], [null, null]);
});

test('decisaoVigia: pronta + vigia desligado + pregão que faz sentido liga; nunca desliga', () => {
  const { vigiaFazSentido } = require('./vigiar-chat-ui.js');
  const agora = Date.parse('2026-12-23T12:00:00-03:00');
  const fs = (r) => vigiaFazSentido(r, agora);
  const pregao = { modalidade: 'Pregão - Eletrônico', data_sessao: '2026-12-30T09:00:00-03:00', chat_vigiar: false };
  assert.strictEqual(P.decisaoVigia('pronta', pregao, fs), 'ligar');
  assert.strictEqual(P.decisaoVigia('pronta', { ...pregao, data_sessao: null }, fs), 'ligar', 'sem data: deixa vigiar');
  assert.strictEqual(P.decisaoVigia('rascunho', pregao, fs), 'nada');
  assert.strictEqual(P.decisaoVigia('pronta', { ...pregao, chat_vigiar: true }, fs), 'ja-ligado');
  assert.strictEqual(P.decisaoVigia('rascunho', { ...pregao, chat_vigiar: true }, fs), 'nada', 'rascunho não mexe no vigia');
  assert.strictEqual(P.decisaoVigia('pronta', { ...pregao, modalidade: 'Inexigibilidade' }, fs), 'nada');
  assert.strictEqual(P.decisaoVigia('pronta', { ...pregao, data_sessao: '2026-12-01T09:00:00-03:00' }, fs), 'nada', 'disputa já passou');
  assert.strictEqual(P.decisaoVigia('pronta', pregao, undefined), 'nada', 'sem o vigiar-chat-ui.js carregado: não liga');
  assert.strictEqual(P.decisaoVigia('pronta', null, fs), 'nada');
});

test('empresaDaProposta: mostra a dona e avisa só quando a ativa é outra empresa da conta', () => {
  const empresas = [{ id: 'hcm', razao_social: 'HCM LTDA' }, { id: 'rymo', razao_social: 'RYMO LTDA' }];
  assert.deepStrictEqual(P.empresaDaProposta('hcm', empresas, 'hcm'), { dona: empresas[0], outraAtiva: null });
  assert.deepStrictEqual(P.empresaDaProposta('hcm', empresas, 'rymo'), { dona: empresas[0], outraAtiva: empresas[1] });
  assert.deepStrictEqual(P.empresaDaProposta('hcm', empresas, ''), { dona: empresas[0], outraAtiva: null });
  // Ativa que não é desta conta (ou sumiu) não gera aviso; processo de empresa fora da lista não tem dona.
  assert.deepStrictEqual(P.empresaDaProposta('hcm', empresas, 'outra'), { dona: empresas[0], outraAtiva: null });
  assert.deepStrictEqual(P.empresaDaProposta('x', empresas, 'rymo'), { dona: null, outraAtiva: null });
  assert.deepStrictEqual(P.empresaDaProposta('hcm', null, 'rymo'), { dona: null, outraAtiva: null });
});

test('escolha do "Vou participar": esconde só os itens desmarcados e sem valor', () => {
  assert.strictEqual(P.foraDaEscolha([]), null);
  assert.strictEqual(P.foraDaEscolha(null), null);
  // Importados do PNCP começam desmarcados: nada marcado = não escolheu, mostra tudo.
  assert.strictEqual(P.foraDaEscolha([{ identificador: '1', participar: false }, { identificador: '2', participar: false }]), null);
  const fora = P.foraDaEscolha([{ identificador: '001', participar: true }, { identificador: '002', participar: false }, { identificador: '3', participar: false }]);
  assert.deepStrictEqual([...fora].sort(), ['2', '3']);
  const itens = [{ ...base, item: '1' }, { ...base, item: '2' }, { ...base, item: '3', valorUnitario: '4.5' }, { ...base, item: '4' }];
  assert.deepStrictEqual(P.itensDaEscolha(itens, fora).map((i) => i.item), ['1', '3', '4']); // 3 tem valor: fica à vista
  assert.strictEqual(P.itensDaEscolha(itens, null).length, 4);
  assert.deepStrictEqual(P.itensDaEscolha(itens, fora, (i) => i.item === '2').map((i) => i.item), ['1', '2', '3', '4']); // valor por corrigir não some
});
