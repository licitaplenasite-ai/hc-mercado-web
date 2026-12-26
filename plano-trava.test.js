/* global setImmediate -- global do Node */
'use strict';
// 26/12 (QA da pré-carga): na volta com token vencido, meu_plano falhava e a tela esperava 3 s; quem está com o teste
// encerrado via a tela inteira nesse tempo. Agora o <main> fica escondido até o plano responder, e a leitura espera a
// trava (trava-sessao.js, __lpSessaoConferida) renovar o token em vez do relógio.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const fonte = fs.readFileSync(path.join(__dirname, 'plano-trava.js'), 'utf8');
const esperar = () => new Promise((r) => setImmediate(r));

function rodar({ expiraEm, plano }) {
  const main = { style: { visibility: '' }, children: [], prepend() {}, setAttribute() {}, querySelectorAll: () => [] };
  const guardado = { 'sb-x-auth-token': JSON.stringify({ access_token: 'tok', expires_at: expiraEm }) };
  let conferir;
  const pedidos = [];
  const janela = { __lpSessaoConferida: new Promise((ok) => { conferir = ok; }) };
  const ctx = {
    window: janela, SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k', Date, JSON, Object, Promise, Boolean,
    localStorage: { getItem: (k) => guardado[k] ?? null, ...guardado },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout: () => 0, requestAnimationFrame: () => 0, MutationObserver: class { observe() {} },
    fetch: async () => { pedidos.push(1); return { ok: true, json: async () => plano }; },
    document: { readyState: 'complete', body: {}, head: { append() {} }, getElementById: () => null, querySelector: (s) => (s === 'main' ? main : null),
      querySelectorAll: () => [], createElement: () => ({ append() {}, setAttribute() {}, classList: { contains: () => false } }) },
  };
  vm.runInNewContext(fonte, ctx);
  return { main, pedidos, conferir };
}

test('token vencido: esconde o main, só lê o plano depois da sessão renovada e mostra de novo', async () => {
  const { main, pedidos, conferir } = rodar({ expiraEm: Math.floor(Date.now() / 1000) - 60, plano: { nome: 'Empresa' } });
  await esperar();
  assert.equal(main.style.visibility, 'hidden');
  assert.equal(pedidos.length, 0, 'não pede com o token vencido');
  conferir();
  for (let i = 0; i < 5; i++) await esperar();
  assert.equal(pedidos.length, 1);
  assert.equal(main.style.visibility, '');
});

test('token válido: lê na hora, sem esconder o main', async () => {
  const { main, pedidos } = rodar({ expiraEm: Math.floor(Date.now() / 1000) + 3600, plano: { nome: 'Empresa' } });
  for (let i = 0; i < 3; i++) await esperar();
  assert.equal(pedidos.length, 1);
  assert.equal(main.style.visibility, '');
});
