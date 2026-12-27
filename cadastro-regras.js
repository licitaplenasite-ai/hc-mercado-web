/* global module, require */
// Regras do formulário de cadastro (cadastro.html). O admin lê o CNPJ e o telefone exatamente como saem daqui,
// então tudo chega no mesmo formato, com máscara, e um CNPJ com dígito errado nem é enviado.
(function (global) {
  'use strict';
  const { cnpjValido } = global.OperacaoIdentificacao || require('./operacao-identificacao.js');
  const digitos = (v) => String(v || '').replace(/\D/g, '');

  // '' = campo vazio (CNPJ é opcional no cadastro); null = inválido; senão o CNPJ com máscara.
  function formatarCnpj(valor) {
    const c = digitos(valor);
    if (!c) return '';
    if (!cnpjValido(c)) return null;
    return c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  }

  // Aceita com ou sem +55 e com ou sem máscara. '' = vazio; null = número com DDD faltando ou dígito a mais.
  function formatarTelefone(valor) {
    let t = digitos(valor);
    if (!t) return '';
    if (t.length > 11 && t.startsWith('55')) t = t.slice(2);
    if (t.length > 10 && t.startsWith('0')) t = t.slice(1); // (092) 98193-7781: zero de discagem antes do DDD
    if (t.length !== 10 && t.length !== 11) return null;
    return t.length === 11 ? t.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3') : t.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3');
  }

  // Com a confirmação de e-mail ligada, o Supabase não devolve erro para e-mail já cadastrado (para não revelar
  // quem tem conta): devolve um usuário sem identidades e não manda e-mail nenhum. Sem esta checagem o cliente
  // via "Cadastro criado!" e ficava esperando um e-mail que nunca chega.
  function emailJaCadastrado(resposta) {
    const identidades = resposta && resposta.user && resposta.user.identities;
    return Array.isArray(identidades) && identidades.length === 0;
  }

  const api = { formatarCnpj, formatarTelefone, emailJaCadastrado };
  global.CadastroRegras = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
