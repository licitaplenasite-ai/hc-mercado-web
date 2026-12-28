const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ler = (arq) => fs.readFileSync(path.join(__dirname, arq), "utf8");

// 28/12: a aprovação é automática (decisão do dono). O e-mail de confirmação dizia "a nossa equipe libera a conta" e o
// cliente ficava esperando um aviso que nunca chega.
test("e-mail de confirmação: não promete liberação manual e manda entrar com e-mail e senha", () => {
  const t = ler("supabase/templates/confirmar-cadastro.html");
  assert.match(t, /\{\{ \.ConfirmationURL \}\}/);
  assert.doesNotMatch(t, /equipe libera|aguard\w+ (a )?aprova|recebe o aviso/i);
  assert.match(t, /entrar com o seu e-mail e senha/);
  assert.match(t, /14 dias/);
});

test("cadastro: link de confirmação volta para login.html do próprio site", () => {
  const c = ler("cadastro.html");
  assert.match(c, /emailRedirectTo:\s*window\.location\.origin \+ "\/login\.html"/);
});

test("admin: lista de clientes abre em Todos e não usa o rótulo Grátis (não existe plano grátis)", () => {
  const a = ler("admin.html");
  assert.match(a, /let filtroAtual = "todos";/);
  assert.match(a, /data-filtro="todos" class="ativo"/);
  assert.doesNotMatch(a, />Grátis</);
  assert.doesNotMatch(a, /gratis: "Grátis"/);
});
