const test = require("node:test");
const assert = require("node:assert/strict");
const { janelaEmAberto, garantirBoletim } = require("./boletim_pontual");

const br = (s) => Date.parse(`${s}:00-03:00`);

test("17 e 18/12: rodada pulada de madrugada não conta e a das 6h20 é cobrada", () => {
  const noite = br("2026-12-16T22:37"); // última rodada gravada antes do buraco da manhã de 17/12
  assert.equal(janelaEmAberto(br("2026-12-17T06:19"), noite), null);
  assert.equal(janelaEmAberto(br("2026-12-17T06:21"), noite), br("2026-12-17T06:20"));
  assert.equal(janelaEmAberto(br("2026-12-17T11:00"), noite), br("2026-12-17T06:20"));
});

test("rodada em dia, adiantada ou a menos de 2h30 não dispara de novo", () => {
  assert.equal(janelaEmAberto(br("2026-12-17T07:00"), br("2026-12-17T06:22")), null);
  assert.equal(janelaEmAberto(br("2026-12-17T11:00"), br("2026-12-17T06:00")), null);
  assert.equal(janelaEmAberto(br("2026-12-17T12:30"), br("2026-12-17T10:30")), null);
  assert.equal(janelaEmAberto(br("2026-12-17T13:01"), br("2026-12-17T10:30")), br("2026-12-17T12:20"));
});

test("fim de semana e conta nova (sem rodada gravada)", () => {
  assert.equal(janelaEmAberto(br("2026-12-19T12:30"), br("2026-12-18T22:31")), null);
  assert.equal(janelaEmAberto(br("2026-12-17T06:30"), null), br("2026-12-17T06:20"));
});

test("17h20 atrasada não rouba a das 22h20", () => {
  const atrasada = br("2026-12-17T20:00");
  assert.equal(janelaEmAberto(br("2026-12-17T22:25"), atrasada), null); // ainda a menos de 2h30: o boletim pularia
  assert.equal(janelaEmAberto(br("2026-12-17T22:31"), atrasada), br("2026-12-17T22:20"));
});

test("recusa do GitHub não gasta as tentativas da janela", async () => {
  let posts = 0;
  const base = { env: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, memoria: new Map(), lerUltima: async () => null,
    buscar: async () => { posts++; return { ok: posts > 3, status: posts > 3 ? 204 : 403 }; } };
  for (const hora of ["06:21", "06:42", "07:03", "07:24", "07:45", "08:06", "08:30"]) await garantirBoletim({ ...base, agora: br(`2026-12-17T${hora}`) });
  assert.equal(posts, 5); // 3 recusas + 2 aceitas
});

test("dispara com origem=agenda, espera 20 min e para na 2ª tentativa (feriado)", async () => {
  const posts = [], memoria = new Map();
  const base = { env: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, memoria, lerUltima: async () => ({ em: "2026-12-16T22:37:00-03:00" }),
    buscar: async (url, op) => { posts.push({ url, corpo: JSON.parse(op.body) }); return { ok: true, status: 204 }; } };
  for (const hora of ["06:21", "06:24", "06:42", "07:30", "09:00"]) await garantirBoletim({ ...base, agora: br(`2026-12-17T${hora}`) });
  assert.equal(posts.length, 2);
  assert.match(posts[0].url, /boletim-editais\.yml\/dispatches$/);
  assert.deepEqual(posts[0].corpo, { ref: "main", inputs: { origem: "agenda" } });
  assert.equal(await garantirBoletim({ ...base, env: {}, agora: br("2026-12-17T12:30") }), null);
});
