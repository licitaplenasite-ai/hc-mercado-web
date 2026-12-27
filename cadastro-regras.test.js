const test = require('node:test');
const assert = require('node:assert/strict');
const { formatarCnpj, formatarTelefone, emailJaCadastrado } = require('./cadastro-regras.js');

test('CNPJ válido sai sempre com máscara, digitado de qualquer jeito', () => {
  assert.equal(formatarCnpj('11222333000181'), '11.222.333/0001-81');
  assert.equal(formatarCnpj(' 11.222.333/0001-81 '), '11.222.333/0001-81');
});

test('CNPJ vazio passa (opcional); dígito errado, curto ou repetido é recusado', () => {
  assert.equal(formatarCnpj(''), '');
  assert.equal(formatarCnpj('11.222.333/0001-82'), null);
  assert.equal(formatarCnpj('1122233300018'), null);
  assert.equal(formatarCnpj('00000000000000'), null);
});

test('telefone: celular, fixo e com +55 saem no mesmo formato', () => {
  assert.equal(formatarTelefone('92981937781'), '(92) 98193-7781');
  assert.equal(formatarTelefone('+55 (92) 98193-7781'), '(92) 98193-7781');
  assert.equal(formatarTelefone('9233334444'), '(92) 3333-4444');
  assert.equal(formatarTelefone('(092) 98193-7781'), '(92) 98193-7781');
  assert.equal(formatarTelefone(''), '');
});

test('telefone sem DDD ou com dígito a mais é recusado', () => {
  assert.equal(formatarTelefone('981937781'), null);
  assert.equal(formatarTelefone('929819377810'), null);
});

test('e-mail repetido: usuário sem identidades = já tinha conta', () => {
  assert.equal(emailJaCadastrado({ user: { identities: [] } }), true);
  assert.equal(emailJaCadastrado({ user: { identities: [{ id: 'x' }] } }), false);
  assert.equal(emailJaCadastrado({ user: null }), false);
  assert.equal(emailJaCadastrado(null), false);
});
