'use strict';
// Lote 2 da varredura no celular (28/12, 375x812): Hoje pelo menu com processo aberto, seletor de empresa do Meu dia,
// voltar que fecha o menu da conta e a gaveta de filtros, topo do painel com 56 px e poda do cache do boletim.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ler = (f) => fs.readFileSync(require.resolve('./' + f), 'utf8');
const painel = ler('painel.html');
const trecho = (texto, de, ate) => {
  const i = texto.indexOf(de);
  const f = texto.indexOf(ate, i);
  assert.ok(i >= 0 && f > i, `trecho não achado: ${de}`);
  return texto.slice(i, f);
};

function armazenamentoFalso(inicial) {
  const m = new Map(Object.entries(inicial));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    removeItem: (k) => { m.delete(k); },
    chaves: () => [...m.keys()].sort(),
  };
}
function podar() {
  const ctx = {};
  vm.runInNewContext(`const BOL_CACHE_VERSAO = 3;
    ${trecho(painel, '  const CACHE_BOLETIM_MAX', '  function salvarCacheResultadoBoletim(')}
    this.podar = podarCacheBoletim;`, ctx);
  return ctx.podar;
}
const cache = (dia) => JSON.stringify({ salvoEm: `2026-12-${dia}T10:00:00.000Z`, resultados: [] });

test('poda do cache do boletim: fica a chave atual e as 2 mais recentes; v2 sai; filtro e sessão ficam', () => {
  const ls = armazenamentoFalso({
    'hc_boletim_resultado_v2:AM:x': cache(1),
    'hc_boletim_resultado_v2:AM:y': cache(2),
    'hc_boletim_resultado_v3:u:e1:AM:a': cache(10),
    'hc_boletim_resultado_v3:u:e1:AM:b': cache(20),
    'hc_boletim_resultado_v3:u:e2:AM:c': cache(25),
    'hc_boletim_resultado_v3:u:e3:AM:d': cache(5),
    'hc_boletim_resultado_v3:u:e1:AM:quebrado': '{não é json',
    'hc_boletim_filtro:u:e1': '{"ufs":["AM"]}',
    'sb-abc-auth-token': '{"access_token":"t"}',
    lp_trava_aprovado: '1',
  });
  podar()(ls, 'hc_boletim_resultado_v3:u:e1:AM:a');
  assert.deepEqual(ls.chaves(), [
    'hc_boletim_filtro:u:e1',
    'hc_boletim_resultado_v3:u:e1:AM:a',
    'hc_boletim_resultado_v3:u:e1:AM:b',
    'hc_boletim_resultado_v3:u:e2:AM:c',
    'lp_trava_aprovado',
    'sb-abc-auth-token',
  ]);
});

test('poda do cache do boletim: chave nova (ainda não gravada) conta no limite e não apaga nada fora do boletim', () => {
  const ls = armazenamentoFalso({ 'hc_boletim_resultado_v3:a': cache(1), 'hc_boletim_resultado_v3:b': cache(2), outra: 'x' });
  podar()(ls, 'hc_boletim_resultado_v3:nova');
  assert.deepEqual(ls.chaves(), ['hc_boletim_resultado_v3:a', 'hc_boletim_resultado_v3:b', 'outra']);
  const salvar = trecho(painel, '  function salvarCacheResultadoBoletim(', '  function metaBoletim(');
  assert.ok(salvar.indexOf('podarCacheBoletim(localStorage, chaveCacheBoletim(filtro))') < salvar.indexOf('localStorage.setItem'), 'poda antes de gravar');
});

test('Hoje pelo menu: a casca avisa a tela já viva mostrada de novo (push) e o Hoje volta para a lista', () => {
  const casca = ler('casca.js');
  const abrir = trecho(casca, "  function abrir(href, historico = 'push') {", '  // Só troca a classe de dois itens');
  assert.match(abrir, /let reaberta = !!t && !u\.search;/);
  // Tela recarregada já abre no endereço novo: não recebe o aviso.
  assert.equal((abrir.match(/reaberta = false; recarregar\(t, /g) || []).length, 3);
  assert.match(abrir, /exibir\(t, historico, u\.hash \? rotaDe\(u\) : '', reaberta\)/);
  assert.match(casca, /if \(historico === 'push' && reaberta\) \{ try \{ t\.frame\.contentWindow\.dispatchEvent\(new t\.frame\.contentWindow\.CustomEvent\('lp:casca-pedida'\)\)/);
  const app = ler('app-comercial.js');
  assert.match(app, /addEventListener\('lp:casca-pedida', \(\) => \{\s*if \(ctrl\.estado\(\)\.visao === 'hoje'\) return;\s*if \(historico\) historico\.voltarPeloBotao\(\); else ctrl\.voltarHoje\(\);/);
});

test('voltar do celular fecha o menu da conta (todas as telas com menu-lateral.js) e a gaveta de filtros do painel', () => {
  const ml = ler('menu-lateral.js');
  assert.match(ml, /window\.criarPilhaVoltar\(window, \[\{ el: caixa, aberto: \(\) => !caixa\.hidden, fechar: \(\) => abrir\(false\) \}\]\)/);
  assert.match(ml, /'lp:casca-visivel'[\s\S]{0,120}visivel === false && !caixa\.hidden\) setTimeout\(\(\) => abrir\(false\), 0\)/);
  for (const p of ['bdi', 'mao-de-obra', 'operacao', 'orcamento-obra', 'orgao', 'processos', 'prospeccao', 'quadros', 'sinapi', 'sistema']) {
    assert.ok(ler(`${p}.html`).includes('<script src="voltar-fecha-modal.js"></script><script src="menu-lateral.js"></script>'), `${p}: pilha antes do menu`);
  }
  const pilha = trecho(painel, '<script src="voltar-fecha-modal.js"></script>', '<main>');
  assert.match(pilha, /\.layout-filtros \.filtros-coluna[\s\S]*gaveta-aberta[\s\S]*filtrosColuna\?\.abrirGaveta\(false\)/);
  assert.ok(pilha.indexOf('filtros-coluna') < pilha.indexOf('window.criarPilhaVoltar(window, itens)'));
});

test('celular: seletor do Meu dia cabe na tela e o topo do painel tem 56 px como o das outras telas', () => {
  const md = trecho(ler('meu-dia.css'), '@media (max-width: 640px)', '@media (prefers-reduced-motion');
  assert.match(md, /\.md-filtro select \{ width: 100%; min-width: 0; \}/);
  assert.match(md, /\.md-filtro \{ min-width: 0; width: 100%; grid-template-columns: minmax\(0, 1fr\); \}/);
  const pd = trecho(ler('painel-design.css'), '@media (max-width: 480px)', '@media (max-width: 360px)');
  assert.match(pd, /header \{ display: flex; align-items: center; height: 56px; box-sizing: border-box; padding-top: 0; padding-bottom: 0; \}/);
});
