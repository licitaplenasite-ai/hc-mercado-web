const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("./admin-painel.js");

const AGORA = Date.parse("2026-11-22T12:00:00Z");
const ha = (horas) => new Date(AGORA - horas * 3600000).toISOString();

test("robô diário: em dia até 30 h, atenção até 48 h, parado depois", () => {
  assert.equal(A.classificarRobo(ha(23), 24, AGORA).nivel, "ok");
  assert.equal(A.classificarRobo(ha(30), 24, AGORA).nivel, "ok");
  assert.equal(A.classificarRobo(ha(31), 24, AGORA).nivel, "atencao");
  assert.equal(A.classificarRobo(ha(48), 24, AGORA).nivel, "atencao");
  assert.equal(A.classificarRobo(ha(49), 24, AGORA).nivel, "parado");
  assert.match(A.classificarRobo(ha(49), 24, AGORA).texto, /há 2 dias/);
});

test("robô de hora em hora tem no mínimo 24 h de folga antes de parado; semanal só para depois de 2 semanas", () => {
  assert.equal(A.classificarRobo(ha(7), 2, AGORA).nivel, "ok");
  assert.equal(A.classificarRobo(ha(20), 2, AGORA).nivel, "atencao");
  assert.equal(A.classificarRobo(ha(27), 2, AGORA).nivel, "parado");
  assert.equal(A.classificarRobo(ha(170), 168, AGORA).nivel, "ok");
  assert.equal(A.classificarRobo(ha(300), 168, AGORA).nivel, "atencao");
  assert.equal(A.classificarRobo(ha(400), 168, AGORA).nivel, "parado");
});

test("sem registro não vira 'parado' e explica quando aparece", () => {
  for (const v of [null, undefined, "", "lixo"]) assert.equal(A.classificarRobo(v, 24, AGORA).nivel, "sem_registro");
});

test("todos os robôs pedidos estão no catálogo, com nome e frase em português", () => {
  assert.deepEqual(A.ROBOS.map((r) => r.codigo), ["pncp", "ufs", "mercado", "prospeccao", "sancoes", "boletim", "lembretes", "cobranca", "bases_obra", "vigia_normas", "precos", "fontes_extras"]);
  for (const r of A.ROBOS) { assert.ok(r.nome && r.faz && r.prazoHoras > 0); assert.doesNotMatch(r.nome, /\bUF|base\b/); }
});

test("cobertura dos estados: conta os pendentes e ignora lixo", () => {
  assert.equal(A.coberturaEstados([]).texto, "Editais em dia dos 27 estados.");
  const c = A.coberturaEstados(["AC", "RR", "xx", 3]);
  assert.equal(c.emDia, 25);
  assert.deepEqual(c.pendentes, ["AC", "RR"]);
  assert.match(c.texto, /25 dos 27 estados\. Faltam: AC, RR/);
  assert.equal(A.coberturaEstados(undefined).emDia, 27);
  assert.match(A.coberturaEstados(null).texto, /ainda sem registro/);
});

test("motivo da falha do boletim em português", () => {
  assert.match(A.motivoFalhaBoletim("timed out"), /demorou demais/);
  assert.match(A.motivoFalhaBoletim("(535, b'5.7.8 Username and Password not accepted')"), /senha do e-mail/);
  assert.match(A.motivoFalhaBoletim("(550, b'5.1.1 The email account that you tried to reach does not exist')"), /não existe/);
  assert.match(A.motivoFalhaBoletim("HTTP Error 400: remetente recusado pelo ZeptoMail: confirme x"), /ZeptoMail/);
  assert.match(A.motivoFalhaBoletim("Daily user sending limit exceeded"), /limite diário/);
  assert.match(A.motivoFalhaBoletim("[Errno -3] Temporary failure in name resolution: getaddrinfo"), /conexão/);
  assert.equal(A.motivoFalhaBoletim(""), "Erro sem detalhe.");
  assert.equal(A.motivoFalhaBoletim("algo estranho"), "Erro no envio: algo estranho");
});

// Incidente 23/11: fila de pedidos de cliente parada e coleta com alarme não apareciam em lugar nenhum.
test("alarmes da Saúde: pedido de processo há mais de 1 h e coleta do PNCP atrasada", () => {
  assert.deepEqual(A.alarmesSaude({}, AGORA), []);
  assert.deepEqual(A.alarmesSaude({ dossies_interesse_atrasados: { esperando: 0, mais_antigo: null }, coleta_alarme: { oportunidades: [], contratos: [] } }, AGORA), []);
  const um = A.alarmesSaude({ dossies_interesse_atrasados: { esperando: 1, mais_antigo: ha(5) } }, AGORA);
  assert.equal(um.length, 1);
  assert.match(um[0], /^1 processo de cliente espera .*há 5 horas/);
  const varios = A.alarmesSaude({ dossies_interesse_atrasados: { esperando: 3, mais_antigo: ha(2) },
    coleta_alarme: { oportunidades: ["cobertura de oportunidades há mais de 120 h: MG, PI"], contratos: ["contratos: scan nacional sem concluir desde 20261115"] } }, AGORA);
  assert.equal(varios.length, 3);
  assert.match(varios[0], /^3 processos de clientes esperam/);
  assert.match(varios[1], /^Busca de editais atrasada: .*MG, PI/);
  assert.match(varios[2], /^Contratos assinados atrasada: /);
});

test('resumoPreConsulta: última rodada, cobertura, 429 e próxima em português; sem registro avisa', () => {
  const { resumoPreConsulta } = require('./admin-painel');
  const agora = new Date('2026-11-25T12:00:00Z').getTime();
  assert.match(resumoPreConsulta(null, agora), /ainda sem registro/);
  const t = resumoPreConsulta({ em: '2026-11-25T07:00:00Z', proxima: '2026-11-26T05:41:00Z', consultas: 200, completos: 157, ufs: ['AM'], bloqueios429: 17, falhas: 4, paraProxima: 43, parouCedo: '429' }, agora);
  assert.match(t, /há 5 horas, 157 de 200 buscas prontas \(79%\), incluindo as de AM; 17 pedido\(s\) de calma \(429\), 4 falha\(s\), 43 para a próxima rodada\./);
  assert.match(t, /pediu calma/);
  assert.match(t, /Próxima rodada a partir de/);
});

test('resumoFontesExtras: portais que responderam, editais abertos e quem falhou', () => {
  const { resumoFontesExtras } = require('./admin-painel');
  const agora = new Date('2026-11-25T12:00:00Z').getTime();
  assert.match(resumoFontesExtras(null, agora), /ainda sem registro/);
  assert.equal(resumoFontesExtras({ em: '2026-11-25T10:00:00Z', fontes: { aadc: { ok: true, abertas: 3 }, bll: { ok: false, erro: 'x' } } }, agora),
    'Editais fora do PNCP: última rodada há 2 horas, 1 de 2 portais responderam, 3 edital(is) aberto(s). Sem resposta: bll.');
});

test('quadroAuditoria: farol de cada robô, vermelhos e laranjas primeiro, contagem e reiniciados', () => {
  const { quadroAuditoria } = require('./admin-painel');
  const agora = Date.parse('2026-12-22T15:00:00Z');
  const q = quadroAuditoria({ em: '2026-12-22T14:40:00Z', workflows: [
    { arquivo: 'a.yml', nome: 'Atualizar dados do PNCP', estado: 'ok', ultima: '2026-12-22T12:00:00Z', conclusao: 'success', link: 'https://github.com/o/r/actions/runs/1' },
    { arquivo: 'b.yml', nome: 'Boletim', estado: 'falhando', ultima: '2026-12-22T10:00:00Z', conclusao: 'failure', redisparado_em: '2026-12-22T14:40:00Z', link: 'javascript:alert(1)' },
    { arquivo: 'c.yml', estado: 'atrasado', motivo: 'perdeu os 2 últimos horários', ultima: '2026-12-20T10:00:00Z', emAndamento: true },
    { arquivo: 'd.yml', estado: 'erro', motivo: 'HTTP 502' },
  ] }, agora);
  assert.equal(q.auditoria.nivel, 'ok');
  assert.equal(q.resumo, '4 robôs · 1 em dia · 1 atrasado · 2 com falha');
  assert.deepEqual(q.itens.map((i) => [i.arquivo, i.farol]), [['b.yml', 'vermelho'], ['d.yml', 'vermelho'], ['c.yml', 'laranja'], ['a.yml', 'verde']]);
  const [b, d, c, a] = q.itens;
  assert.deepEqual([a.situacao, a.resultado, a.quando, a.link], ['Em dia', 'Deu certo', 'rodou há 3 horas', 'https://github.com/o/r/actions/runs/1']);
  assert.deepEqual([b.situacao, b.motivo, b.resultado, b.link], ['Com falha', 'A última rodada falhou', 'Falhou', '']); // link estranho não vira link
  assert.deepEqual([c.nome, c.situacao, c.motivo, c.resultado], ['c.yml', 'Atrasado', 'Perdeu os 2 últimos horários', 'Sem rodada concluída · rodando agora']);
  assert.match(d.motivo, /não conseguiu consultar o GitHub \(HTTP 502\)/);
  assert.deepEqual(q.reiniciados.map((i) => [i.arquivo, i.reiniciado]), [['b.yml', 'reiniciado sozinho há menos de 1 hora']]);
});

test('quadroAuditoria: auditoria velha fica laranja (> 1 h) e vermelha (> 3 h); sem registro não inventa robô', () => {
  const { quadroAuditoria } = require('./admin-painel');
  const agora = Date.parse('2026-12-22T15:00:00Z');
  const ws = [{ arquivo: 'a.yml', estado: 'ok' }];
  assert.equal(quadroAuditoria({ em: '2026-12-22T13:30:00Z', workflows: ws }, agora).auditoria.nivel, 'atencao');
  const velha = quadroAuditoria({ em: '2026-12-22T10:00:00Z', workflows: ws }, agora);
  assert.equal(velha.auditoria.nivel, 'parado');
  assert.match(velha.auditoria.texto, /há 5 horas\. Parada/);
  for (const s of [null, {}, { em: '2026-12-22T14:40:00Z', workflows: [] }]) {
    const v = quadroAuditoria(s, agora);
    assert.deepEqual([v.auditoria.nivel, v.itens.length, v.contagem.total], ['sem_registro', 0, 0]);
  }
});

test('resumoFontesExtras: fonte pulada por tempo não conta como sem resposta', () => {
  const { resumoFontesExtras } = require('./admin-painel');
  const agora = new Date('2026-12-26T12:00:00Z');
  const r = resumoFontesExtras({ em: '2026-12-26T11:00:00Z', fontes: { a: { ok: true, abertas: 2 }, x: { pulada: 'sem tempo', falhasSeguidas: 0 } } }, agora);
  assert.match(r, /1 de 1 portais responderam/);
  assert.doesNotMatch(r, /Sem resposta/);
  assert.match(r, /Puladas por tempo .*: x\./);
});

test("vigia de cobertura: sem registro explica quando roda; com registro ordena, corta e lista bloqueadas", () => {
  assert.match(A.quadroCobertura(null, AGORA).texto, /ainda sem registro/);
  const afazer = Array.from({ length: 30 }, (_, i) => ({ nome: `F${i}`, prioridade: i ? "baixa" : "alta", volume: 30 - i, origem: ["PNCP"], acao: "ver" }));
  const q = A.quadroCobertura({ em: ha(24), afazer, bloqueadas: [{ nome: "BNC", motivo: "reCAPTCHA" }], coletando: [{}, {}],
    avaliar: [{}, {}], municipaisPorUf: { SC: 3, PR: 2 }, effecti: { ok: false, erro: "HTTP 503" }, pncp: { ok: true } }, AGORA);
  assert.equal(q.itens.length, 25);
  assert.equal(q.resto, 5);
  assert.deepEqual([q.itens[0].farol, q.itens[0].prioridade, q.itens[0].volume, q.itens[0].origem], ["vermelho", "Alta", 30, "PNCP"]);
  assert.deepEqual(q.bloqueadas, [{ nome: "BNC", motivo: "reCAPTCHA" }]);
  assert.match(q.texto, /30 fonte\(s\) a fazer, 1 bloqueada\(s\), 2 já coletando/);
  assert.match(q.texto, /2 portal\(is\) federal\/estadual e 5 site\(s\) municipal/);
  assert.match(q.texto, /Effecti não lida \(HTTP 503\)/);
  assert.doesNotMatch(q.texto, /parado/);
  assert.match(A.quadroCobertura({ em: ha(24 * 41), afazer: [] }, AGORA).texto, /parado/);
  assert.match(A.quadroCobertura({ em: ha(1), afazer: [], pncp: { ok: true, completo: false } }, AGORA).texto, /lidos só em parte/);
  assert.match(A.quadroCobertura({ em: ha(1), afazer: [], pncp: { ok: true, reaproveitadoDe: "2026-11-02T09:23:00Z" } }, AGORA).texto, /mantido da rodada de 2026-11-02/);
});

test('contato por WhatsApp: telefone do cadastro vira número com 55; sem DDD não tem link', () => {
  assert.equal(A.numeroWhatsApp('(92) 98193-7781'), '5592981937781');
  assert.equal(A.numeroWhatsApp('5592981937781'), '5592981937781');
  assert.equal(A.numeroWhatsApp('98193-7781'), null);
  assert.equal(A.numeroWhatsApp(null), null);
  assert.equal(A.linkWhatsApp('', 'oi'), null);
  assert.match(A.linkWhatsApp('(92) 3333-4444', 'Olá, Ana!'), /^https:\/\/wa\.me\/559233334444\?text=Ol%C3%A1%2C%20Ana!$/);
});

test('mensagemContato: e-mail não confirmado vem antes de tudo; teste, teste encerrado e ativo têm texto próprio', () => {
  const base = 'https://licitaplena.com.br/admin.html';
  assert.match(A.mensagemContato({ nome: 'Ana Souza', categoria: 'teste', email_confirmado: false }, base), /^Olá, Ana!.*ainda não foi confirmado/);
  assert.match(A.mensagemContato({ nome: 'Ana', categoria: 'teste', teste_ate: '2027-01-10T03:59:59Z', email_confirmado: true }, base), /vai até 10\/01/);
  assert.match(A.mensagemContato({ nome: 'Ana', categoria: 'teste', email_confirmado: null }, base), /vai por 14 dias/);
  const fim = A.mensagemContato({ nome: '', categoria: 'gratis' }, base);
  assert.match(fim, /^Olá, tudo bem!.*https:\/\/licitaplena\.com\.br\/assinar\.html/);
  assert.doesNotMatch(fim, /grátis|gratuito/i, 'não existe plano grátis (decisão do dono)');
  assert.match(A.mensagemContato({ nome: 'Rui', categoria: 'ativo' }, base), /está tudo certo/);
});

test('cadastrosRecentes: só os últimos 7 dias, sem colaborador convidado, o mais novo primeiro', () => {
  const contas = [
    { id: 'a', criado_em: ha(24 * 8) },
    { id: 'b', criado_em: ha(30) },
    { id: 'c', criado_em: ha(2) },
    { id: 'd', criado_em: ha(5), titular_id: 'x' },
    { id: 'e', criado_em: ha(10), titular_id: 'e' },
    { id: 'f' },
  ];
  assert.deepEqual(A.cadastrosRecentes(contas, AGORA).map((c) => c.id), ['c', 'e', 'b']);
  assert.deepEqual(A.cadastrosRecentes(null, AGORA), []);
});
