const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('./robo-lances.js');

const base = (o = {}) => ({ modo: 'aberto', piso: 8000n, inicial: 10000n, decremento: 50n, semente: 7,
  concorrentes: R.gerarConcorrentes({ semente: 7, quantidade: 3, referencia: 10000n, piso: 8000n }), ...o });

test('centavosDe aceita formatos de reais e recusa zero/negativo/lixo', () => {
  assert.equal(R.centavosDe('12,34'), 1234n);
  assert.equal(R.centavosDe('12.34'), 1234n);
  assert.equal(R.centavosDe('1.234,56'), 123456n);
  assert.equal(R.centavosDe('R$ 0,50'), 50n);
  for (const v of ['0', '0,00', '-1', '1e3', '12,345', '', null, 'abc']) assert.equal(R.centavosDe(v), null);
});

test('decremento em R$ e % nunca fica abaixo da diferença mínima do edital', () => {
  assert.deepEqual(R.decremento({ tipo: 'reais', valor: '0,50' }), { ok: true, centavos: 50n, aviso: '' });
  // 0,5% de R$ 100,00 = R$ 0,50; 0,33% de R$ 100,01 arredonda para cima.
  assert.equal(R.decremento({ tipo: 'percentual', valor: '0,5', referencia: 10000n }).centavos, 50n);
  assert.equal(R.decremento({ tipo: 'percentual', valor: '0,33', referencia: 10001n }).centavos, 34n);
  const ajustado = R.decremento({ tipo: 'reais', valor: '0,10', diferencaMinima: 100n });
  assert.equal(ajustado.centavos, 100n); assert.match(ajustado.aviso, /diferença mínima/);
  for (const valor of ['0', '51', 'x', '1,234']) assert.equal(R.decremento({ tipo: 'percentual', valor, referencia: 10000n }).ok, false);
  assert.equal(R.decremento({ tipo: 'percentual', valor: '1', referencia: null }).ok, false);
  assert.equal(R.decremento({ tipo: 'reais', valor: '0' }).ok, false);
});

test('intervalo nunca abaixo de 20 s nem acima de 10 min', () => {
  assert.equal(R.intervaloMs('5'), 20000);
  assert.equal(R.intervaloMs('30'), 30000);
  assert.equal(R.intervaloMs('99999'), 600000);
  assert.equal(R.intervaloMs('abc'), 20000);
});

test('podeLancar respeita 20 s do próprio lance e 3 s do melhor lance de outro', () => {
  assert.equal(R.podeLancar(1000, {}).ok, true);
  const proprio = R.podeLancar(15000, { ultimoProprioEm: 0 });
  assert.deepEqual([proprio.ok, proprio.esperaMs, proprio.motivo], [false, 5000, 'intervalo_proprio']);
  const melhor = R.podeLancar(31000, { ultimoProprioEm: 0, melhorOutroEm: 30000 });
  assert.deepEqual([melhor.ok, melhor.esperaMs, melhor.motivo], [false, 2000, 'intervalo_melhor']);
  assert.equal(R.podeLancar(33000, { ultimoProprioEm: 0, melhorOutroEm: 30000 }).ok, true);
  // Intervalo configurado abaixo de 20 s não fura a regra.
  assert.equal(R.podeLancar(10000, { ultimoProprioEm: 0 }, 5000).ok, false);
});

test('aceitaLance recusa o que a sala recusaria', () => {
  assert.equal(R.aceitaLance({ valor: 100n, ultimoProprio: 100n, melhor: 90n }).motivo, 'nao_melhora_proprio');
  assert.equal(R.aceitaLance({ valor: 90n, ultimoProprio: 100n, melhor: 90n }).motivo, 'igual_ao_melhor');
  assert.equal(R.aceitaLance({ valor: 89n, ultimoProprio: 100n, melhor: 90n, diferencaMinima: 5n }).motivo, 'diferenca_minima');
  assert.equal(R.aceitaLance({ valor: 85n, ultimoProprio: 100n, melhor: 90n, diferencaMinima: 5n }).ok, true);
  assert.equal(R.aceitaLance({ valor: 95n, ultimoProprio: 100n, melhor: 90n }).ok, true); // lance intermediário
});

test('simulação é determinística, nunca passa do piso e respeita 20 s entre seus lances', () => {
  for (const modo of Object.keys(R.MODOS)) {
    const a = R.simular(base({ modo })), b = R.simular(base({ modo }));
    assert.deepEqual(a.resultado, b.resultado);
    const seus = a.log.filter((e) => e.tipo === 'aceito');
    for (const e of seus) assert.ok(e.valor >= 8000n, `${modo}: lance abaixo do piso`);
    for (let k = 1; k < seus.length; k++) assert.ok(seus[k].t - seus[k - 1].t >= 20000, `${modo}: menos de 20 s entre lances`);
    assert.ok(a.resultado.seu >= 8000n);
    assert.equal(a.log.at(-1).tipo, 'fim');
  }
});

test('lance dos 2 minutos finais prorroga no aberto; aberto e fechado não prorroga e sugere o piso no lance fechado', () => {
  // Concorrente que só reage devagar empurra lances para o fim da etapa.
  const lento = [{ nome: 'C1', inicial: 10500n, piso: 7000n, decremento: 10n, reacaoMs: 530000 }];
  const aberto = R.simular(base({ concorrentes: lento }));
  assert.ok(aberto.resultado.prorrogacoes > 0);
  assert.ok(aberto.resultado.fimMs > R.TEMPOS.aberto);
  const af = R.simular(base({ modo: 'aberto_fechado', concorrentes: lento }));
  assert.equal(af.resultado.prorrogacoes, 0);
  assert.ok(af.log.some((e) => e.tipo === 'sugestao' && /fechado/.test(e.texto) && e.valor === 8000n));
});

test('líder não recebe sugestão e piso inalcançável bloqueia', () => {
  const fraco = [{ nome: 'C1', inicial: 20000n, piso: 19000n, decremento: 100n, reacaoMs: 20000 }];
  const s = R.simular(base({ concorrentes: fraco }));
  assert.equal(s.resultado.voceVenceu, true);
  assert.equal(s.resultado.sugestoes, 0);
  assert.ok(s.log.some((e) => e.tipo === 'bloqueado' && /lidera/.test(e.texto)));
  const forte = [{ nome: 'C1', inicial: 9000n, piso: 1000n, decremento: 500n, reacaoMs: 20000 }];
  assert.ok(R.simular(base({ concorrentes: forte })).log.some((e) => e.tipo === 'bloqueado' && /piso/.test(e.texto)));
});

test('fechado e aberto: proposta mais de 10% acima e fora das 3 melhores não disputa', () => {
  const melhores = [9000n, 9100n, 9200n].map((v, k) => ({ nome: `C${k + 1}`, inicial: v, piso: v, decremento: 10n, reacaoMs: 20000 }));
  const s = R.simular(base({ modo: 'fechado_aberto', concorrentes: melhores, inicial: 11000n }));
  assert.equal(s.resultado.posicao, 4);
  assert.match(s.log.at(-1).texto, /fora da etapa aberta/);
});

test('entradas inválidas são recusadas antes de simular', () => {
  assert.throws(() => R.simular(base({ modo: 'leilao' })));
  assert.throws(() => R.simular(base({ piso: 0n })));
  assert.throws(() => R.simular(base({ piso: 20000n })));
});

test('tela: item sem preço-limite, sem proposta ou com piso acima da proposta não simula', () => {
  const UI = require('./robo-lances-ui.js');
  const cfg = { tipo: 'reais', valor: '0,50', intervalo: '10' };
  assert.match(UI.parametrosItem({ piso: null, inicial: 10000n, cfg }).erro, /preço-limite/);
  assert.match(UI.parametrosItem({ piso: 8000n, inicial: null, cfg }).erro, /proposta/);
  assert.match(UI.parametrosItem({ piso: 12000n, inicial: 10000n, cfg }).erro, /passa da sua proposta/);
  const ok = UI.parametrosItem({ piso: 8000n, inicial: 10000n, cfg, diferencaMinima: 100n });
  assert.deepEqual([ok.ok, ok.decremento, ok.intervalo], [true, 100n, 20000]);
  const reg = UI.entradasRegistro([{ t: 0, tipo: 'concorrente', texto: 'x' }, { t: 5000, tipo: 'sugestao', texto: 'y' }], { itemId: 'i', rotulo: 'Item 1', modo: 'aberto', rodada: 2, em: 'agora' });
  assert.deepEqual(reg.map((e) => e.tipo), ['sugestao']);
});

test('4 casas decimais: lê, formata e simula na unidade de décimo de milésimo', () => {
  assert.equal(R.valorDe('1,2345', 4), 12345n);
  assert.equal(R.valorDe('1,23', 4), 12300n);
  assert.equal(R.valorDe('1,2345', 2), null);
  assert.equal(R.reais(12345n, 4), 'R$ 1,2345');
  assert.equal(R.decremento({ tipo: 'reais', valor: '0,0050', casas: 4 }).centavos, 50n);
  const s = R.simular(base({ casas: 4, piso: 800000n, inicial: 1000000n, decremento: 50n,
    concorrentes: R.gerarConcorrentes({ semente: 7, quantidade: 3, referencia: 1000000n, piso: 800000n }) }));
  const seus = s.log.filter((e) => e.tipo === 'aceito');
  assert.ok(seus.length > 0);
  for (const e of seus) assert.ok(e.valor >= 800000n);
  assert.match(s.log.find((e) => e.tipo === 'sugestao').texto, /R\$ \d+,\d{4}/);
});

test('sem "não aguardar os segundos finais", no aberto só sugere nos 30 s finais da etapa', () => {
  const c1 = [{ nome: 'C1', inicial: 10500n, piso: 9000n, decremento: 50n, reacaoMs: 20000 }];
  const s = R.simular(base({ aguardarFinal: true, concorrentes: c1 }));
  const sugeridas = s.log.filter((e) => e.tipo === 'sugestao');
  assert.ok(sugeridas.length > 0);
  assert.ok(sugeridas[0].t >= R.TEMPOS.aberto - R.JANELA_FINAL_MS, `sugeriu cedo: ${sugeridas[0].t}`);
  // Sem esperar, a primeira sugestão sai logo no início.
  assert.ok(R.simular(base({ concorrentes: c1 })).log.find((e) => e.tipo === 'sugestao').t < 60000);
  assert.equal(s.resultado.voceVenceu, true);
});

test('aberto e fechado "até 10% do 1º": parado na fase inicial, nunca mira o 1º lugar e guarda o piso para o lance fechado', () => {
  const s = R.simular(base({ modo: 'aberto_fechado', estrategia: 'dentro10' }));
  const sugeridas = s.log.filter((e) => e.tipo === 'sugestao');
  const fechado = sugeridas.at(-1);
  assert.match(fechado.texto, /fechado/);
  assert.equal(fechado.valor, 8000n);
  for (const e of sugeridas.slice(0, -1)) assert.ok(e.t >= R.TEMPOS.abertoFechado, 'sugeriu na fase aberta inicial');
  assert.ok(s.log.some((e) => e.tipo === 'bloqueado' && /fase aberta inicial/i.test(e.texto)));
  assert.throws(() => R.simular(base({ estrategia: 'chutar' })));
});

test('alvo dentro de 10%: maior lance na faixa, respeita diferença mínima e piso', () => {
  assert.deepEqual(R.alvoDentroDe10({ melhor: 10000n, meu: 12000n, piso: 8000n }), { ok: true, valor: 11000n, corte: 11000n });
  assert.equal(R.alvoDentroDe10({ melhor: 10000n, meu: 11000n, piso: 8000n }).motivo, 'ja_dentro');
  assert.equal(R.alvoDentroDe10({ melhor: 10000n, meu: 11050n, piso: 8000n, diferencaMinima: 100n }).valor, 10950n);
  assert.equal(R.alvoDentroDe10({ melhor: 10000n, meu: 12000n, piso: 11500n }).motivo, 'piso');
});

test('selo e sugestão ao vivo: ganhando não baixa, perdendo cobre até o piso, empate aparece', () => {
  assert.equal(R.situacaoLance({ meu: 90n, melhorOutro: 100n }), 'ganhando');
  assert.equal(R.situacaoLance({ meu: 100n, melhorOutro: 100n }), 'empate');
  assert.equal(R.situacaoLance({ meu: 110n, melhorOutro: 100n }), 'perdendo');
  assert.equal(R.situacaoLance({ meu: null, melhorOutro: 100n }), null);
  const base2 = { modo: 'aberto', piso: 8000n, decremento: 50n };
  assert.equal(R.sugestaoAoVivo({ ...base2, meu: 9000n, melhorOutro: 9500n }).valor, null);
  assert.equal(R.sugestaoAoVivo({ ...base2, meu: 9600n, melhorOutro: 9500n }).valor, 9450n);
  assert.equal(R.sugestaoAoVivo({ ...base2, meu: 9500n, melhorOutro: 9500n }).selo, 'empate');
  assert.match(R.sugestaoAoVivo({ ...base2, meu: 8100n, melhorOutro: 8020n }).texto, /piso/);
  const af = R.sugestaoAoVivo({ ...base2, modo: 'aberto_fechado', estrategia: 'dentro10', meu: 12000n, melhorOutro: 10000n });
  assert.equal(af.valor, 11000n);
  assert.match(R.sugestaoAoVivo({ ...base2, modo: 'aberto_fechado', estrategia: 'dentro10', meu: 10500n, melhorOutro: 10000n }).texto, /lance fechado/);
});

test('configuração: arredonda para baixo (0 a 4 casas) sem passar do piso e lê a caixa antiga de 4 casas', () => {
  assert.equal(R.arredondarLance(9457n, { arredondar: 1, casas: 2 }), 9450n);
  assert.equal(R.arredondarLance(9457n, { arredondar: 0, casas: 2 }), 9400n);
  assert.equal(R.arredondarLance(94573n, { arredondar: 3, casas: 4 }), 94570n);
  assert.equal(R.arredondarLance(8057n, { arredondar: 0, casas: 2, piso: 8050n }), 8050n);
  assert.deepEqual(R.casasDe({ casas4: true }), { arredondar: 4, casas: 4 });
  assert.deepEqual(R.casasDe({ arredondar: '3' }), { arredondar: 3, casas: 4 });
  assert.deepEqual(R.casasDe({ arredondar: '0' }), { arredondar: 0, casas: 2 });
  assert.deepEqual(R.casasDe({ arredondar: '9' }), { arredondar: 2, casas: 2 });
});

test('próximo lance: variação sorteada fica entre mínima e máxima, nunca abaixo da diferença mínima nem do piso', () => {
  const b = { meu: 10000n, melhorOutro: 9900n, piso: 8000n, decremento: 50n, variacaoMax: 150n, diferencaMinima: 50n };
  const valores = [0, 0.5, 0.999].map((sorteio) => R.proximoLance({ ...b, sorteio }).valor);
  assert.deepEqual(valores, [9850n, 9800n, 9750n]);
  // Sem máxima, a variação é a mínima (comportamento antigo).
  assert.equal(R.proximoLance({ ...b, variacaoMax: null }).valor, 9850n);
  assert.equal(R.proximoLance({ ...b, meu: 9800n }).motivo, 'ja_lider');
  // Arredondar 0 casas: 9.850 → R$ 98,00.
  assert.equal(R.proximoLance({ ...b, variacaoMax: null, arredondar: 0 }).valor, 9800n);
});

test('estratégias sem 1º lugar: parar, melhor posição (baixa aos poucos) e valor limite (vai direto ao piso)', () => {
  const b = { meu: 8500n, melhorOutro: 8020n, piso: 8000n, decremento: 100n, diferencaMinima: 10n };
  assert.equal(R.proximoLance(b).motivo, 'piso');
  assert.deepEqual(R.proximoLance({ ...b, quandoNaoDa1: 'posicao' }), { ok: true, valor: 8400n, tipo: 'posicao', variacao: 100n });
  assert.deepEqual(R.proximoLance({ ...b, quandoNaoDa1: 'limite' }), { ok: true, valor: 8000n, tipo: 'limite', variacao: 100n });
  // No piso não há mais o que baixar, em nenhuma estratégia.
  for (const quandoNaoDa1 of ['parar', 'posicao', 'limite']) assert.equal(R.proximoLance({ ...b, meu: 8000n, quandoNaoDa1 }).ok, false);
  const ao = R.sugestaoAoVivo({ modo: 'aberto', meu: 8500n, melhorOutro: 8020n, piso: 8000n, decremento: 100n, quandoNaoDa1: 'limite' });
  assert.equal(ao.valor, 8000n); assert.match(ao.texto, /valor limite/);
});

test('prévia: sequência de lances até o piso respeita a configuração e para no piso', () => {
  const p = R.previaLances({ inicial: 10000n, piso: 9600n, decremento: 100n, diferencaMinima: 50n });
  assert.deepEqual(p.lances.map((l) => l.valor), [9850n, 9700n]);
  assert.equal(p.fim, 'piso');
  const lim = R.previaLances({ inicial: 10000n, piso: 9600n, decremento: 100n, diferencaMinima: 50n, quandoNaoDa1: 'limite' });
  assert.deepEqual(lim.lances.map((l) => [l.valor, l.tipo]), [[9850n, 'cobrir'], [9700n, 'cobrir'], [9600n, 'limite']]);
  const cinco = R.previaLances({ inicial: 100000n, piso: 1000n, decremento: 100n, variacaoMax: 300n, semente: 3 });
  assert.equal(cinco.lances.length, 5);
  for (const l of cinco.lances) assert.ok(l.valor >= 1000n);
  assert.deepEqual(cinco, R.previaLances({ inicial: 100000n, piso: 1000n, decremento: 100n, variacaoMax: 300n, semente: 3 }));
});

test('simulador aplica estratégia "valor limite" e nunca passa do piso com variação e arredondamento', () => {
  const s = R.simular(base({ quandoNaoDa1: 'limite', variacaoMax: 200n, arredondar: 1 }));
  for (const e of s.log.filter((x) => ['aceito', 'sugestao'].includes(x.tipo))) assert.ok(e.valor >= 8000n);
  const forte = [{ nome: 'C1', inicial: 10500n, piso: 7000n, decremento: 50n, reacaoMs: 20000 }];
  const lim = R.simular(base({ quandoNaoDa1: 'limite', decremento: 70n, concorrentes: forte }));
  assert.ok(lim.log.some((e) => e.tipo === 'sugestao' && /valor limite/.test(e.texto) && e.valor === 8000n));
  assert.ok(!R.simular(base({ decremento: 70n, concorrentes: forte })).log.some((e) => e.tipo === 'sugestao' && e.valor === 8000n && /valor limite/.test(e.texto)));
});

test('tela: estado do item com cor fixa e selo Personalizado só quando foge do padrão geral', () => {
  const UI = require('./robo-lances-ui.js');
  assert.equal(UI.estadoItem({ situacao: 'aguardando' }), 'aguardando');
  assert.equal(UI.estadoItem({ situacao: 'disputa' }), 'aguardando'); // sem lances lidos
  assert.equal(UI.estadoItem({ situacao: 'disputa', selo: 'ganhando' }), 'primeiro');
  assert.equal(UI.estadoItem({ situacao: 'disputa', selo: 'perdendo', meu: 9000n, piso: 8000n }), 'superado');
  assert.equal(UI.estadoItem({ situacao: 'disputa', selo: 'empate', meu: 8000n, piso: 8000n }), 'piso');
  assert.equal(UI.estadoItem({ situacao: 'disputa', selo: 'perdendo', motivo: 'piso' }), 'piso');
  assert.equal(UI.estadoItem({ situacao: 'encerrado', selo: 'ganhando' }), 'encerrado');
  assert.deepEqual(UI.personalizados({ ligado: true, meu: '1,00' }), []);
  assert.deepEqual(UI.personalizados({ valor: '0,50', intervalo: '20' }), ['valor']);
  assert.deepEqual(UI.personalizados({ intervalo: '30' }, { ...UI.PADRAO, intervalo: '30' }), []);
  assert.deepEqual(UI.personalizados({ casas4: true }), ['arredondar']);
  // Variação máxima menor que a mínima é recusada; igual à mínima não sorteia.
  const cfg = { tipo: 'reais', valor: '0,50', valorMax: '0,20', intervalo: '20' };
  assert.match(UI.parametrosItem({ piso: 8000n, inicial: 10000n, cfg }).erro, /máxima/);
  assert.equal(UI.parametrosItem({ piso: 8000n, inicial: 10000n, cfg: { ...cfg, valorMax: '0,50' } }).variacaoMax, null);
  assert.equal(UI.parametrosItem({ piso: 8000n, inicial: 10000n, cfg: { ...cfg, valorMax: '1,00' } }).variacaoMax, 100n);
  assert.equal(UI.parametrosItem({ piso: 8000n, inicial: 10000n, cfg: { ...cfg, valorMax: '', arredondar: '4' } }).casas, 4);
});
