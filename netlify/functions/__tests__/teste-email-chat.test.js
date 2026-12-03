// "Enviar e-mail de teste" do vigia do chat (vigiar-chat-ui.js -> /api/enviar-resumo-edital, tipo "teste_chat").
// _auth falso: usuário aprovado e cota por usuário contada aqui; fetch falso no lugar do ZeptoMail.
const test = require("node:test");
const assert = require("node:assert/strict");

const cotas = new Map();
require.cache[require.resolve("../_auth")] = { exports: {
  cabecalhosPadrao: () => ({}),
  exigirUsuarioAprovado: async () => ({ ok: true, userId: "u1" }),
  verificarLimiteDiario: async (usuario, funcao, limite) => {
    const n = (cotas.get(`${usuario}|${funcao}`) || 0) + 1;
    cotas.set(`${usuario}|${funcao}`, n);
    return n > limite ? { ok: false, status: 429, erro: "Limite diário atingido." } : { ok: true };
  },
} };
const { handler } = require("../enviar-resumo-edital");

test("teste do chat: 1 destinatário, texto fixo, cota de 3 por dia por usuário", async () => {
  process.env.ZEPTOMAIL_TOKEN = "chave-de-teste";
  const enviados = [];
  globalThis.fetch = async (url, op) => { enviados.push(JSON.parse(op.body)); return { ok: true, status: 200, text: async () => "" }; };
  const chamar = (corpo) => handler({ httpMethod: "POST", headers: {}, body: JSON.stringify(corpo) });

  const r = await chamar({ tipo: "teste_chat", destino: "Alertas@Empresa.com.br", texto: "conteúdo do cliente ignorado" });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(enviados[0].to, [{ email_address: { address: "alertas@empresa.com.br" } }]);
  assert.match(enviados[0].subject, /Teste: aviso do chat do pregoeiro/);
  assert.doesNotMatch(enviados[0].textbody, /conteúdo do cliente/, "texto fixo: a rota não vira disparador de texto livre");

  assert.equal((await chamar({ tipo: "teste_chat", destino: "a@b.com, c@d.com" })).statusCode, 400, "um destinatário só");
  assert.equal((await chamar({ tipo: "teste_chat", destino: "sem-arroba" })).statusCode, 400);
  assert.equal((await chamar({ tipo: "teste_chat", destino: "a@b.com" })).statusCode, 200);
  assert.equal((await chamar({ tipo: "teste_chat", destino: "a@b.com" })).statusCode, 200);
  assert.equal((await chamar({ tipo: "teste_chat", destino: "a@b.com" })).statusCode, 429, "4º teste no dia é barrado");
  assert.equal(enviados.length, 3);
});
