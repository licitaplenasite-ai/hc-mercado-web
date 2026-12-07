const test = require("node:test");
const assert = require("node:assert/strict");
const { avisarNaHora, montarEmail, dadosDoPush } = require("../_aviso_chat");

const ENV = { VAPID_CHAVE_PUBLICA: "pub", VAPID_CHAVE_PRIVADA: "priv", ZEPTOMAIL_TOKEN: "token-de-teste" };
const PROC = { id: "p1", objeto: "Aquisição de café", orgao: "Prefeitura X", numero: "90008/2025", criado_por: "u1", organizacao_id: "o1", empresa_id: "e1" };
const mud = (id, extra = {}) => ({ id, processo_id: "p1", alerta: true, resumo: `Pregoeiro no chat: "Envie a proposta ${id}"`, detalhe: { link: "https://portal.test/sala" }, ...extra });

// Banco de mentira: responde por tabela e guarda as chamadas para o teste conferir reservas e devoluções.
function banco(mudar = {}) {
  const chamadas = [];
  const base = {
    operacao_processos: () => [PROC],
    operacao_membros: () => [{ organizacao_id: "o1", usuario_id: "u1", empresa_id: null }],
    avisos_celular_inscricoes: () => [{ id: "a1", usuario_id: "u1", endpoint: "https://push.test/1", p256dh: "k", auth: "a" }],
    avisos_celular_preferencias: (c) => (c.includes("email_aviso_chat") ? [{ usuario_id: "u1", email_aviso_chat: "" }] : []),
    avisos_celular_enviados: (c, o) => (o?.method === "POST" ? JSON.parse(o.body) : null),
    operacao_monitor_mudancas: (c, o) => (c.includes("avisado_em=is.null") ? [...c.matchAll(/m\d+/g)].map((x) => ({ id: x[0] })) : null),
    clientes: () => [{ id: "u1", nome: "Fulano", empresa: "Empresa Teste", email: "cliente@exemplo.test" }],
    ...mudar,
  };
  const rest = async (caminho, opcoes) => { chamadas.push({ caminho, opcoes }); return base[caminho.split("?")[0]](caminho, opcoes); };
  return { rest, chamadas };
}
const rodar = async (mudancas, { mudar, env = ENV, statusPush = 201, emailOk = true, contar = async () => 1 } = {}) => {
  const b = banco(mudar);
  const pushes = [], emails = [];
  const saida = await avisarNaHora(mudancas, { rest: b.rest, env, contar,
    push: async (ap, dados, vapid, opcoes) => { pushes.push({ ap, dados, opcoes }); return statusPush; },
    fetchFn: async (url, o) => { emails.push({ url, corpo: JSON.parse(o.body) }); return { ok: emailOk, status: emailOk ? 200 : 500 }; } });
  return { saida, pushes, emails, chamadas: b.chamadas };
};

test("avisarNaHora: 1 push urgente e 1 e-mail para quem cadastrou o processo, com as reservas dos robôs", async () => {
  const { saida, pushes, emails, chamadas } = await rodar([mud("m1")]);
  assert.deepEqual(saida, { push: 1, email: 1 });
  assert.equal(pushes[0].opcoes.urgencia, "high");
  assert.match(pushes[0].dados.titulo, /Mensagem do pregoeiro — Prefeitura X · nº 90008\/2025/);
  assert.match(pushes[0].dados.url, /processos\.html\?processo=p1&aba=chat$/);
  assert.equal(emails[0].corpo.to[0].email_address.address, "cliente@exemplo.test");
  assert.match(emails[0].corpo.subject, /Pregoeiro escreveu no chat — Prefeitura X/);
  assert.deepEqual(JSON.parse(chamadas.find((c) => c.caminho.startsWith("avisos_celular_enviados")).opcoes.body), [{ usuario_id: "u1", chave: "mud:m1" }]);
  assert.ok(chamadas.some((c) => c.caminho.includes("avisado_em=is.null") && c.opcoes.method === "PATCH"));
});

test("avisarNaHora: robô já reservou (push e e-mail) = nada sai de novo", async () => {
  const { saida, pushes, emails } = await rodar([mud("m1")], { mudar: {
    avisos_celular_enviados: () => [], operacao_monitor_mudancas: () => [] } });
  assert.deepEqual(saida, { push: 0, email: 0 });
  assert.equal(pushes.length + emails.length, 0);
});

test("avisarNaHora: quem perdeu o acesso à empresa não recebe; sem alerta não avisa", async () => {
  const semAcesso = await rodar([mud("m1")], { mudar: { operacao_membros: () => [{ organizacao_id: "o1", usuario_id: "u1", empresa_id: "outra" }] } });
  assert.deepEqual(semAcesso.saida, { push: 0, email: 0 });
  assert.equal(semAcesso.pushes.length + semAcesso.emails.length, 0);
  assert.deepEqual((await rodar([mud("m1", { alerta: false })])).saida, { push: 0, email: 0 });
});

test("avisarNaHora: tipo 'pregoeiro' desligado corta o push mas não o e-mail; e-mail do 'Vigiar chat' tem preferência", async () => {
  const { saida, pushes, emails } = await rodar([mud("m1")], { mudar: {
    avisos_celular_preferencias: (c) => (c.includes("email_aviso_chat") ? [{ usuario_id: "u1", email_aviso_chat: "aviso@exemplo.test" }] : [{ usuario_id: "u1", pregoeiro: false }]) } });
  assert.deepEqual(saida, { push: 0, email: 1 });
  assert.equal(pushes.length, 0);
  assert.equal(emails[0].corpo.to[0].email_address.address, "aviso@exemplo.test");
});

test("avisarNaHora: sem chave no ambiente o canal fica com o robô (não reserva nada)", async () => {
  const { saida, chamadas } = await rodar([mud("m1")], { env: {} });
  assert.deepEqual(saida, { push: 0, email: 0 });
  assert.ok(!chamadas.some((c) => /avisos_celular_enviados|avisado_em/.test(c.caminho)));
});

test("avisarNaHora: envio falhou = devolve a reserva para o robô tentar", async () => {
  const { saida, chamadas } = await rodar([mud("m1")], { statusPush: 410, emailOk: false });
  assert.deepEqual(saida, { push: 0, email: 0 });
  assert.ok(chamadas.some((c) => c.caminho.startsWith("avisos_celular_enviados") && c.opcoes?.method === "DELETE" && c.caminho.includes("mud%3Am1")));
  assert.ok(chamadas.some((c) => c.opcoes?.method === "PATCH" && JSON.parse(c.opcoes.body).avisado_em === null));
});

test("avisarNaHora: no máximo 3 mensagens por chamada (limite do Cloudflare); várias do mesmo processo = 1 e-mail", async () => {
  const { saida, pushes, emails } = await rodar(["m1", "m2", "m3", "m4"].map((id) => mud(id)));
  assert.equal(pushes.length, 3);
  assert.equal(emails.length, 1);
  assert.deepEqual(saida, { push: 3, email: 1 });
  assert.ok(!emails[0].corpo.textbody.includes("m4"));
});

test("montarEmail e dadosDoPush: texto do pregoeiro escapado no HTML e link do portal só https", () => {
  const e = montarEmail("A&B", PROC, [mud("m1", { resumo: 'Pregoeiro no chat: "<b>oi</b>"', detalhe: { link: "javascript:alert(1)" } })], "https://licitaplena.com.br");
  assert.ok(e.htmlbody.includes("&lt;b&gt;oi&lt;/b&gt;") && !e.htmlbody.includes("<b>oi"));
  assert.ok(!e.htmlbody.includes("javascript:") && !e.textbody.includes("portal:"));
  assert.match(e.textbody, /sistema\?empresa=e1&processo=p1/);
  assert.equal(dadosDoPush(mud("m1"), PROC, "https://s.test").tag, "proc:p1");
});

test("avisarEmail: teto diário por destinatário — acima dele não reserva nem envia (fica com o robô); contador fora do ar libera", async () => {
  const chaves = [];
  const cheio = await rodar([mud("m1")], { contar: async (quem, funcao) => { chaves.push([quem, funcao]); return 61; } });
  assert.deepEqual(cheio.saida, { push: 1, email: 0 });
  assert.equal(cheio.emails.length, 0);
  assert.ok(!cheio.chamadas.some((c) => c.caminho.includes("avisado_em")), "não reserva o que não vai enviar");
  assert.deepEqual(chaves, [["email-chat:u1", "aviso-chat-email"]]);
  assert.equal((await rodar([mud("m1")], { contar: async () => 60 })).saida.email, 1);
  assert.equal((await rodar([mud("m1")], { contar: async () => null })).saida.email, 1);
});

test("avisarEmail: falha devolve só as linhas que esta chamada reservou, não as que o robô já avisou", async () => {
  const { chamadas } = await rodar([mud("m1"), mud("m2")], { emailOk: false, mudar: {
    operacao_monitor_mudancas: (c) => (c.includes("avisado_em=is.null") ? [{ id: "m2" }] : null) } });
  const devolucao = chamadas.find((c) => c.opcoes?.method === "PATCH" && JSON.parse(c.opcoes.body).avisado_em === null);
  assert.match(devolucao.caminho, /id=in\.\(m2\)$/);
});

test("subrequisições: no máximo 3 aparelhos por pessoa e 1 leitura de clientes/preferência por chamada, não por processo", async () => {
  const procs = ["p1", "p2", "p3"].map((id) => ({ ...PROC, id }));
  const { pushes, emails, chamadas } = await rodar(procs.map((p, i) => mud(`m${i + 1}`, { processo_id: p.id })), { mudar: {
    operacao_processos: () => procs,
    avisos_celular_inscricoes: () => [1, 2, 3, 4, 5].map((n) => ({ id: `a${n}`, usuario_id: "u1", endpoint: `https://push.test/${n}`, p256dh: "k", auth: "a" })) } });
  assert.equal(pushes.length, 9);
  assert.equal(emails.length, 3);
  assert.equal(chamadas.filter((c) => c.caminho.startsWith("clientes")).length, 1);
  assert.equal(chamadas.filter((c) => c.caminho.includes("email_aviso_chat")).length, 1);
  assert.ok(chamadas.length + pushes.length + emails.length + 3 <= 35, "cabe na conta do pior caso (cabeçalho de _aviso_chat.js)");
});

test("push que falha registra só o nome do erro (nada do aparelho nem do texto)", async () => {
  const b = banco();
  const erros = []; const original = console.error; console.error = (...a) => erros.push(a.join(" "));
  try {
    const saida = await avisarNaHora([mud("m1")], { rest: b.rest, env: { VAPID_CHAVE_PUBLICA: "p", VAPID_CHAVE_PRIVADA: "k" }, contar: async () => 1,
      push: async () => { throw new TypeError("https://push.test/1 segredo"); } });
    assert.equal(saida.push, 0);
  } finally { console.error = original; }
  assert.deepEqual(erros, ["aviso-chat: push falhou: TypeError"]);
});
