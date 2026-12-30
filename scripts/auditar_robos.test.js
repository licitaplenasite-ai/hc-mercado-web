// Testes do auditor dos robôs (scripts/auditar_robos.js). Sem rede: GitHub, banco e e-mail falsos.
const test = require("node:test");
const assert = require("node:assert/strict");
const { ultimosHorarios, lerWorkflows, classificarWorkflow, decidirRedisparo, vermelhosCriticos, decidirAlerta, rodar } = require("./auditar_robos");

const AGORA = Date.parse("2026-12-22T15:00:00Z"); // terça-feira
const ha = (h) => new Date(AGORA - h * 3600000).toISOString();
const run = (h, conclusion = "success", status = "completed") => ({ created_at: ha(h), status, conclusion });

test("cron: horários mais recentes, com dia útil, semanal, lista de dias do mês e domingo como 7", () => {
  assert.deepEqual(ultimosHorarios(["0 9 * * *"], AGORA).map((t) => new Date(t).toISOString()), ["2026-12-22T09:00:00.000Z", "2026-12-21T09:00:00.000Z"]);
  // Seg-sex às 10:07: na segunda de manhã, o penúltimo é a sexta (fim de semana não conta).
  const seg = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(new Date(ultimosHorarios(["7 10 * * 1-5"], seg)[1]).toISOString(), "2026-12-18T10:07:00.000Z");
  assert.equal(new Date(ultimosHorarios(["0 13 * * 1"], AGORA)[1]).toISOString(), "2026-12-14T13:00:00.000Z");
  assert.equal(new Date(ultimosHorarios(["0 12 16,25 * *"], AGORA)[0]).toISOString(), "2026-12-16T12:00:00.000Z");
  assert.equal(new Date(ultimosHorarios(["0 1 * * 7"], AGORA)[0]).toISOString(), "2026-12-20T01:00:00.000Z");
  assert.equal(new Date(ultimosHorarios(["17 2-23/3 * * *"], AGORA)[0]).toISOString(), "2026-12-22T14:17:00.000Z");
  // Vários crons no mesmo workflow: une os horários.
  assert.equal(ultimosHorarios(["0 10 * * *", "0 15 * * *"], AGORA)[1], Date.parse("2026-12-22T10:00:00Z"));
});

test("lerWorkflows: só os agendados, sem o próprio auditor, e sabe se aceita workflow_dispatch", () => {
  const ws = lerWorkflows();
  const boletim = ws.find((w) => w.arquivo === "boletim-editais.yml");
  assert.ok(boletim.crons.length >= 4 && boletim.aceitaDispatch);
  assert.equal(ws.find((w) => w.arquivo === "atualizar-dados.yml").nome, "Atualizar dados do PNCP");
  assert.ok(!ws.some((w) => w.arquivo === "auditoria-robos.yml" || w.arquivo === "publicar-cloudflare.yml"));
});

test("classificar: ok, falhando, atrasado, nunca rodou, em andamento, cancelada não conta, desativado", () => {
  const diario = { crons: ["0 9 * * *"], agora: AGORA };
  assert.equal(classificarWorkflow({ ...diario, runs: [run(6)] }).estado, "ok");
  assert.equal(classificarWorkflow({ ...diario, runs: [run(6, "failure"), run(30)] }).estado, "falhando");
  assert.equal(classificarWorkflow({ ...diario, runs: [run(6, "timed_out")] }).estado, "falhando");
  // Perdeu só o último horário (hoje 09:00) e já passaram 6 h: atrasado desde 29/12 (antes ficava ok até o dia seguinte).
  assert.deepEqual([classificarWorkflow({ ...diario, runs: [run(29.8)] }).estado, classificarWorkflow({ ...diario, runs: [run(29.8)] }).motivo],
    ["atrasado", "sem rodada desde o horário de 09:00 UTC"]);
  // pg_cron sai alguns minutos antes do cron do GitHub (boletim :00 x :07): rodada até 30 min antes cobre o horário.
  assert.equal(classificarWorkflow({ crons: ["7 9 * * *"], agora: AGORA, runs: [run(6)] }).estado, "ok");
  assert.deepEqual(classificarWorkflow({ ...diario, runs: [run(50)] }).estado, "atrasado");
  assert.equal(classificarWorkflow({ ...diario, runs: [] }).motivo, "nunca rodou");
  // Rodada em andamento conta como atividade e sinaliza para não redisparar.
  const andando = classificarWorkflow({ ...diario, runs: [run(0.5, null, "in_progress"), run(50)] });
  assert.deepEqual([andando.estado, andando.emAndamento], ["ok", true]);
  // Vigia longo: rodada começou há 5 h e segue; cron de 20 min não marca atraso.
  assert.equal(classificarWorkflow({ crons: ["*/20 * * * *"], agora: AGORA, runs: [run(5, null, "in_progress"), run(9)] }).estado, "ok");
  // Cancelada (concorrência) não vale como sucesso nem como falha.
  assert.equal(classificarWorkflow({ ...diario, runs: [run(1, "cancelled"), run(50)] }).estado, "atrasado");
  assert.equal(classificarWorkflow({ ...diario, runs: [run(1, "cancelled"), run(6, "failure")] }).estado, "falhando");
  assert.equal(classificarWorkflow({ ...diario, runs: [run(6)], ativo: false }).estado, "desativado");
  // Cron de 20 min: 2 horários perdidos, mas a folga mínima de 2 h segura a fila do GitHub.
  assert.equal(classificarWorkflow({ crons: ["*/20 * * * *"], agora: AGORA, runs: [run(1.5)] }).estado, "ok");
  assert.equal(classificarWorkflow({ crons: ["*/20 * * * *"], agora: AGORA, runs: [run(2.5)] }).estado, "atrasado");
  // Semanal: rodou há 6 dias, ok; há 15 dias, atrasado.
  assert.equal(classificarWorkflow({ crons: ["0 13 * * 1"], agora: AGORA, runs: [run(26)] }).estado, "ok");
  assert.equal(classificarWorkflow({ crons: ["0 13 * * 1"], agora: AGORA, runs: [run(15 * 24)] }).estado, "atrasado");
});

test("classificar: diário atrasado no último horário só depois da folga de 3 h; frequente usa 2× o intervalo (mín. 2 h)", () => {
  const diario = { crons: ["0 9 * * *"], runs: [{ created_at: "2026-12-21T09:05:00Z", status: "completed", conclusion: "success" }] };
  assert.equal(classificarWorkflow({ ...diario, agora: Date.parse("2026-12-22T11:30:00Z") }).estado, "ok");
  assert.equal(classificarWorkflow({ ...diario, agora: Date.parse("2026-12-22T12:30:00Z") }).estado, "atrasado");
  // Rodada de hoje (pelo pg_cron ou pelo GitHub atrasado) zera o atraso.
  assert.equal(classificarWorkflow({ ...diario, agora: Date.parse("2026-12-22T17:00:00Z"), runs: [{ created_at: "2026-12-22T16:40:00Z", status: "completed", conclusion: "success" }] }).estado, "ok");
  // De hora em hora: último horário 14:00 sem rodada; às 15:30 ainda dentro dos 2 h, às 16:05 o das 15:00 também passou.
  const horario = { crons: ["0 * * * *"], runs: [{ created_at: "2026-12-22T13:02:00Z", status: "completed", conclusion: "success" }] };
  assert.equal(classificarWorkflow({ ...horario, agora: Date.parse("2026-12-22T14:30:00Z") }).estado, "ok");
  assert.equal(classificarWorkflow({ ...horario, agora: Date.parse("2026-12-22T16:05:00Z") }).estado, "atrasado");
});

test("classificar: guarda a conclusão e o link da última rodada concluída (o admin mostra)", () => {
  const ok = { ...run(6), html_url: "https://github.com/o/r/actions/runs/1" };
  const r = classificarWorkflow({ crons: ["0 9 * * *"], agora: AGORA, runs: [{ ...run(1, "cancelled"), html_url: "https://github.com/o/r/actions/runs/2" }, ok] });
  assert.deepEqual([r.conclusao, r.link], ["success", "https://github.com/o/r/actions/runs/1"]);
  assert.equal(classificarWorkflow({ crons: ["0 9 * * *"], agora: AGORA, runs: [run(6, "failure")] }).conclusao, "failure");
  assert.deepEqual([classificarWorkflow({ crons: ["0 9 * * *"], agora: AGORA, runs: [] }).conclusao, classificarWorkflow({ crons: ["0 9 * * *"], agora: AGORA, runs: [] }).link], [null, null]);
});

test("redisparo: só falhando/atrasado, com dispatch, sem rodada em andamento e no máximo 1 a cada 6 h", () => {
  const base = { estado: "falhando", aceitaDispatch: true, emAndamento: false, anterior: null, agora: AGORA };
  assert.equal(decidirRedisparo(base).dispara, true);
  assert.equal(decidirRedisparo({ ...base, estado: "atrasado" }).dispara, true);
  assert.equal(decidirRedisparo({ ...base, estado: "ok" }).dispara, false);
  assert.equal(decidirRedisparo({ ...base, estado: "desativado" }).dispara, false);
  assert.equal(decidirRedisparo({ ...base, aceitaDispatch: false }).motivo, "não aceita workflow_dispatch");
  assert.equal(decidirRedisparo({ ...base, emAndamento: true }).motivo, "já tem rodada em andamento");
  // Boletim/lembretes/cobrança: redisparar duplicaria e-mail a cliente.
  assert.equal(decidirRedisparo({ ...base, enviaMensagem: true }).dispara, false);
  assert.equal(decidirRedisparo({ ...base, anterior: { redisparado_em: ha(1) } }).dispara, false);
  assert.equal(decidirRedisparo({ ...base, anterior: { redisparado_em: ha(7) } }).dispara, true);
  // Robô de hora em hora: redisparado antes do penúltimo horário do cron e ainda atrasado, tenta de novo.
  assert.equal(decidirRedisparo({ ...base, anterior: { redisparado_em: ha(3) }, penultimo: AGORA - 2 * 3600000 }).dispara, true);
  assert.equal(decidirRedisparo({ ...base, anterior: { redisparado_em: ha(1) }, penultimo: AGORA - 2 * 3600000 }).dispara, false);
});

test("críticos vermelhos e alerta só na 2ª auditoria seguida, no máximo 1 a cada 6 h", () => {
  const ws = [{ arquivo: "atualizar-dados.yml", estado: "falhando" }, { arquivo: "boletim-editais.yml", estado: "ok" }, { arquivo: "sinapi.yml", estado: "atrasado" }];
  const v = vermelhosCriticos(ws, { batimento: { boletim: { nivel: "parado" } }, oportunidades: { nivel: "ok" } });
  assert.deepEqual(Object.keys(v), ["editais", "boletim"]);
  assert.deepEqual(vermelhosCriticos([], { oportunidades: { nivel: "parado" } }), { editais: ["oportunidades_abertas sem gravação nova"] });
  assert.equal(decidirAlerta({ vermelhos: v, anterior: {}, agora: AGORA }).manda, false);
  assert.deepEqual(decidirAlerta({ vermelhos: v, anterior: { vermelhos: { boletim: ["x"] } }, agora: AGORA }), { manda: true, repetidos: ["boletim"] });
  assert.equal(decidirAlerta({ vermelhos: v, anterior: { vermelhos: { boletim: ["x"] }, alertado_em: ha(1) }, agora: AGORA }).manda, false);
  assert.equal(decidirAlerta({ vermelhos: {}, anterior: { vermelhos: { boletim: ["x"] } }, agora: AGORA }).manda, false);
});

test("lembretes atrasado em 2 auditorias seguidas alerta o dono", () => {
  const v = vermelhosCriticos([{ arquivo: "lembretes-licitacoes.yml", estado: "atrasado" }], {});
  assert.deepEqual(v, { lembretes: ["lembretes-licitacoes.yml atrasado"] });
  assert.deepEqual(decidirAlerta({ vermelhos: v, anterior: { vermelhos: v }, agora: AGORA }), { manda: true, repetidos: ["lembretes"] });
});

test("rodar: redispara o que falhou, grava o estado e alerta o dono na 2ª auditoria vermelha", async () => {
  const posts = [], alertas = [];
  let salvo = null;
  const runs = { "atualizar-dados.yml": [run(6, "failure")], "boletim-editais.yml": [run(1)], "sinapi.yml": [run(0.2, null, "queued"), run(40 * 24)] };
  const buscar = async (url, op = {}) => {
    if (op.method === "POST") { posts.push(url); return { ok: true, status: 204 }; }
    if (url.endsWith("workflows?per_page=100")) return { ok: true, json: async () => ({ workflows: [{ path: ".github/workflows/atualizar-dados.yml", state: "active" }] }) };
    const arquivo = url.match(/workflows\/([^/]+)\/runs/)[1];
    return { ok: true, json: async () => ({ workflow_runs: runs[arquivo] || [] }) };
  };
  const rest = async (caminho) => ({ json: async () => (caminho.startsWith("robos_batimento") ? [{ robo: "boletim", ultimo_sucesso: ha(2) }] : [{ atualizado_em: ha(3) }]) });
  const estado = await rodar({ env: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, agora: AGORA, buscar, rest,
    lerEstado: async () => ({ vermelhos: { editais: ["antes"] } }), salvarEstado: async (e) => { salvo = e; },
    alertar: (texto) => alertas.push(texto),
    workflowsLocais: [{ arquivo: "atualizar-dados.yml", nome: "Atualizar dados do PNCP", crons: ["0 9 * * *"], aceitaDispatch: true },
      { arquivo: "boletim-editais.yml", crons: ["7 10 * * 1-5"], aceitaDispatch: true },
      { arquivo: "sinapi.yml", crons: ["0 12 16,25 * *"], aceitaDispatch: true }] });
  assert.deepEqual(posts, ["https://api.github.com/repos/o/r/actions/workflows/atualizar-dados.yml/dispatches"]);
  const atual = estado.workflows.find((w) => w.arquivo === "atualizar-dados.yml");
  assert.deepEqual([atual.nome, atual.conclusao], ["Atualizar dados do PNCP", "failure"]);
  assert.equal(estado.workflows.find((w) => w.arquivo === "sinapi.yml").nome, "sinapi.yml"); // sem nome: cai no arquivo
  assert.deepEqual([atual.redisparo, atual.redisparado_em], ["disparado", new Date(AGORA).toISOString()]);
  assert.equal(estado.workflows.find((w) => w.arquivo === "sinapi.yml").redisparo, undefined); // na fila: ok, sem redisparo
  assert.deepEqual(Object.keys(estado.vermelhos), ["editais"]);
  assert.equal(alertas.length, 1);
  assert.match(alertas[0], /Busca de editais/);
  assert.equal(salvo, estado);
  assert.equal(estado.dados.batimento.boletim.nivel, "ok");
  assert.equal(estado.alertado_em, estado.em);
});

test("rodar: sem GITHUB_TOKEN para com erro claro", async () => {
  await assert.rejects(rodar({ env: {}, workflowsLocais: [] }), /GITHUB_TOKEN/);
});

test("workflows que mandam e-mail a cliente são marcados para nunca redisparar", () => {
  const ws = lerWorkflows();
  const por = (a) => ws.find((w) => w.arquivo === a);
  assert.equal(por("boletim-editais.yml").enviaMensagem, true);
  // Lembretes e alarme do vigia reservam cada envio no banco: redisparar não repete (o GitHub atrasava 4-7 h).
  assert.equal(por("lembretes-licitacoes.yml").enviaMensagem, false);
  assert.equal(por("vigia-chat-alarme.yml").enviaMensagem, false);
  assert.equal(por("coletar-fontes-extras.yml").enviaMensagem, false);
  assert.equal(por("monitor-processos.yml").enviaMensagem, false); // push/WhatsApp não repetem: pode redisparar
});
