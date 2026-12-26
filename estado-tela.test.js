'use strict';
// 24/11 (dono: "trocar de tela tem que continuar do jeito que tá"): estado guardado por tela nesta aba. O que pode
// quebrar: mostrar o resultado de outra conta/empresa, guardar acima do limite, nunca conferir de novo o que envelheceu.
const test = require('node:test');
const assert = require('node:assert');

function armazenamento(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), mapa: m };
}
const token = (id) => JSON.stringify({ access_token: 'a', user: { id } });
globalThis.localStorage = armazenamento({ 'sb-x-auth-token': token('u1'), licitaplena_empresa_operacional_id: 'e1' });
globalThis.sessionStorage = armazenamento();
const E = require('./estado-tela.js');
const localStorage = globalThis.localStorage;

test('guarda e lê o resultado da tela; novo até 15 min, velho depois', () => {
  const t = 1_000_000_000_000;
  assert.ok(E.guardar('mercado', { termo: 'notebook' }, t));
  assert.deepEqual(E.ler('mercado', t + 60_000), { dado: { termo: 'notebook' }, em: t, velho: false });
  assert.equal(E.ler('mercado', t + 16 * 60_000).velho, true);
  assert.equal(E.ler('mercado', t + 13 * 3600_000), null, 'passou de 12 h: some');
});

test('outra conta ou outra empresa não vê o que foi guardado', () => {
  E.guardar('precos', { termo: 'papel' });
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e2');
  assert.equal(E.ler('precos'), null);
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e1');
  localStorage.setItem('sb-x-auth-token', token('u2'));
  assert.equal(E.ler('precos'), null);
  localStorage.setItem('sb-x-auth-token', token('u1'));
  assert.deepEqual(E.ler('precos').dado, { termo: 'papel' });
});

test('sem login guardado nada é gravado', () => {
  const antes = localStorage.getItem('sb-x-auth-token');
  localStorage.removeItem('sb-x-auth-token');
  assert.equal(E.guardar('x', 1), false);
  assert.equal(E.ler('x'), null);
  localStorage.setItem('sb-x-auth-token', antes);
});

test('acima do limite não guarda e apaga o guardado antigo da mesma tela', () => {
  E.guardar('grande', 'pequeno');
  assert.equal(E.guardar('grande', 'x'.repeat(E.LIMITE)), false);
  assert.equal(E.ler('grande'), null);
});

test('armazenamento cheio: apaga as outras telas guardadas e tenta de novo', () => {
  E.guardar('a', 1); E.guardar('b', 2);
  const s = globalThis.sessionStorage, original = s.setItem;
  let falhas = 1;
  s.setItem = (k, v) => { if (falhas-- > 0) throw new Error('QuotaExceededError'); original(k, v); };
  assert.ok(E.guardar('c', 3));
  s.setItem = original;
  assert.equal(E.ler('a'), null);
  assert.equal(E.ler('c').dado, 3);
});

test('limparTudo apaga só as chaves lp_ do sistema nesta aba', () => {
  const s = globalThis.sessionStorage;
  E.guardar('mercado', { termo: 'x' });
  s.setItem('lp_trava_aprovado', '1'); s.setItem('lp_selo_plano', '1'); s.setItem('lp_topo_u1', '1'); s.setItem('outra_coisa', '1');
  globalThis.localStorage.setItem('lp_trava_aprovado', '1'); // marca da trava guardada para a volta no outro dia
  E.limparTudo();
  assert.deepEqual([...s.mapa.keys()], ['outra_coisa']);
  assert.equal(globalThis.localStorage.getItem('lp_trava_aprovado'), null);
});

// 03/12 (dono: "da segunda vez abre na hora, com o último dado; atualiza em silêncio"): dados das ferramentas no
// localStorage (sobrevivem a F5). O que pode quebrar: mostrar dado de outra empresa/conta, consultar dentro da validade,
// nunca consultar depois dela, sobrar dado depois do Sair, redesenhar sem mudança.
test('mostrarEAtualizar: 1ª vez busca; dentro da validade mostra o salvo sem consultar; vencido mostra e confere ao fundo', async () => {
  let t = 2_000_000_000_000, buscas = 0;
  const agora = () => t;
  const vistos = [];
  const mostrar = (d, i) => vistos.push([d, i.salvo]);
  const buscar = async () => { buscas++; return { n: buscas === 3 ? 2 : 1 }; };
  await E.mostrarEAtualizar('dash', buscar, mostrar, { validadeMs: 60_000, agora });
  assert.deepEqual(vistos, [[{ n: 1 }, false]]);
  t += 30_000;
  await E.mostrarEAtualizar('dash', buscar, mostrar, { validadeMs: 60_000, agora });
  assert.equal(buscas, 1, 'dentro da validade não consulta');
  assert.deepEqual(vistos[1], [{ n: 1 }, true]);
  t += 60_000;
  await E.mostrarEAtualizar('dash', buscar, mostrar, { validadeMs: 60_000, agora });
  assert.equal(buscas, 2, 'vencido: consulta ao fundo');
  assert.equal(vistos.length, 3, 'mesmo dado: não redesenha');
  await E.mostrarEAtualizar('dash', buscar, mostrar, { validadeMs: 60_000, forcar: true, agora });
  assert.equal(buscas, 3, 'Atualizar consulta mesmo dentro da validade');
  assert.deepEqual(vistos.at(-1), [{ n: 2 }, false], 'dado mudou: desenha o novo');
  assert.ok([...localStorage.mapa.keys()].some((k) => k.startsWith('lp_dados:u1:e1:dash')), 'fica no localStorage para o F5');
});

test('mostrarEAtualizar: chave por empresa; troca de empresa no meio da consulta não desenha na outra', async () => {
  await E.mostrarEAtualizar('quadro', async () => 'da e1', () => {});
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e2');
  assert.equal(E.lerDados('quadro'), null, 'e2 não vê o dado da e1');
  const vistos = [];
  let soltar;
  const pendente = E.mostrarEAtualizar('quadro', () => new Promise((ok) => { soltar = ok; }), (d) => vistos.push(d));
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e1');
  soltar('da e2');
  await pendente;
  assert.deepEqual(vistos, [], 'a e1 voltou à tela: o dado da e2 não aparece');
  assert.equal(E.lerDados('quadro').dado, 'da e1');
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e2');
  assert.equal(E.lerDados('quadro').dado, 'da e2', 'guardado na chave de quem pediu');
  localStorage.setItem('licitaplena_empresa_operacional_id', 'e1');
  localStorage.setItem('sb-x-auth-token', token('u2'));
  assert.equal(E.lerDados('quadro'), null, 'outra conta não vê');
  localStorage.setItem('sb-x-auth-token', token('u1'));
});

test('mostrarEAtualizar: falha com salvo mantém o salvo; sem salvo a falha sobe', async () => {
  E.guardarDados('orgaos', [1]);
  assert.deepEqual(await E.mostrarEAtualizar('orgaos', async () => { throw new Error('rede'); }, () => {}, { forcar: true }), [1]);
  await assert.rejects(E.mostrarEAtualizar('nada-salvo', async () => { throw new Error('rede'); }, () => {}), /rede/);
});

test('dado com mais de 3 dias não aparece', () => {
  const t = 3_000_000_000_000;
  E.guardarDados('velho', 1, t);
  assert.equal(E.lerDados('velho', t + 2 * 86400_000).dado, 1);
  assert.equal(E.lerDados('velho', t + 4 * 86400_000), null);
});

test('limparTudo (Sair) apaga os dados das ferramentas da memória e do localStorage, e mais nada', () => {
  E.guardarDados('funil', { etapas: [] });
  localStorage.setItem('hc_boletim_filtro', 'fica');
  E.limparTudo();
  assert.equal(E.lerDados('funil'), null);
  assert.ok(![...localStorage.mapa.keys()].some((k) => k.startsWith('lp_dados:')));
  assert.equal(localStorage.getItem('hc_boletim_filtro'), 'fica');
});
