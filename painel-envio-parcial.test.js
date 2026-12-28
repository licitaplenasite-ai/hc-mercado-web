// Revisão 28/12 (M2): envio parcial do resumo (teto de destinatários) aparece como aviso e só os enviados viram contato.
const test = require('node:test');
const assert = require('node:assert/strict');
const fonte = require('node:fs').readFileSync(require.resolve('./painel.html'), 'utf8');

test('envio parcial: aviso (não sucesso) com a mensagem do servidor e contato só dos enviados', () => {
  const trecho = fonte.slice(fonte.indexOf('const naoEnviados = Array.isArray(dados.naoEnviados)'), fonte.indexOf('if (contatoSalvo === false)'));
  assert.ok(trecho.length > 0);
  assert.match(trecho, /registrarEnvio\(\{usuarioId: usuarioEnvio, destinos: enviados,/);
  assert.match(trecho, /aviso\.className = naoEnviados\.length \? "aviso" : "aviso aviso-sucesso"/);
  assert.match(trecho, /naoEnviados\.length\s*\? \(dados\.mensagem/);
  assert.doesNotMatch(fonte, /registrarEnvio\(\{usuarioId: usuarioEnvio, destinos, nome/);
});
