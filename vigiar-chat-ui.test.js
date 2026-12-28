'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('./vigiar-chat-ui.js');

const PCP = 'https://www.portaldecompraspublicas.com.br/processos/RN/Prefeitura-1357/RPE-12-2026-524092';

test('sessaoDe: a mais tarde entre o CRM e o PNCP (Concorrência do TRE-AM)', () => {
  assert.equal(V.sessaoDe({ data_sessao: '2026-12-03T18:00:00Z' }, { encerramento_propostas: '2026-11-27T12:00:00Z' }), '2026-12-03T18:00:00.000Z');
  assert.equal(V.sessaoDe({ data_sessao: null }, { encerramento_propostas: '2026-11-27T12:00:00Z' }), '2026-11-27T12:00:00.000Z');
  assert.equal(V.sessaoDe({}, null), null);
});

test('portalDe: nuvem no Compras.gov (pelo id da compra ou link), PCP e Compras RJ; extensão nos demais', () => {
  assert.deepEqual(V.portalDe({}, { id_compra: '07000303003232026' }), { portal: 'Compras.gov', nuvem: true, link: true });
  assert.equal(V.portalDe({ url_origem: 'https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=1' }).nuvem, true);
  assert.equal(V.portalDe({ url_origem: PCP }).portal, 'Portal de Compras Públicas');
  assert.equal(V.portalDe({ url_origem: 'https://www.compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=1' }).nuvem, true);
  assert.deepEqual(V.portalDe({ url_origem: 'https://www.bllcompras.com/Process/1' }), { portal: 'bllcompras.com', nuvem: false, link: true });
  assert.deepEqual(V.portalDe({ sistema: 'BNC' }), { portal: 'BNC', nuvem: false, link: false });
  assert.equal(V.portalDe({ sistema: 'Compras.gov.br' }).nuvem, true, 'sistema Compras.gov sem link: lê pelo Serpro');
});

test('faltando: só pergunta a data e o link quando faltam', () => {
  assert.deepEqual(V.faltando({ url_origem: PCP, data_sessao: '2026-12-03T18:00:00Z' }, null), { data: false, link: false });
  assert.deepEqual(V.faltando({ sistema: 'BLL' }, null), { data: true, link: true });
  assert.deepEqual(V.faltando({}, { id_compra: '07000303003232026', encerramento_propostas: '2026-12-03T18:00:00Z' }), { data: false, link: false });
  assert.deepEqual(V.faltando({ url_origem: PCP }, null), { data: true, link: false });
});

test('selo: sem marca nada; com marca diz quando liga e se é nuvem ou extensão', () => {
  assert.equal(V.selo({ chat_vigiar: false }), null);
  const nuvem = V.selo({ chat_vigiar: true, url_origem: PCP, data_sessao: '2026-12-03T18:00:00Z' });
  assert.equal(nuvem.nuvem, true);
  assert.match(nuvem.titulo, /03\/12\/2026,? 15:00/);
  assert.match(nuvem.fonte, /^Nuvem: Portal de Compras Públicas/);
  const ext = V.selo({ chat_vigiar: true, url_origem: 'https://www.bllcompras.com/Process/1' });
  assert.equal(ext.nuvem, false);
  assert.match(ext.titulo, /falta a data/);
  assert.match(ext.fonte, /Precisa da extensão: neste portal \(bllcompras\.com\)/);
});

test('convidarCelular: só uma vez por aparelho e nunca quando o aparelho já deu permissão', () => {
  const guardado = new Map();
  const armazenamento = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v) };
  let aberta = 0;
  const gaveta = { abrir: () => { aberta += 1; } };
  assert.equal(V.convidarCelular({ armazenamento, permissao: 'granted', gaveta, confirmar: () => true }), false);
  assert.equal(V.convidarCelular({ armazenamento, permissao: 'default', gaveta, confirmar: () => true }), true);
  assert.equal(V.convidarCelular({ armazenamento, permissao: 'default', gaveta, confirmar: () => true }), false, 'já convidou');
  assert.equal(aberta, 1);
});

test('emailValido: o e-mail do aviso é obrigatório e conferido antes de salvar ou testar', () => {
  assert.equal(V.emailValido(' alertas@empresa.com.br '), true);
  for (const ruim of ['', 'sem-arroba', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@a.com`]) assert.equal(V.emailValido(ruim), false, ruim);
});

test('vigiaFazSentido: botão no cartão só onde há sessão com chat e a disputa não passou', () => {
  const agora = Date.parse('2026-12-22T12:00:00Z');
  assert.equal(V.vigiaFazSentido({ modalidadeNome: 'Pregão - Eletrônico', encerramento: '2026-12-30T09:00:00' }, agora), true);
  assert.equal(V.vigiaFazSentido({ modalidadeNome: 'Pregão - Eletrônico' }, agora), true, 'sem prazo informado: deixa vigiar');
  assert.equal(V.vigiaFazSentido({ modalidadeNome: 'Pregão - Eletrônico', encerramento: '2026-12-18T09:00:00' }, agora), true, 'sessão pode vir dias depois');
  assert.equal(V.vigiaFazSentido({ modalidadeNome: 'Pregão - Eletrônico', encerramento: '2026-12-01T09:00:00' }, agora), false);
  assert.equal(V.vigiaFazSentido({ modalidadeNome: 'Inexigibilidade' }, agora), false);
  assert.equal(V.vigiaFazSentido({ modalidade: 'Credenciamento' }, agora), false);
  assert.equal(V.vigiaFazSentido(null, agora), false);
});

test('brasiliaParaIso: a data da janela é horário de Brasília, qualquer que seja o fuso do aparelho (Manaus)', () => {
  assert.equal(V.brasiliaParaIso('2026-12-29T09:00'), '2026-12-29T12:00:00.000Z');
  assert.equal(V.brasiliaParaIso('2026-12-29T09:00:30'), '2026-12-29T12:00:30.000Z');
  assert.equal(V.brasiliaParaIso('2026-12-29T09:00:30.5'), '2026-12-29T12:00:30.500Z');
  assert.equal(V.brasiliaParaIso('2026-12-29T09:00:30.123'), '2026-12-29T12:00:30.123Z');
  assert.equal(V.brasiliaParaIso(''), null);
  assert.equal(V.brasiliaParaIso('lixo'), null);
});
