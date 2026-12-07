// Agente de peças do Jurídico: prazo, escolha do modelo, montagem e isolamento por empresa; rota da IA (juridico-peca).
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../juridico-agente.js');
const J = require('../juridico-base.js');
const { handler, lerRascunho } = require('../netlify/functions/juridico-peca');

const EMPRESA = { id: 'emp-a', razao_social: 'Empresa A Ltda', cnpj: '12345678000190' };
const PERFIL = { endereco: 'Rua A, 1, Manaus/AM', representante: 'Maria', cargo: 'Sócia' };
const PROCESSO = { id: 'p1', empresa_id: 'emp-a', numero: '90012/2026', orgao: 'Prefeitura X', objeto: 'Material de limpeza', abertura: '2026-12-10', ata: '2026-12-04' };

test('prazo: impugnação 3 dias úteis antes da abertura; recurso 3 depois da ata; sanção 15 dias úteis; aceita DD/MM/AAAA', () => {
  // 10/12/2026 é quinta: 3 dias úteis antes = segunda 07/12.
  assert.equal(A.prazoDaPeca('impugnacao', '2026-12-10').ultimoDia, '2026-12-07');
  assert.equal(A.prazoDaPeca('esclarecimento', '10/12/2026').ultimoDia, '2026-12-07');
  // Ata em sexta 04/12: seg 07, ter 08, qua 09.
  assert.equal(A.prazoDaPeca('recurso', '2026-12-04').ultimoDia, '2026-12-09');
  // Contrarrazões divulgadas em 23/12: 24, 28 e 29 (25/12 é feriado, fim de semana não conta).
  assert.equal(A.prazoDaPeca('contrarrazao', '2026-12-23').ultimoDia, '2026-12-29');
  assert.match(A.prazoDaPeca('recurso_sancao', '2026-12-01').base.dispositivo, /art\. 166/);
  assert.equal(A.prazoDaPeca('recurso_sancao', '2026-12-01').ultimoDia, '2026-12-22');
  // Sem prazo contável ou sem data: null.
  assert.equal(A.prazoDaPeca('reequilibrio', '2026-12-01'), null);
  assert.equal(A.prazoDaPeca('intencao_recurso', '2026-12-01'), null);
  assert.equal(A.prazoDaPeca('recurso', ''), null);
  assert.equal(A.prazoDaPeca('recurso', '31-12-2026'), null);
});

test('escolha do modelo: os 7 tipos pedidos existem nos modelos; tipo desconhecido não escolhe nada', () => {
  assert.deepEqual(Object.keys(A.TIPOS), ['esclarecimento', 'impugnacao', 'intencao_recurso', 'recurso', 'contrarrazao', 'recurso_sancao', 'reequilibrio']);
  for (const t of Object.keys(A.TIPOS)) assert.equal(A.escolherModelo(t)?.codigo, t);
  assert.equal(A.escolherModelo('declaracoes'), null);
  assert.equal(A.escolherModelo('__proto__'), null);
  assert.equal(A.escolherModelo(undefined), null);
});

test('montagem: qualificação da empresa, fatos do processo, fundamentos com artigos, prazo calculado e marcador para revisar', () => {
  const contexto = A.montarContexto({ processo: PROCESSO,
    itens: [{ identificador: '3', situacao: 'desclassificado', motivo: 'Marca diferente da exigida' }, { identificador: '4', situacao: 'ganho', motivo: 'x' }],
    mudancas: [{ tipo: 'chat', resumo: 'Pregoeiro: proposta recusada no item 3', detectado_em: '2026-12-04T15:00:00Z' }, { tipo: 'arquivo_novo', resumo: 'anexo' }],
    resumo: 'Resumo do edital' });
  assert.equal(contexto.perdas.length, 1);
  assert.equal(contexto.registros.length, 1);
  const peca = A.montarPeca({ tipo: 'recurso', processo: PROCESSO, empresa: EMPRESA, perfil: PERFIL, contexto, hoje: '07/12/2026' });
  assert.equal(peca.modelo, 'recurso');
  assert.match(peca.texto, /Empresa A Ltda, inscrita no CNPJ sob o nº 12\.345\.678\/0001-90, com sede em Rua A, 1, Manaus\/AM/);
  assert.match(peca.texto, /Item 3: desclassificado – Marca diferente da exigida/);
  assert.match(peca.texto, /Pregoeiro: proposta recusada no item 3/);
  assert.match(peca.texto, /art\. 12, III/);
  assert.match(peca.texto, /último dia é 09\/12\/2026 \(quarta-feira\)/);
  assert.match(peca.texto, /A intimação ou a lavratura da ata ocorreu em 04\/12\/2026/);
  assert.match(peca.texto, /\[PREENCHER:/, 'a peça nunca sai sem algo para a pessoa revisar');
  assert.match(peca.aviso, /não protocola/);
  // Rascunho da IA entra só nos campos do modelo e não injeta variável.
  const comIA = A.montarPeca({ tipo: 'recurso', processo: PROCESSO, empresa: EMPRESA, perfil: PERFIL, contexto,
    rascunho: { fundamentos: 'Fundamento {{cnpj}} da IA (art. 165).', sancao: 'campo de outra peça', cnpj: '000' } });
  assert.match(comIA.texto, /Fundamento\s+cnpj\s+da IA/);
  assert.doesNotMatch(comIA.texto, /campo de outra peça/);
  assert.match(comIA.texto, /12\.345\.678\/0001-90/);
  // Sem dados de contexto, fatos ficam para preencher; data informada pela pessoa vale para contrarrazões.
  const contra = A.montarPeca({ tipo: 'contrarrazao', processo: PROCESSO, empresa: EMPRESA, dataEvento: '2026-12-23' });
  assert.match(contra.texto, /\[PREENCHER: fatos\]/);
  assert.match(contra.texto, /29\/12\/2026/);
  assert.throws(() => A.montarPeca({ tipo: 'protocolo', processo: PROCESSO }), /desconhecido/);
});

test('isolamento por empresa: lista só os processos da empresa ativa e recusa montar com processo de outra', () => {
  const lista = [PROCESSO, { ...PROCESSO, id: 'p2', empresa_id: 'emp-b' }, null];
  assert.deepEqual(A.processosDaEmpresa(lista, 'emp-a').map((p) => p.id), ['p1']);
  assert.deepEqual(A.processosDaEmpresa(lista, 'emp-c'), []);
  assert.equal(A.processosDaEmpresa(lista.slice(0, 2), null).length, 2);
  assert.deepEqual(A.processosDaEmpresa(undefined, 'emp-a'), []);
  assert.throws(() => A.montarPeca({ tipo: 'recurso', processo: { ...PROCESSO, empresa_id: 'emp-b' }, empresa: EMPRESA }), /não é da empresa ativa/);
});

test('rascunho da IA: recusa artigo fora da lista, acórdão e súmula; aceita o que cita artigos conferidos', () => {
  assert.deepEqual(lerRascunho('{"fatos":"Fato.","fundamentos":"Nos termos do art. 165 e do art. 12, III."}'), { fatos: 'Fato.', fundamentos: 'Nos termos do art. 165 e do art. 12, III.' });
  assert.equal(lerRascunho('{"fundamentos":"Conforme o art. 999."}'), null);
  assert.equal(lerRascunho('{"fundamentos":"Acórdão 1234/2024-Plenário."}'), null);
  assert.equal(lerRascunho('{"fundamentos":"Súmula 263 do TCU."}'), null);
  assert.equal(lerRascunho(JSON.stringify({ fatos: 'Fato.', fundamentos: 'art. 165, I; '.repeat(13) })), null);
  assert.equal(lerRascunho('não é json'), null);
  assert.equal(lerRascunho('{"pedido":"só pedido"}'), null);
});

test('rota juridico-peca: login antes de tudo, cota antes da IA, CORS restrito e tipo validado', async () => {
  const ev = (body, extra = {}) => ({ httpMethod: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify(body), ...extra });
  const env = { GEMINI_API_KEY: 'x' };
  const chamadas = [];
  const deps = {
    env, autenticar: async () => { chamadas.push('auth'); return { ok: true, userId: 'u1' }; },
    limitar: async (u, nome) => { chamadas.push(`limite:${nome}`); return { ok: true }; },
    responder: async (_m, opcoes) => { chamadas.push('ia'); const t = '{"fatos":"F.","fundamentos":"art. 165."}'; return opcoes.validar(t) ? { ok: true, texto: t } : { ok: false }; },
  };
  const ok = await handler(ev({ tipo: 'recurso', contexto: { perdas: [] } }), deps);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(chamadas, ['auth', 'limite:juridico-peca', 'ia']);
  assert.equal(ok.headers['Access-Control-Allow-Origin'], 'https://licitaplena.com.br');
  assert.deepEqual(JSON.parse(ok.body).rascunho, { fatos: 'F.', fundamentos: 'art. 165.' });

  const semLogin = await handler(ev({ tipo: 'recurso', contexto: {} }), { ...deps, autenticar: async () => ({ ok: false, status: 401, erro: 'login' }) });
  assert.equal(semLogin.statusCode, 401);
  const semCota = await handler(ev({ tipo: 'recurso', contexto: {} }), { ...deps, limitar: async () => ({ ok: false, status: 429, erro: 'limite' }), responder: async () => { throw new Error('não devia chamar a IA'); } });
  assert.equal(semCota.statusCode, 429);
  assert.equal((await handler(ev({ tipo: 'declaracoes', contexto: {} }), deps)).statusCode, 400);
  assert.equal((await handler(ev({ tipo: 'recurso', contexto: {} }), { ...deps, env: {} })).statusCode, 503);
  assert.equal((await handler(ev({ tipo: 'recurso', contexto: { x: 'a'.repeat(15000) } }), deps)).statusCode, 413);
  const iaInventou = await handler(ev({ tipo: 'recurso', contexto: {} }), { ...deps, responder: async () => ({ ok: false }) });
  assert.equal(iaInventou.statusCode, 502);
  assert.equal((await handler({ httpMethod: 'GET', headers: {} }, deps)).statusCode, 405);
});

test('conteúdo novo: recurso contra sanção e perguntas novas citam os artigos certos', () => {
  const r = (id) => J.PERGUNTAS.find((p) => p.id === id);
  assert.match(r('prazo-recurso-sancao').resposta, /15 dias úteis.*5 dias úteis.*20 dias úteis/);
  assert.match(r('sancoes-inidoneidade-reconsideracao').bases[0].dispositivo, /art\. 167/);
  assert.match(r('prazo-contagem').bases[0].dispositivo, /art\. 183/);
  assert.match(r('me-epp-pregao-5min').resposta, /5 minutos/);
  assert.match(J.obterModelo('recurso_sancao').texto, /art\. 166/);
});
