const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./itens-escolha-ui.js');
const ui = require('./itens-processo-ui.js');

test('valor com vírgula e ponto de milhar vira texto do servidor; ponto decimal antigo continua valendo', () => {
  assert.equal(E.normalizarDecimal('52,00', 2), '52.00');
  assert.equal(E.normalizarDecimal(' R$ 1.500,50 ', 2), '1500.50');
  assert.equal(E.normalizarDecimal('10.400,00', 2), '10400.00');
  assert.equal(E.normalizarDecimal('1.500', 2), '1500');
  assert.equal(E.normalizarDecimal('1.10', 2), '1.10');
  assert.equal(E.normalizarDecimal('0,5', 2), '0.5');
  assert.equal(E.normalizarDecimal('2,5', 3), '2.5');
  assert.equal(E.normalizarDecimal('2.500', 3), '2.500'); // quantidade: ponto segue decimal (2,5)
  assert.equal(E.normalizarDecimal('1.5,00', 2), '1.5.00'); // fora do formato: a validação recusa
  assert.equal(E.campoReais('10400.00'), '10.400,00');
  assert.equal(E.campoReais('52'), '52,00');
  assert.equal(E.campoReais(null), '');
});

test('formulário do item aceita vírgula e os totais saem com ponto de milhar', () => {
  const v = ui.validarItemCampos({ identificador: '1', descricao: 'x', quantidade: '200', valorUnitario: '52,00' });
  assert.equal(v.ok, true);
  assert.equal(v.dados.valorUnitario, '52.00');
  assert.equal(ui.reais(ui.totalCentavos(v.dados.quantidade, v.dados.valorUnitario)), 'R$ 10.400,00');
  assert.equal(ui.reais(123456789n), 'R$ 1.234.567,89');
  assert.equal(ui.reais(5n), 'R$ 0,05');
  assert.equal(ui.linhaQuantidade({ quantidade: '200.000', valorUnitario: '1500.00' }, 30000000n), 'Quantidade: 200 · Unitário: R$ 1.500,00 · Total: R$ 300.000,00');
  assert.equal(ui.validarItemCampos({ identificador: '1', descricao: 'x', quantidade: '2', valorUnitario: '1.5,00' }).ok, false);
  assert.equal(ui.validarItemCampos({ identificador: '1', descricao: 'x', quantidade: '2,5', valorUnitario: '0,00' }).ok, false);
});

test('"Só quero os itens: 3, 7, 10-15" vira o conjunto certo; pedaço estranho é apontado', () => {
  const f = E.lerFaixas('3, 7, 10-15');
  assert.equal(f.ok, true);
  assert.deepEqual([...f.numeros], ['3', '7', '10', '11', '12', '13', '14', '15']);
  assert.deepEqual([...E.lerFaixas('5 a 7; 2 até 3 ; 9–8').numeros], ['5', '6', '7', '2', '3', '8', '9']);
  const ruim = E.lerFaixas('3, abc, 0-2');
  assert.equal(ruim.ok, false);
  assert.deepEqual(ruim.erros, ['abc', '0-2']);
  assert.equal(E.lerFaixas('').ok, false);
  assert.equal(E.lerFaixas('1-20000').ok, false);
  assert.equal(E.chaveNumero('007'), '7');
});

const itens = [
  { id: 'a', identificador: '1', descricao: 'Papel A4 sulfite', tipoBeneficio: 1, participar: false },
  { id: 'b', identificador: '2', descricao: 'Caneta azul', tipoBeneficio: 4, participar: true },
  { id: 'c', identificador: '3', descricao: 'Grampeador', tipoBeneficio: 3, participar: false },
  { id: 'd', identificador: '12', descricao: 'Lápis', tipoBeneficio: null, participar: false, marca: 'Faber' },
];
test('filtros: exclusivo, cota, ampla, selecionados, busca por número exato e por texto sem acento', () => {
  const ids = (o) => E.filtrarItens(itens, o).map((i) => i.id);
  assert.deepEqual(ids({ filtro: 'exclusivo' }), ['a']);
  assert.deepEqual(ids({ filtro: 'cota' }), ['c']);
  assert.deepEqual(ids({ filtro: 'ampla' }), ['b', 'd']);
  assert.deepEqual(ids({ filtro: 'selecionados' }), ['b']);
  assert.deepEqual(ids({ filtro: 'nao_selecionados' }), ['a', 'c', 'd']);
  assert.deepEqual(ids({ busca: '1' }), ['a']); // número: item 1, não o 12
  assert.deepEqual(E.filtrarItens([{ id: 'x', identificador: '7', descricao: 'Copo 12 cm' }, { id: 'y', identificador: '12', descricao: 'Copo' }], { busca: '12' }).map((i) => i.id), ['y', 'x']);
  assert.deepEqual(ids({ busca: 'lapis' }), ['d']);
  assert.deepEqual(ids({ busca: 'faber', filtro: 'ampla' }), ['d']);
});

test('ME/EPP: exclusivo e cota reservada pedem confirmação só para quem não é ME/EPP', () => {
  assert.equal(E.bloqueadosParaPorte(itens, 'me').length, 0);
  assert.equal(E.bloqueadosParaPorte(itens, 'epp').length, 0);
  assert.equal(E.bloqueadosParaPorte(itens, 'mei').length, 0);
  assert.deepEqual(E.bloqueadosParaPorte(itens, 'demais').map((i) => i.id), ['a', 'c']);
  assert.deepEqual(E.bloqueadosParaPorte(itens, null).map((i) => i.id), ['a', 'c']);
  assert.match(E.textoConfirmacao(2, 'demais'), /não é ME\/EPP.*2 itens são exclusivos/);
  assert.match(E.textoConfirmacao(1, null), /porte da empresa não está informado/);
  assert.equal(E.textoPorte('epp').situacao, 'ok');
  assert.equal(E.textoPorte('demais').situacao, 'atrasado');
  assert.equal(E.textoPorte(null).situacao, 'atencao');
});

// "Vou participar" instantâneo: a fila junta os cliques e grava em lote em segundo plano.
function filaDeTeste(responder) {
  const pedidos = [], gravados = [], falhas = [];
  let agendado = null;
  const fila = E.criarFila({
    chamar: async (corpo) => { pedidos.push(corpo); return responder(corpo, pedidos.length); },
    aoGravar: (ids, valor) => gravados.push([ids, valor]),
    aoFalhar: (ids, valor, erro) => falhas.push([ids, valor, erro]),
    agendar: (f) => { agendado = f; return 1; }, cancelar: () => { agendado = null; },
  });
  return { fila, pedidos, gravados, falhas, disparar: () => agendado?.() };
}
const ok = (corpo) => ({ r: { ok: true }, j: { gravados: corpo.itemIds.length, participar: corpo.participar } });

test('vários cliques rápidos viram um pedido por valor, sem perder nenhum item; clique novo no mesmo item vence', async () => {
  const t = filaDeTeste(ok);
  t.fila.enfileirar(['a'], true); t.fila.enfileirar(['b'], true); t.fila.enfileirar(['c'], false); t.fila.enfileirar(['b'], false);
  assert.equal(t.pedidos.length, 0, 'nada vai ao servidor antes da espera curta');
  assert.equal(t.fila.desejado('b'), false);
  t.disparar(); await t.fila.descarregar();
  assert.deepEqual(t.pedidos.map((p) => [p.acao, p.itemIds, p.participar]), [['salvarEscolha', ['a'], true], ['salvarEscolha', ['b', 'c'], false]]);
  assert.deepEqual(t.gravados, [[['a'], true], [['b', 'c'], false]]);
  assert.equal(t.fila.pendentes(), 0);
});

test('cliques durante um pedido em voo esperam e saem no lote seguinte (um pedido por vez)', async () => {
  let soltar; const emVoo = new Promise((r) => { soltar = r; });
  let simultaneos = 0, maximo = 0;
  const t = filaDeTeste(async (corpo, n) => { simultaneos++; maximo = Math.max(maximo, simultaneos); if (n === 1) await emVoo; simultaneos--; return ok(corpo); });
  t.fila.enfileirar(['a'], true); t.disparar();
  t.fila.enfileirar(['b'], true); t.fila.enfileirar(['c'], true);
  assert.equal(t.fila.pendentes(), 3);
  soltar(); await t.fila.descarregar();
  assert.equal(maximo, 1);
  assert.deepEqual(t.pedidos.map((p) => p.itemIds), [['a'], ['b', 'c']]);
  assert.equal(t.fila.pendentes(), 0);
});

test('falha no salvamento devolve os itens para desfazer a marca, com o erro do servidor; item com clique mais novo fica de fora', async () => {
  let soltar; const espera = new Promise((r) => { soltar = r; });
  const t = filaDeTeste(async (corpo, n) => { if (n === 1) { await espera; return { r: { ok: false }, j: { erro: 'Item indisponível.' } }; } return ok(corpo); });
  t.fila.enfileirar(['a', 'b'], true); t.disparar();
  t.fila.enfileirar(['b'], false); // clicou de novo enquanto o primeiro pedido ia
  soltar(); await t.fila.descarregar();
  assert.deepEqual(t.falhas, [[['a'], true, 'Item indisponível.']]);
  assert.deepEqual(t.gravados, [[['b'], false]]);
  const rede = filaDeTeste(async () => ({ r: null, j: null }));
  rede.fila.enfileirar(['x'], true); await rede.fila.descarregar();
  assert.deepEqual(rede.falhas, [[['x'], true, null]], 'sem rede: falha sem texto, a tela usa a mensagem própria');
});

// ---------- Licitação por lote e divergência com o Termo de Referência ----------
test('lote na descrição vira sugestão: "LOTE 01 -" e "Grupo 2:" contam; lote no meio do texto ou "lotação" não', () => {
  assert.equal(E.detectarLote('LOTE 01 - Arroz tipo 1'), '1');
  assert.equal(E.detectarLote('Grupo 2: feijão'), '2');
  assert.equal(E.detectarLote('lote nº 3 caneta'), '3');
  assert.equal(E.detectarLote('GRUPO A - material de limpeza'), 'A');
  assert.equal(E.detectarLote('Arroz do lote 4'), null);
  assert.equal(E.detectarLote('Lotação de servidores'), null);
  assert.equal(E.detectarLote(null), null);
});

test('em lote não se cota item solto: marcar 1 item traz o lote inteiro; item solto fica sozinho', () => {
  const itens = [{ id: 'a', lote: '1' }, { id: 'b', lote: '1' }, { id: 'c', lote: '2' }, { id: 'd', lote: null }];
  assert.deepEqual(E.completarLotes([itens[0]], itens).map((i) => i.id), ['a', 'b']);
  assert.deepEqual(E.completarLotes([itens[3]], itens).map((i) => i.id), ['d']);
  assert.deepEqual(E.completarLotes([itens[0], itens[1]], itens).map((i) => i.id), ['a', 'b']);
});

test('lista agrupada: lote 2 antes do 10, itens sem lote no fim, ordem dos itens mantida dentro do lote', () => {
  const v = [{ id: 's', lote: null }, { id: 'x', lote: '10' }, { id: 'y', lote: '2' }, { id: 'z', lote: '10' }];
  assert.deepEqual(E.ordenarPorLote(v).map((i) => i.id), ['y', 'x', 'z', 's']);
});

test('sugestão de lote só para itens ainda sem lote', () => {
  const s = E.sugestoesDeLote([{ id: 'a', descricao: 'LOTE 1 - X' }, { id: 'b', descricao: 'LOTE 1 - Y', lote: '1' }, { id: 'c', descricao: 'Caneta' }]);
  assert.deepEqual(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.map((i) => i.id)])), { 1: ['a'] });
});

test('número de controle do PNCP sai do link do edital; outro site não', () => {
  assert.equal(E.idPncpDaUrl('https://pncp.gov.br/app/editais/12345678000190/2026/45'), '12345678000190-1-000045/2026'); // formato oficial, 6 dígitos
  assert.equal(E.idPncpDaUrl('https://exemplo.gov.br/app/editais/12345678000190/2026/45'), null);
  assert.equal(E.idPncpDaUrl(''), null);
});

test('pergunta de comparação com o TR: cabe em 3000 letras, pede "não encontrado no TR" e conta os itens que ficaram fora', () => {
  const itens = Array.from({ length: 40 }, (_, k) => ({ identificador: String(k + 1), descricao: 'Papel A4 75g branco '.repeat(15), quantidade: '10.000', unidade: 'RESMA', lote: k < 5 ? '1' : null }));
  const p = E.perguntaComparacao(itens);
  assert.ok(p.texto.length <= 3000);
  assert.match(p.texto, /não encontrado no TR/);
  assert.match(p.texto, /Lote 1, item 1: .* \| quantidade 10 RESMA/);
  assert.equal(p.usados, 5); // no máximo 5 por pergunta
  // Linha "Itens:" com 1-2 palavras de cada item: o servidor busca esses nomes no edital (3 letras valem).
  assert.match(p.texto.split('\n')[0], /^Itens: /);
  const linha = (descricoes) => E.perguntaComparacao(descricoes.map((descricao, k) => ({ identificador: String(k + 1), descricao }))).texto.split('\n')[0];
  assert.equal(linha(['SAL refinado iodado', 'OVO branco', 'KIT higiene']), 'Itens: SAL refinado; OVO branco; KIT higiene');
  assert.equal(linha(['MATERIAL DE LIMPEZA: DETERGENTE líquido', '01 - SERVIÇO de manutenção predial', 'PÃO francês 50g']), 'Itens: LIMPEZA DETERGENTE; manutenção predial; PÃO francês');
  assert.equal(p.fora, 35);
  assert.deepEqual(p.itensFora.slice(0, 2).map((i) => i.identificador), ['6', '7']);
  const longos = E.perguntaComparacao(itens.slice(0, 3).map((i) => ({ ...i, descricao: 'x'.repeat(5000) })), 600);
  assert.ok(longos.texto.length <= 600 && longos.fora > 0);
});

test('nome do lote num formato só: "Lote 01" = "01" = "1"; letra maiúscula; espaço vazio = null', () => {
  assert.equal(E.normalizarLote('Lote 01'), '1');
  assert.equal(E.normalizarLote(' 007 '), '7');
  assert.equal(E.normalizarLote('grupo a'), 'GRUPO A');
  assert.equal(E.normalizarLote('LOTEAMENTO NORTE'), 'LOTEAMENTO NORTE'); // só tira a palavra "Lote" inteira
  assert.equal(E.normalizarLote('   '), null);
  assert.equal(E.normalizarLote('Lote '), null);
});

test('lista agrupada: lotes que o collator acha iguais ("a" e "A") não se intercalam', () => {
  const v = [{ id: '1', lote: 'a' }, { id: '2', lote: 'A' }, { id: '3', lote: 'a' }];
  assert.deepEqual(E.ordenarPorLote(v).map((i) => i.lote), ['A', 'a', 'a']);
});

test('marcar todos do filtro: item exclusivo ME/EPP que entra pelo lote também pede confirmação', () => {
  const itens = [{ id: 'a', lote: '1', tipoBeneficio: 5, participar: false }, { id: 'b', lote: '1', tipoBeneficio: 1, participar: false }, { id: 'c', lote: null, tipoBeneficio: 5, participar: false }];
  const lista = E.listaDoFiltro([itens[0]], itens, true); // filtro "Ampla concorrência" mostra só o item a
  assert.deepEqual(lista.map((i) => i.id), ['a', 'b']);
  assert.deepEqual(E.bloqueadosParaPorte(lista, 'demais').map((i) => i.id), ['b']);
});

test('link do edital no PNCP a partir do número de controle (caminho inverso de idPncpDaUrl)', () => {
  assert.equal(E.linkPncp('04011805000191-1-000067/2026'), 'https://pncp.gov.br/app/editais/04011805000191/2026/67');
  assert.equal(E.idPncpDaUrl(E.linkPncp('12345678000190-1-000045/2026')), '12345678000190-1-000045/2026');
  assert.equal(E.linkPncp('fonte:x:1'), null);
});
