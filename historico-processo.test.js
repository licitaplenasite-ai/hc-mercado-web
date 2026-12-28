'use strict';
// 28/12 (dono): no Hoje, abrir um processo não criava entrada no histórico e o voltar do Chrome ia para outra
// ferramenta. Regras: abrir empilha uma entrada; voltar mostra o Hoje; avançar reabre; o botão "Voltar para Hoje" não
// deixa entrada órfã; trocar de processo pelo seletor não empilha; entrada de modal não conta como troca.
const test = require('node:test');
const assert = require('node:assert/strict');
const { criarHistoricoProcesso } = require('./historico-processo.js');

// Histórico do navegador de mentira: pilha de states, back/forward disparam popstate como o navegador.
function janela({ trocas = 0 } = {}) {
  const pilha = [null];
  let i = 0;
  const ouvintes = [];
  const outros = {};
  const casca = { trocas };
  const marcasVolta = [];
  const win = {
    location: { href: 'https://x.test/sistema' },
    parent: { __casca: casca },
    history: {
      get state() { return pilha[i]; },
      get length() { return pilha.length; },
      pushState(s) { pilha.splice(i + 1); pilha.push(s); i++; },
      replaceState(s) { pilha[i] = s; },
      back() { marcasVolta.push(win.__lpVoltaPendente); if (i > 0) { i--; ouvintes.forEach((f) => f()); } },
      forward() { if (i < pilha.length - 1) { i++; ouvintes.forEach((f) => f()); } },
    },
    addEventListener: (t, f) => { if (t === 'popstate') ouvintes.push(f); else (outros[t] = outros[t] || []).push(f); },
  };
  const disparar = (t, detail) => (outros[t] || []).forEach((f) => f({ detail }));
  return { win, casca, pilha, posicao: () => i, disparar, marcasVolta };
}
function montar(opcoes = {}) {
  const j = janela(opcoes);
  const chamadas = [];
  const h = criarHistoricoProcesso(j.win, {
    reabrir: opcoes.reabrir || ((e, p) => { chamadas.push(['reabrir', e, p]); h.abriu({ empresaId: e, processoId: p }); }),
    voltar: () => chamadas.push(['voltar']),
  });
  return { ...j, h, chamadas };
}

test('abrir processo empilha uma entrada; voltar mostra o Hoje; avançar reabre o mesmo processo sem empilhar', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  assert.equal(t.pilha.length, 2);
  t.win.history.back();
  assert.deepEqual(t.chamadas, [['voltar']]);
  t.win.history.forward();
  assert.deepEqual(t.chamadas.at(-1), ['reabrir', 'hcm', 'p1']);
  assert.equal(t.pilha.length, 2, 'reabrir pelo avançar não cria outra entrada');
});

test('botão "Voltar para Hoje" consome a entrada (sem avançar órfão para o mesmo lugar)', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.h.voltarPeloBotao();
  assert.equal(t.posicao(), 0);
  assert.deepEqual(t.chamadas, [['voltar']]);
});

test('trocar de processo pelo seletor troca a entrada, não empilha', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.h.abriu({ empresaId: 'hcm', processoId: 'p2' });
  assert.equal(t.pilha.length, 2);
  assert.deepEqual(t.win.history.state.lpProcesso, { empresaId: 'hcm', processoId: 'p2' });
});

test('houve troca de tela da casca depois de abrir: o botão não dá history.back() (voltaria a outra tela)', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.casca.trocas++;
  t.h.voltarPeloBotao();
  assert.equal(t.posicao(), 1, 'fica na entrada');
  assert.equal(t.win.history.state.lpProcesso, undefined, 'mas ela deixa de ser do processo');
  assert.deepEqual(t.chamadas, [['voltar']]);
});

test('voltar que fecha modal (entrada voltarFecha) não troca de tela; voltar ao processo com modal fechado não volta ao Hoje', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.win.history.pushState({ voltarFecha: 1 }); // modal aberto dentro do processo
  t.win.history.back(); // fecha o modal: volta à entrada do processo
  assert.deepEqual(t.chamadas, [['reabrir', 'hcm', 'p1']], 'só reexibe o mesmo processo (o controlador não remonta)');
  t.win.history.forward(); // avança para a entrada do modal
  assert.equal(t.chamadas.length, 1);
});

// Revisão 28/12 do 7075f0b.
test('tela escondida pela casca (saiu durante "Abrindo…"): abrir não empilha entrada invisível', () => {
  const t = montar();
  t.disparar('lp:casca-visivel', { visivel: false });
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  assert.equal(t.pilha.length, 1);
  t.disparar('lp:casca-visivel', { visivel: true });
  t.h.abriu({ empresaId: 'hcm', processoId: 'p2' });
  assert.equal(t.pilha.length, 2);
});

test('botão "Voltar para Hoje" avisa a casca da volta pendente antes do history.back(); o popstate limpa', () => {
  const t = montar();
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.h.voltarPeloBotao();
  assert.deepEqual(t.marcasVolta, [true]);
  assert.equal(t.win.__lpVoltaPendente, false);
});

test('avançar que não reabre (403 ou confirm cancelado) tira o marcador da entrada', async () => {
  const t = montar({ reabrir: async () => false });
  t.h.abriu({ empresaId: 'hcm', processoId: 'p1' });
  t.win.history.back();
  t.win.history.forward();
  await new Promise((r) => setImmediate(r));
  assert.equal(t.posicao(), 1);
  assert.equal(t.win.history.state.lpProcesso, undefined);
});
