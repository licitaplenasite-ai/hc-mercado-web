const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('./itens-processo-ui');

test('importar todos: percorre as páginas, espera entre elas, repete a página após 429 e soma o resultado', async () => {
  const respostas = [
    { status: 200, j: { lote: true, lidos: 15, fim: false, ultimo: 10015, importados: 15, inalterados: 0, alterados: 0, colisoes: [], recusados: [] } },
    { status: 429, j: { erro: 'Aguarde sete segundos antes de consultar outro item.' } },
    { status: 200, j: { lote: true, lidos: 2, fim: true, ultimo: 10017, importados: 1, inalterados: 0, alterados: 0, colisoes: [10016], recusados: [] } },
  ];
  const paginas = [], esperas = [], progresso = [];
  const r = await I.importarTodosItens({ enviar: async (p) => { paginas.push(p); return respostas.shift(); }, esperar: async (ms) => { esperas.push(ms); },
    aoProgresso: (s) => progresso.push(s.lidos) });
  assert.deepEqual(paginas, [1, 2, 2]);
  assert.equal(esperas.length, 2);
  assert.deepEqual(progresso, [15, 17]);
  assert.equal(r.ok, true);
  assert.equal(r.texto, '17 itens lidos do PNCP: 16 importados, 0 já estavam importados; 1 já existiam como item manual e não foram ligados (10016).');
});

test('importar todos: erro do servidor para na hora e mostra a mensagem dele', async () => {
  const r = await I.importarTodosItens({ enviar: async () => ({ status: 502, j: { erro: 'Fonte PNCP indisponível.' } }), esperar: async () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.texto, 'Fonte PNCP indisponível.');
  const vazio = await I.importarTodosItens({ enviar: async () => ({ status: 200, j: { lote: true, lidos: 0, fim: true, colisoes: [], recusados: [] } }), esperar: async () => {} });
  assert.equal(vazio.texto, 'O PNCP não lista itens para este edital.');
});

test('editar item: valor ofertado abaixo do preço mínimo gravado é recusado antes de enviar', () => {
  const item = { valorUnitarioMinimo: '36.15' };
  assert.equal(I.abaixoDoMinimo(item, '35.90'), 'O valor ofertado R$ 35,90 está abaixo do seu preço mínimo R$ 36,15. Ajuste o valor ou o mínimo.');
  assert.equal(I.abaixoDoMinimo(item, '36.15'), null);
  assert.equal(I.abaixoDoMinimo({ valorUnitarioMinimo: null }, '1.00'), null);
  assert.equal(I.abaixoDoMinimo(undefined, '1.00'), null);
  assert.equal(I.abaixoDoMinimo({ valorUnitarioMinimo: '1234.50' }, '999.99'), 'O valor ofertado R$ 999,99 está abaixo do seu preço mínimo R$ 1.234,50. Ajuste o valor ou o mínimo.');
});

test('CBS/IBS da Reforma: desligado não muda nada; ligado mostra valores sobre o preço-alvo', () => {
  assert.equal(I.linhaReforma(100000n, { ligado: false, ano: 2027 }), '');
  assert.equal(I.linhaReforma(100000n, undefined), '');
  const l = I.linhaReforma(100000n, { ligado: true, ano: 2027, regime: 'real', reducao: 0 });
  assert.match(l, /CBS R\$ 112,00 \(11,2%\) \+ IBS R\$ 1,00 \(0,1%\) = R\$ 113,00/);
  assert.match(l, /provisórias até o Senado definir/);
  assert.match(I.linhaReforma(100000n, { ligado: true, ano: 2026, regime: 'presumido', reducao: 60 }), /redução de 60%.*CBS R\$ 3,60/);
  assert.match(I.linhaReforma(100000n, { ligado: true, ano: 2027, regime: 'simples', reducao: 0 }), /DAS/);
  assert.match(I.linhaReforma(undefined, { ligado: true, ano: 2027, regime: 'real', reducao: 0 }), /informe custo e margem/);
});

test('preço vindo da busca SINAPI: só valor canônico de 2 casas e código numérico viram botão', () => {
  const ok = I.precoSinapi(JSON.stringify({ codigo: '104658', preco: '269.08', uf: 'AM', referencia: '2026-10-01', tipo: 'composicao', desonerado: false }));
  assert.deepEqual(ok, { preco: '269.08', rotulo: 'Preço SINAPI copiado: composição 104658 AM 10/2026, R$ 269,08.' });
  assert.equal(I.precoSinapi(JSON.stringify({ codigo: '412', preco: '1.02', tipo: 'insumo', desonerado: true })).rotulo, 'Preço SINAPI copiado: insumo 412 desonerado, R$ 1,02.');
  for (const ruim of [null, '', '{', '[]', JSON.stringify({ codigo: '1', preco: '1,02' }), JSON.stringify({ codigo: '1', preco: '0.00' }), JSON.stringify({ codigo: '<b>', preco: '1.00' }), JSON.stringify({ codigo: '1', preco: 1.5 })]) {
    assert.equal(I.precoSinapi(ruim), null, String(ruim));
  }
});

test('cenários de margem: 10/15/30% e margem própria, com tributos e frete da regra do preço-alvo', () => {
  const calc = I.calcularPrecos([{ id: 'a', custoUnitario: '100.00', quantidade: '10.000' }], { tributos: '10.000', garantia: '0', margem: '20', margemMinima: '5' }).get('a');
  const c = I.cenariosMargem(calc, '10.000', '12,5');
  assert.deepEqual(c.map((k) => [k.margem, k.preco, k.lucroUnidade, k.lucroTotal, k.propria]), [
    ['10%', 'R$ 125,00', 'R$ 12,50', 'R$ 125,00', false],
    ['15%', 'R$ 133,34', 'R$ 20,01', 'R$ 200,06', false],
    ['30%', 'R$ 166,67', 'R$ 50,00', 'R$ 500,03', false],
    ['12,5%', 'R$ 129,04', 'R$ 16,14', 'R$ 161,36', true],
  ]);
  assert.equal(c[1].precoCentavos, 13334n);
  // Frete rateado entra na base: 2 unidades, frete R$ 10,00 → +R$ 5,00 por unidade.
  const f = I.calcularPrecos([{ id: 'b', custoUnitario: '95.00', quantidade: '2.000' }], { tributos: '0', garantia: '0', frete: '10.00', margem: '10', margemMinima: '0' }).get('b');
  assert.equal(I.cenariosMargem(f, '2.000')[0].preco, 'R$ 111,12');
});

test('cenários de margem: sem custo, margem própria inválida e soma de percentuais ≥ 100%', () => {
  assert.deepEqual(I.cenariosMargem({ semCusto: true }, '1.000'), []);
  assert.deepEqual(I.cenariosMargem(undefined, '1.000'), []);
  const calc = I.calcularPrecos([{ id: 'a', custoUnitario: '10.00', quantidade: '1.000' }], { tributos: '75', garantia: '0', margem: '1', margemMinima: '1' }).get('a');
  const c = I.cenariosMargem(calc, null, 'abc');
  assert.equal(c[0].lucroTotal, null); // sem quantidade válida, sem lucro total
  assert.match(c[2].erro, /menor que 100%/);
  assert.match(c[3].erro, /Margem própria/);
});

test('simulador de lance: margem arredonda como o lucro (caso do e2e: custo 30, tributos 8% + garantia 1%, lance 33,50)', () => {
  const calc = I.calcularPrecos([{ id: 'a', custoUnitario: '30.00', quantidade: '27.000' }], { tributos: '8', garantia: '1', margem: '20', margemMinima: '8' }).get('a');
  const r = I.simularLance('33,50', calc, '27.000');
  // lucro = 33,50 − 9% de 33,50 − 30 = 0,485 → R$ 0,49; margem = 0,485 ÷ 33,50 = 1,4477% → 1,45%
  assert.equal(r.lucroUnidade, 'R$ 0,49');
  assert.equal(r.lucroTotal, 'R$ 13,10');
  assert.equal(r.margem, '1,45%');
});

test('quantidade com ponto de milhar ("1.500", "12.000") é lida como milhar, igual ao valor', () => {
  const base = { identificador: '1', descricao: 'Papel A4', marca: '', modelo: '' };
  const a = I.validarItemCampos({ ...base, quantidade: '1.500', valorUnitario: '1.500' });
  assert.equal(a.ok, true);
  assert.equal(a.dados.quantidade, '1500');
  assert.equal(a.dados.valorUnitario, '1500');
  assert.equal(I.validarItemCampos({ ...base, quantidade: '12.000', valorUnitario: '2,50' }).dados.quantidade, '12000');
  assert.equal(I.validarItemCampos({ ...base, quantidade: '2,5', valorUnitario: '2,50' }).dados.quantidade, '2.5');
  assert.equal(I.validarItemCampos({ ...base, quantidade: '1.5', valorUnitario: '2,50' }).dados.quantidade, '1.5');
});

// 27/12 (dono): tela única de proposta. O que foi salvo na antiga "Minhas propostas" é oferecido para os itens sem valor.
test('valoresDaPropostaAntiga: só item sem valor; fabricante junto da marca; 4 casas vai para conferir; piso para o mínimo', () => {
  const { valoresDaPropostaAntiga: f } = require('./itens-processo-ui.js');
  const atuais = [
    { id: 'a', identificador: '001', descricao: 'Caneta', quantidade: '10.000', valorUnitario: null, marca: null, modelo: null },
    { id: 'b', identificador: '2', descricao: 'Lápis', quantidade: '5', valorUnitario: '3.00', marca: 'X', modelo: null },
    { id: 'c', identificador: '3', descricao: 'Borracha', quantidade: '1', valorUnitario: null, marca: null, modelo: null },
  ];
  const antigos = [
    { item: '1', valorUnitario: '2.5', marca: 'BIC', fabricante: 'bic', modelo: 'Cristal' },
    { item: '2', valorUnitario: '9' }, // já tem valor aqui: não mexe
    { item: '3', valorUnitario: '0.0525', marca: 'Faber', fabricante: 'Faber SA' },
    { item: '4', valorUnitario: '1' }, // não existe no processo
    { item: '1', valorUnitario: null },
  ];
  const r = f(atuais, antigos);
  assert.match(r.trazer[0]?.dados.valorUnitario, /^2\.50?$/);
  assert.deepEqual(r.trazer.map((t) => ({ ...t, dados: { ...t.dados, valorUnitario: null } })), [{ id: 'a', dados: { identificador: '001', descricao: 'Caneta', marca: 'BIC', modelo: 'Cristal', quantidade: '10', valorUnitario: null }, piso: null, custo: null }]);
  assert.deepEqual(r.conferir, ['3']);
  // Piso: vai para o item sem mínimo (mesmo já com valor), nunca acima do valor nem com 4 casas.
  const comPiso = f([{ ...atuais[0] }, { ...atuais[1], custoUnitario: '1.00' }, { ...atuais[2], valorUnitario: '1.00' }, { id: 'd', identificador: '4', descricao: 'Clipe', quantidade: '1', valorUnitario: '5.00', valorUnitarioMinimo: '4.00' }], [
    { item: '1', valorUnitario: '2.5', piso: '2' }, { item: '2', piso: '2.5' }, { item: '3', piso: '1.5' }, { item: '4', piso: '3' }, { item: '2', piso: '0.0525' }]);
  assert.deepEqual(comPiso.trazer.map((t) => [t.id, t.piso, t.custo, Boolean(t.dados)]), [['a', '2', null, true], ['b', '2.5', '1.00', false]]);
  assert.deepEqual(comPiso.conferir, ['3', '2']);
  assert.deepEqual(f(atuais, null), { trazer: [], conferir: [] });
});
