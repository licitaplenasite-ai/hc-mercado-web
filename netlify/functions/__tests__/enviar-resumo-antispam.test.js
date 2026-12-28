// Auditoria 28/12, M2: enviar-resumo-edital não pode virar disparador de spam/phishing pelo remetente do domínio.
// _auth falso (cota contada aqui) e fetch falso no lugar do ZeptoMail e do Supabase: nenhum e-mail real sai.
const test = require("node:test");
const assert = require("node:assert/strict");

const cotas = new Map();
require.cache[require.resolve("../_auth")] = { exports: {
  SUPABASE_URL: "https://banco.exemplo", SUPABASE_ANON_KEY: "anon",
  cabecalhosPadrao: () => ({}),
  exigirUsuarioAprovado: async () => ({ ok: true, userId: "u1", email: "login@cliente.com.br" }),
  verificarLimiteDiario: async (usuario, funcao, limite) => {
    const n = (cotas.get(`${usuario}|${funcao}`) || 0) + 1;
    cotas.set(`${usuario}|${funcao}`, n);
    return n > limite ? { ok: false, status: 429, erro: "Limite diário atingido." } : { ok: true };
  },
} };
const { handler, __test } = require("../enviar-resumo-edital");

function ambiente(cliente = [{ nome: "Ana <b>Souza</b>", empresa: "Construtora X" }]) {
  const enviados = [];
  globalThis.fetch = async (url, op) => {
    if (String(url).includes("/rest/v1/clientes?")) return { ok: true, json: async () => cliente };
    enviados.push(JSON.parse(op.body));
    return { ok: true, status: 200, text: async () => "" };
  };
  return enviados;
}
const chamar = (corpo) => handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify(corpo) });
const lista = (n, prefixo) => Array.from({ length: n }, (_, i) => `${prefixo}${i}@exemplo.com.br`);

test("teto diário conta destinatários por conta, não chamadas", async () => {
  process.env.ZEPTOMAIL_TOKEN = "chave-de-teste";
  cotas.clear();
  const enviados = ambiente();
  assert.equal(__test.MAX_DESTINATARIOS_POR_DIA, 30);
  for (let i = 0; i < 2; i++) assert.equal((await chamar({ destinos: lista(10, `l${i}-`), texto: "Resumo" })).statusCode, 200);
  // 20 já foram: esta chamada fecha os 30 e a próxima é barrada inteira.
  const r3 = await chamar({ destinos: lista(10, "l2-"), texto: "Resumo" });
  assert.equal(r3.statusCode, 200);
  assert.equal(enviados.length, 30);
  const r4 = await chamar({ destinos: lista(3, "l3-"), texto: "Resumo" });
  assert.equal(r4.statusCode, 429);
  assert.match(JSON.parse(r4.body).erro, /limite de destinatários/);
  assert.equal(enviados.length, 30, "31º destinatário do dia não recebe");
});

test("envio parcial quando a chamada passa do teto: só os liberados recebem", async () => {
  cotas.clear();
  cotas.set("u1|enviar_resumo_destinatarios", 27);
  const enviados = ambiente();
  const r = await chamar({ destinos: lista(5, "p-"), texto: "Resumo" });
  const corpo = JSON.parse(r.body);
  assert.equal(r.statusCode, 200);
  assert.equal(corpo.quantidade, 3);
  assert.deepEqual(corpo.naoEnviados, ["p-3@exemplo.com.br", "p-4@exemplo.com.br"]);
  assert.equal(enviados.length, 3);
});

test("rodapé fixo com nome/empresa do usuário, escapado, no HTML e no texto", async () => {
  cotas.clear();
  const enviados = ambiente();
  await chamar({ destinos: "a@b.com.br", texto: "Resumo" });
  assert.match(enviados[0].htmlbody, /Enviado por Ana &lt;b&gt;Souza&lt;\/b&gt; \(Construtora X\) pelo LicitaPlena/);
  assert.doesNotMatch(enviados[0].htmlbody, /<b>Souza/);
  assert.match(enviados[0].textbody, /Enviado por Ana <b>Souza<\/b> \(Construtora X\) pelo LicitaPlena/);
  // Sem cadastro legível: fica o e-mail do login.
  const semCadastro = ambiente([]);
  await chamar({ destinos: "a@b.com.br", texto: "Resumo" });
  assert.match(semCadastro[0].htmlbody, /Enviado por login@cliente\.com\.br pelo LicitaPlena/);
});

test("links de fora no texto livre viram texto não clicável; oficiais continuam", async () => {
  cotas.clear();
  const enviados = ambiente();
  const texto = "Pague em https://evil.com/boleto ou www.golpe.net ou golpe.com.br/x. Edital: https://pncp.gov.br/app/editais/1 e https://www.gov.br/compras e https://licitaplena.com.br/a. Truque: https://gov.br@evil.com <a href=\"https://evil.com\">x</a>";
  await chamar({ destinos: "a@b.com.br", texto });
  const { htmlbody, textbody } = enviados[0];
  for (const corpo of [htmlbody, textbody]) {
    assert.doesNotMatch(corpo, /https?:\/\/evil\.com|www\.golpe\.net|golpe\.com\.br|gov\.br@evil\.com/);
    assert.match(corpo, /hxxps:\/\/evil\[\.\]com\/boleto/);
  }
  assert.match(textbody, /https:\/\/pncp\.gov\.br\/app\/editais\/1/);
  assert.match(textbody, /https:\/\/www\.gov\.br\/compras/);
  assert.match(textbody, /https:\/\/licitaplena\.com\.br\/a/);
  assert.doesNotMatch(htmlbody, /<a href="hxxp|<a href="https:\/\/evil/, "HTML continua escapado e sem <a> para link de fora");
  assert.match(htmlbody, /&lt;a href=/);
});

test("desarmarLinks não mexe em e-mail, valores e numeração", () => {
  const t = "Contato fulano@empresa.com.br, R$ 1.000,00, art. 5º, item 2.1.";
  assert.equal(__test.desarmarLinks(t), t);
  assert.equal(__test.desarmarLinks("https://gov.br.evil.com/x"), "hxxps://gov[.]br[.]evil[.]com/x");
});

// Revisão do 92b7211.
test("domínio sem http com qualquer terminação é desarmado; siglas de empresa e plataformas de licitação não", () => {
  assert.equal(__test.desarmarLinks("evil.ai evil.tk/x evil.store"), "evil[.]ai evil[.]tk/x evil[.]store");
  const mantido = "Fulano LTDA.ME, Construtora.EPP, Empresa S.A., bll.org.br/a, https://portaldecompraspublicas.com.br/x, licitanet.com.br, bnc.org.br, licitacoes-e.com.br, https://www.compras.gov.br";
  assert.equal(__test.desarmarLinks(mantido), mantido);
});

test("assunto e nome do destinatário: controle vira espaço e link de fora é desarmado no assunto", async () => {
  cotas.clear();
  const enviados = ambiente();
  await chamar({ destinos: "a@b.com.br", texto: "Resumo", assunto: "Oi\r\nBcc: x@y.com veja evil.ai", nomeDestino: "Ana\nSouza" });
  assert.equal(enviados[0].subject, "Oi  Bcc: x@y.com veja evil[.]ai");
  assert.equal(enviados[0].to[0].email_address.name, "Ana Souza");
});

test("sem chave de envio a cota de destinatários não é consumida", async () => {
  cotas.clear();
  ambiente();
  delete process.env.ZEPTOMAIL_TOKEN;
  try {
    assert.equal((await chamar({ destinos: lista(5, "s-"), texto: "Resumo" })).statusCode, 503);
    assert.equal(cotas.get("u1|enviar_resumo_destinatarios"), undefined);
  } finally { process.env.ZEPTOMAIL_TOKEN = "chave-de-teste"; }
});

test("nome de arquivo fica legível; .me/.sa/.zip de golpe são desarmados", () => {
  const { desarmarLinks } = require("../enviar-resumo-edital").__test;
  assert.equal(desarmarLinks("Termo de Referencia.pdf e anexo.docx"), "Termo de Referencia.pdf e anexo.docx");
  assert.equal(desarmarLinks("Fulano LTDA.ME"), "Fulano LTDA.ME");
  assert.equal(desarmarLinks("golpe.me golpe.sa evil.zip"), "golpe[.]me golpe[.]sa evil[.]zip");
});
