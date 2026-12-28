// Testes do protótipo do robô de chat na nuvem (scripts/chat_portais.js). Sem rede: fixture real salva em 30/11/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fonteDoLink, lerChatPcp, mudancasDoPortal, rodar } = require("./chat_portais");

const HTML = fs.readFileSync(path.join(__dirname, "fixtures/chat_portais/pcp-524092-sessao.html"), "utf8");
const LINK = "https://www.portaldecompraspublicas.com.br/processos/RN/Prefeitura-Municipal-de-Fernando-Pedroza-1357/RPE-12-2026-2026-524092";
const AGORA = Date.parse("2026-11-30T14:05:00-03:00"); // logo depois da última mensagem (14:02:20)

test("fonteDoLink: só lê pelo servidor o que é público sem captcha e permitido no robots", () => {
  assert.deepEqual(fonteDoLink(`${LINK}?x=1#chat`), { portal: "pcp", servidor: true, link: LINK });
  const cg = fonteDoLink("https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=94300105004902026");
  assert.equal(cg.servidor, false);
  assert.match(cg.motivo, /hCaptcha/);
  assert.equal(fonteDoLink("https://bnccompras.com/Process/ProcessView?param1=x").servidor, false);
  assert.equal(fonteDoLink("https://licitacoes-e2.bb.com.br/aop-inter-estatico/visualizar-processo-publico/1103737").servidor, false);
  assert.equal(fonteDoLink("https://www1.compras.mg.gov.br/n/x").servidor, false);
  for (const ruim of ["http://www.portaldecompraspublicas.com.br/processos/RN/a/b-1", "https://u:p@www.portaldecompraspublicas.com.br/processos/RN/a/b-1",
    "https://compras.api.portaldecompraspublicas.com.br/v1/licitacao/524092/chat", "https://www.portaldecompraspublicas.com.br.evil.com/processos/RN/a/b-1",
    "lixo", "", null]) assert.equal(fonteDoLink(ruim)?.servidor ?? null, null, String(ruim));
});

test("lerChatPcp: extrai as 50 mensagens da página real, mais nova primeiro, hora de Brasília", () => {
  const chat = lerChatPcp(HTML);
  assert.equal(chat.licitacao, 524092);
  assert.equal(chat.mensagens.length, 50);
  assert.deepEqual(Object.keys(chat.mensagens[0]), ["autor", "data_hora", "texto"]);
  assert.equal(chat.mensagens[0].autor, "Pregoeiro");
  assert.equal(chat.mensagens[0].data_hora, "2026-11-30T14:02:20");
  assert.match(chat.mensagens[0].texto, /solicito que informe, pelo sistema, até 14h30/);
});

test("lerChatPcp: página sem o bloco do chat ou com JSON quebrado devolve null (não alerta nada)", () => {
  assert.equal(lerChatPcp("<html><body>manutenção</body></html>"), null);
  assert.equal(lerChatPcp('<script>self.__next_f.push([1,"3e:{quebrado \\"initialData\\":{\\"mensagens\\""])</script>'), null);
  assert.equal(lerChatPcp(null), null);
});

test("mudancasDoPortal: guarda pregoeiro e sistema, nunca licitante; alerta só o recente e relevante", () => {
  const muds = mudancasDoPortal(lerChatPcp(HTML).mensagens, { link: LINK, agora: AGORA });
  assert.ok(muds.length > 0 && muds.length < 50);
  assert.ok(muds.every((m) => m.fonte === "portal" && m.tipo === "chat" && /^chat\|[0-9a-f]{32}$/.test(m.chave)));
  assert.ok(!muds.some((m) => /Integrade/.test(m.detalhe.autor)), "mensagem de licitante não entra");
  const primeira = muds[0];
  assert.equal(primeira.detalhe.autor, "Pregoeiro");
  assert.equal(primeira.alerta, true);
  assert.equal(primeira.ocorrido_em, "2026-11-30T17:02:20.000Z");
  const sistemaRotina = muds.find((m) => m.detalhe.autor === "Sistema" && /foi encerrado/.test(m.resumo));
  assert.equal(sistemaRotina.alerta, false, "lote encerrado é rotina");
  const prazo = muds.find((m) => /data limite para negocia/.test(m.resumo));
  assert.equal(prazo.alerta, true, "prazo de negociação do pregoeiro vem como Sistema e precisa alertar");
  assert.ok(muds.filter((m) => Date.parse(m.ocorrido_em) < AGORA - 30 * 60000).every((m) => !m.alerta), "mais de 30 min = histórico");
  // Mesma entrada, mesma chave: a 2ª leitura não duplica no banco (unique processo_id, chave).
  assert.deepEqual(mudancasDoPortal(lerChatPcp(HTML).mensagens, { link: LINK, agora: AGORA + 3600000 }).map((m) => m.chave), muds.map((m) => m.chave));
});

test("mudancasDoPortal: citação do CNPJ alerta só se for recente (histórico velho entra como visto)", () => {
  const texto = "Convoco a empresa 12.345.678/0001-95 a enviar o anexo.";
  const [velha] = mudancasDoPortal([{ autor: "Pregoeiro", data_hora: "2026-11-01T10:00:00", texto }], { link: LINK, cnpj: "12345678000195", agora: AGORA });
  assert.equal(velha.detalhe.cita_cnpj, true);
  assert.equal(velha.alerta, false);
  const [nova] = mudancasDoPortal([{ autor: "Pregoeiro", data_hora: "2026-11-30T14:00:00", texto }], { link: LINK, cnpj: "12345678000195", agora: AGORA });
  assert.equal(nova.alerta, true);
});

test("mudancasDoPortal: 1ª leitura com 200 mensagens velhas citando a empresa não gera tempestade de avisos", () => {
  const velhas = Array.from({ length: 200 }, (_, i) => ({ autor: "Pregoeiro", data_hora: `2026-10-${String(1 + (i % 28)).padStart(2, "0")}T10:${String(i % 60).padStart(2, "0")}:00`,
    texto: `Mensagem ${i}: ALFA COMÉRCIO DE ALIMENTOS LTDA (CNPJ 12.345.678/0001-95), envie o anexo.` }));
  const recente = { autor: "Pregoeiro", data_hora: "2026-11-30T14:04:00", texto: "Alfa Alimentos, envie a proposta ajustada." };
  const muds = mudancasDoPortal([recente, ...velhas], { link: LINK, cnpj: "12345678000195", empresa: "Alfa Comercio de Alimentos Ltda", agora: AGORA });
  assert.equal(muds.length, 201);
  assert.equal(muds.filter((m) => m.alerta).length, 1, "só a mensagem dos últimos 30 min avisa");
  assert.equal(muds[0].detalhe.cita_empresa, true);
});

test("mudancasDoPortal: vigia parado mais de 30 min não perde a mensagem do período (processo já lido antes)", () => {
  // Última leitura às 13:00; o vigia ficou fora e voltou às 14:05. A mensagem das 13:20 tem 45 min: antes entrava sem aviso.
  const msg = { autor: "Pregoeiro", data_hora: "2026-11-30T13:20:00", texto: "Empresa arrematante, envie a proposta ajustada." };
  const [semLeitura] = mudancasDoPortal([msg], { link: LINK, agora: AGORA });
  assert.equal(semLeitura.alerta, false, "1ª leitura: mais de 30 min continua histórico");
  const [comLeitura] = mudancasDoPortal([msg], { link: LINK, agora: AGORA, lidoEm: Date.parse("2026-11-30T13:00:00-03:00") });
  assert.equal(comLeitura.alerta, true);
  // O que já era velho antes da última leitura (menos a folga de 30 min) continua sem aviso: troca de link não vira tempestade.
  const [antiga] = mudancasDoPortal([{ ...msg, data_hora: "2026-11-30T11:00:00" }], { link: LINK, agora: AGORA, lidoEm: Date.parse("2026-11-30T13:00:00-03:00") });
  assert.equal(antiga.alerta, false);
  // Leitura com mais de 24 h não vale (teto): volta à janela de 30 min.
  const [semTeto] = mudancasDoPortal([msg], { link: LINK, agora: AGORA, lidoEm: Date.parse("2026-11-29T13:00:00-03:00") });
  assert.equal(semTeto.alerta, false);
});

test("rodar: 1 leitura por link mesmo com 2 clientes, grava por processo e não lê Compras.gov", async () => {
  const chamadas = [], lidos = [];
  const linhas = [
    { processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", link_portal: LINK },
    { processo_id: "p2", organizacao_id: "o2", empresa_id: "e2", link_portal: LINK },
    { processo_id: "p3", organizacao_id: "o3", empresa_id: "e3", link_portal: "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=94300105004902026" },
  ];
  const rest = async (caminho, op = {}) => {
    chamadas.push({ caminho, op });
    const corpo = caminho.startsWith("operacao_monitor_processos?select") ? linhas
      : caminho.startsWith("operacao_processos?") ? linhas.map((l) => ({ id: l.processo_id, url_origem: null, operacao_empresas: { cnpj: "12345678000195" } }))
        : caminho.startsWith("operacao_monitor_mudancas") ? JSON.parse(op.body) : [];
    return { json: async () => corpo };
  };
  const c = await rodar({ rest, ler: async (u) => { lidos.push(u); return HTML; }, agora: () => AGORA });
  assert.deepEqual(lidos, [LINK]);
  assert.equal(c.links, 1);
  const post = chamadas.find((x) => x.caminho.startsWith("operacao_monitor_mudancas"));
  const corpo = JSON.parse(post.op.body);
  assert.deepEqual([...new Set(corpo.map((m) => m.processo_id))], ["p1", "p2"]);
  assert.ok(corpo.every((m) => m.fonte === "portal" && m.organizacao_id === { p1: "o1", p2: "o2" }[m.processo_id]));
  assert.ok(chamadas.some((x) => x.op.method === "PATCH" && /chat_lido_em/.test(x.op.body)));
});

test("rodar: PNCP fora do ar usa o link gravado pela coleta; sem ele, tenta de novo na próxima volta", async () => {
  for (const gravado of [LINK, null, "erro"]) {
    const lidos = [], patches = [];
    const rest = async (caminho, op = {}) => {
      if (op.method === "PATCH") patches.push(JSON.parse(op.body));
      if (gravado === "erro" && caminho.startsWith("oportunidades_abertas?")) throw new Error("HTTP 500");
      const corpo = caminho.startsWith("operacao_monitor_processos?select") ? [{ processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", link_portal: null, numero_controle_pncp: "11222333000181-1-000012/2026" }]
        : caminho.startsWith("operacao_processos?") ? [{ id: "p1", url_origem: null, operacao_empresas: { cnpj: null } }]
          : caminho.startsWith("oportunidades_abertas?") ? [{ link: gravado }] : [];
      return { json: async () => corpo };
    };
    const ler = async (u) => { if (u.includes("pncp.gov.br")) throw new Error("fetch failed"); lidos.push(u); return HTML; };
    const c = await rodar({ rest, ler, agora: () => AGORA });
    assert.equal(c.lidos, gravado === LINK ? 1 : 0);
    assert.deepEqual(lidos, gravado === LINK ? [LINK] : []);
    assert.equal(patches.some((p) => p.link_portal === ""), false, "falha do PNCP não pode virar 'sem link'");
  }
});

test("rodar: página fora do ar marca erro e segue, sem gravar mudança", async () => {
  const chamadas = [];
  const rest = async (caminho, op = {}) => {
    chamadas.push({ caminho, op });
    const corpo = caminho.startsWith("operacao_monitor_processos?select") ? [{ processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", link_portal: LINK }]
      : caminho.startsWith("operacao_processos?") ? [{ id: "p1", url_origem: LINK, operacao_empresas: { cnpj: null } }] : [];
    return { json: async () => corpo };
  };
  const c = await rodar({ rest, ler: async () => { throw new Error("www.portaldecompraspublicas.com.br HTTP 503"); }, agora: () => AGORA });
  assert.equal(c.falhas, 1);
  assert.ok(!chamadas.some((x) => x.caminho.startsWith("operacao_monitor_mudancas")));
  assert.ok(chamadas.some((x) => x.op.method === "PATCH" && /HTTP 503/.test(x.op.body)));
});

// ---- Teste do aviso do pregoeiro (03/12/2026): link do PCP, sem repetição, vigia e "parei de vigiar" ----
const { podeLerPeloRobots, cadastrarLinksPcp, criarLeitor, vigiar, avisarQueParou, nucleosDoNome } = require("./chat_portais");

test("podeLerPeloRobots: grupo *, regra mais longa vence, Allow ganha no empate, curingas", () => {
  const robots = "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /api/\nDisallow: /*.pdf$\nAllow: /api/publico\n";
  assert.equal(podeLerPeloRobots(robots, "/processos/RN/a/b-1"), true);
  assert.equal(podeLerPeloRobots(robots, "/api/x"), false);
  assert.equal(podeLerPeloRobots(robots, "/api/publico/1"), true);
  assert.equal(podeLerPeloRobots(robots, "/edital.pdf"), false);
  assert.equal(podeLerPeloRobots("User-agent: *\nDisallow: /", "/processos/x"), false);
  assert.equal(podeLerPeloRobots("", "/processos/x"), true);
});

// Banco falso com a regra que importa: (processo_id, chave) único em operacao_monitor_mudancas.
function bancoFalso({ processos, monitor = [] }) {
  const mudancas = new Map(), chamadas = [];
  const rest = async (caminho, op = {}) => {
    chamadas.push({ caminho, op });
    let corpo = [];
    if (caminho.startsWith("operacao_processos?") && caminho.includes("url_origem=like.")) corpo = processos;
    else if (caminho.startsWith("operacao_processos?")) corpo = processos.map((p) => ({ id: p.id, url_origem: p.url_origem, criado_por: p.criado_por, operacao_empresas: p.operacao_empresas }));
    else if (caminho.startsWith("operacao_monitor_processos?on_conflict") && op.method === "POST") {
      for (const l of JSON.parse(op.body)) if (!monitor.some((m) => m.processo_id === l.processo_id)) monitor.push({ ...l });
    } else if (caminho.startsWith("operacao_monitor_processos?select")) corpo = monitor;
    else if (caminho.startsWith("operacao_monitor_mudancas")) {
      corpo = JSON.parse(op.body).filter((m) => !mudancas.has(`${m.processo_id}|${m.chave}`));
      corpo.forEach((m) => mudancas.set(`${m.processo_id}|${m.chave}`, m));
    }
    return { json: async () => corpo };
  };
  return { rest, chamadas, monitor, mudancas };
}

test("cadastrarLinksPcp: processo só com link do PCP entra no monitor; com PNCP leva o número junto", async () => {
  const db = bancoFalso({ processos: [
    { id: "p1", organizacao_id: "o1", empresa_id: "e1", origem_externa_id: null, url_origem: `${LINK}?aba=chat` },
    { id: "p2", organizacao_id: "o1", empresa_id: "e1", origem_externa_id: "08241739000105-1-000012/2026", url_origem: LINK },
    { id: "p3", organizacao_id: "o1", empresa_id: "e1", origem_externa_id: null, url_origem: "https://www.portaldecompraspublicas.com.br/processos/x" },
  ] });
  assert.equal(await cadastrarLinksPcp(db.rest), 2);
  assert.deepEqual(db.monitor.map((m) => [m.processo_id, m.numero_controle_pncp, m.link_portal]),
    [["p1", null, LINK], ["p2", "08241739000105-1-000012/2026", LINK]]);
  assert.match(db.chamadas[0].caminho, /url_origem=like\.https%3A%2F%2Fwww\.portaldecompraspublicas\.com\.br%2Fprocessos%2F\*/);
});

test("rodar (vigia): lê o processo só com link do PCP, sem data da sessão, e não repete aviso na 2ª volta", async () => {
  const db = bancoFalso({ processos: [{ id: "p1", organizacao_id: "o1", empresa_id: "e1", origem_externa_id: null, url_origem: LINK,
    criado_por: "u1", operacao_empresas: { cnpj: null, razao_social: "Fornecedora Teste Ltda" } }] });
  const lidos = [];
  const ler = async (u) => { lidos.push(u); return HTML; };
  const c1 = await rodar({ rest: db.rest, ler, agora: () => AGORA, vigia: true });
  assert.deepEqual(lidos, [LINK]);
  assert.ok(c1.novas > 0, "mensagem recente do pregoeiro alerta");
  assert.deepEqual(c1.usuarios, ["u1"]);
  assert.ok(db.chamadas.some((x) => /or=\(encerramento_propostas\.is\.null,and\(/.test(x.caminho)));
  const c2 = await rodar({ rest: db.rest, ler, agora: () => AGORA + 180000, vigia: true });
  assert.equal(c2.lidos, 1);
  assert.equal(c2.novas, 0, "a mesma mensagem nunca avisa duas vezes");
  const antes = db.chamadas.length;
  await rodar({ rest: db.rest, ler, agora: () => AGORA });
  assert.ok(db.chamadas.slice(antes).every((x) => !x.caminho.includes("is.null")), "fora do vigia, processo sem data não é lido");
});

test("nucleosDoNome: tira só a forma jurídica e o genérico das pontas; guarda o nome inteiro e o núcleo próprio", () => {
  assert.deepEqual(nucleosDoNome("Alfa Comercio de Alimentos Ltda"), ["alfa comercio de alimentos", "alfa alimentos"]);
  assert.deepEqual(nucleosDoNome("Integrade Comércio e Serviços LTDA - ME"), ["integrade comercio e servicos"]);
  assert.deepEqual(nucleosDoNome("Comércio Beta Distribuidora S/A"), ["comercio beta distribuidora", "beta distribuidora"]);
  assert.deepEqual(nucleosDoNome("ABC ME"), [], "nome curto demais não vira alerta");
  assert.deepEqual(nucleosDoNome("Silva Ltda"), [], "uma palavra só, sem nome mais longo: só o CNPJ avisa");
});

test("mudancasDoPortal: empresa com uma palavra própria só alerta pelo nome inteiro ou pelo CNPJ", () => {
  const empresa = "Comercio e Servicos Silva Ltda";
  const msg = (texto, cnpj = null) => mudancasDoPortal([{ autor: "Pregoeiro", data_hora: "2026-11-30T14:00:00", texto }],
    { link: LINK, empresa, cnpj, agora: AGORA })[0];
  assert.equal(msg("Sr. João da Silva, aguarde.").detalhe.cita_empresa, undefined, "qualquer Silva não é a empresa");
  assert.equal(msg("Convoco COMÉRCIO E SERVIÇOS SILVA LTDA a enviar o anexo.").detalhe.cita_empresa, true);
  assert.equal(msg("Silva, envie o anexo (CNPJ 12.345.678/0001-95).", "12345678000195").detalhe.cita_cnpj, true);
});

test("mudancasDoPortal: pregoeiro chamando a empresa pelo nome (inteiro ou núcleo) alerta", () => {
  const empresa = "Alfa Comercio de Alimentos Ltda";
  const msg = (texto) => mudancasDoPortal([{ autor: "Pregoeiro", data_hora: "2026-11-30T14:00:00", texto }], { link: LINK, empresa, agora: AGORA })[0];
  const inteiro = msg("Convoco ALFA COMÉRCIO DE ALIMENTOS LTDA a enviar a proposta.");
  assert.equal(inteiro.detalhe.cita_empresa, true);
  assert.equal(inteiro.alerta, true);
  assert.match(inteiro.resumo, /citou a sua empresa \(Alfa Comercio de Alimentos Ltda\)/);
  assert.equal(msg("Sr. fornecedor Alfa Alimentos, envie o anexo.").detalhe.cita_empresa, true);
  assert.equal(msg("Alfabeto Alimentos, envie.").detalhe.cita_empresa, undefined, "palavra parecida não conta");
});

test("criarLeitor: o mesmo link só é relido 3 min depois", async () => {
  let t = 0;
  const esperas = [];
  const ler = criarLeitor({ agora: () => t, esperar: async (ms) => { esperas.push(ms); t += ms; },
    fetchImpl: async () => ({ status: 200, ok: true, text: async () => "ok" }) });
  await ler(LINK);
  t += 60000;
  await ler(LINK);
  assert.deepEqual(esperas, [120000]);
  await ler(`${LINK}0`);
  assert.equal(esperas.length, 2, "outro link só respeita a pausa curta");
  assert.ok(esperas[1] <= 3000);
});

test("vigiar: com relógio falso, volta a cada 3 min até o tempo acabar e avisa que parou", async () => {
  let t = 0;
  const paradas = [];
  const r = await vigiar({ minutos: 10, agora: () => t, esperar: async (ms) => { t += ms; },
    rodada: async () => { t += 5000; return { links: 1, lidos: 1, usuarios: ["u1"] }; },
    parar: async (motivo, usuarios) => paradas.push({ motivo, usuarios }) });
  assert.equal(r.voltas, 4); // 0, 3, 6 e 9 min
  assert.deepEqual(paradas, [{ motivo: "acabou o tempo do vigia (10 min)", usuarios: ["u1"] }]);
});

test("vigiar: voltas seguidas sem ler o chat param o vigia e avisam com o motivo", async () => {
  let t = 0, n = 0;
  const paradas = [];
  const r = await vigiar({ minutos: 60, falhasMax: 3, agora: () => t, esperar: async (ms) => { t += ms; },
    rodada: async () => {
      n += 1;
      if (n === 1) return { links: 1, lidos: 1, usuarios: ["u1"] };
      if (n === 2) throw new Error("HTTP 403");
      return { links: 1, lidos: 0 };
    },
    parar: async (motivo, usuarios) => paradas.push({ motivo, usuarios }) });
  assert.equal(r.voltas, 4);
  assert.match(paradas[0].motivo, /3 voltas seguidas sem conseguir ler o chat/);
  assert.deepEqual(paradas[0].usuarios, ["u1"]);
});

test("avisarQueParou: push em todo aparelho de quem acompanha e e-mail pelo robô do e-mail", async () => {
  const U = "11111111-2222-3333-4444-555555555555";
  const pushes = [], execs = [];
  const rest = async (caminho) => ({ json: async () => (caminho.includes(U) ? [{ id: "a1", usuario_id: U, endpoint: "https://push.example/x" }] : []) });
  await avisarQueParou("acabou o tempo do vigia (350 min)", [U, "lixo"], { rest,
    push: async (ap, dados) => pushes.push({ ap: ap.id, ...dados }),
    exec: (cmd, args, op) => execs.push({ args, motivo: op.env.VIGIA_PAREI_MOTIVO, usuarios: op.env.VIGIA_PAREI_USUARIOS }),
    env: { VAPID_CHAVE_PUBLICA: "p", VAPID_CHAVE_PRIVADA: "k" } });
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].titulo, "Parei de vigiar o chat");
  assert.match(pushes[0].corpo, /acabou o tempo/);
  assert.deepEqual(execs, [{ args: ["scripts/lembretes_licitacoes.py"], motivo: "acabou o tempo do vigia (350 min)", usuarios: U }]);
});

test("avisarQueParou: banco fora do ar não derruba o aviso (sem 2º 'parei' pelo passo de falha)", async () => {
  const U = "11111111-2222-3333-4444-555555555555";
  const execs = [];
  await avisarQueParou("motivo", [U], { rest: async () => { throw new Error("supabase 503"); }, push: async () => assert.fail("sem aparelhos"),
    exec: (cmd, args) => execs.push(args[0]), env: { VAPID_CHAVE_PUBLICA: "p", VAPID_CHAVE_PRIVADA: "k" } });
  assert.deepEqual(execs, ["scripts/lembretes_licitacoes.py"], "o e-mail sai uma vez e a função não lança erro");
});

test("vigia substituído: outro run do chat-portais.yml ainda ativo cala o 'parei'; queda real avisa", async () => {
  const { outroVigiaAtivo } = require("./chat_portais");
  assert.equal(outroVigiaAtivo([{ id: 7, status: "in_progress" }, { id: 8, status: "queued" }], "7"), true);
  assert.equal(outroVigiaAtivo([{ id: 7, status: "in_progress" }, { id: 6, status: "completed" }], "7"), false, "só ele mesmo ativo");
  assert.equal(outroVigiaAtivo(undefined, "7"), false);
  const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", VAPID_CHAVE_PUBLICA: "p", VAPID_CHAVE_PRIVADA: "k" };
  const resposta = (runs, ok = true) => async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ workflow_runs: runs }) });
  for (const [buscar, esperado] of [[resposta([{ id: 7, status: "in_progress" }, { id: 9, status: "pending" }]), 0],
    [resposta([{ id: 7, status: "in_progress" }]), 1], [resposta([], false), 1], [async () => { throw new Error("rede"); }, 1]]) {
    const execs = [];
    await avisarQueParou("motivo", [], { rest: async () => assert.fail("sem push"), exec: () => execs.push(1), env, buscar });
    assert.equal(execs.length, esperado);
  }
});

test("inicioDaSessao: a mais tarde entre PNCP e CRM; sem nenhuma, NaN", () => {
  const { inicioDaSessao } = require("./chat_portais");
  assert.equal(inicioDaSessao("2026-11-27T12:00:00Z", "2026-12-03T18:00:00Z"), Date.parse("2026-12-03T18:00:00Z"));
  assert.equal(inicioDaSessao("2026-12-05T12:00:00Z", "2026-12-03T18:00:00Z"), Date.parse("2026-12-05T12:00:00Z"));
  assert.equal(inicioDaSessao(null, "2026-12-03T18:00:00Z"), Date.parse("2026-12-03T18:00:00Z"));
  assert.ok(Number.isNaN(inicioDaSessao(null, undefined)));
});

test("rodar: sessão do CRM na janela traz o processo; sessão do CRM no futuro tira; log sem link, CNPJ nem texto", async () => {
  const caminhos = [], lidos = [];
  const futuro = new Date(AGORA + 86400000).toISOString();
  const rest = async (caminho, op = {}) => {
    caminhos.push(caminho);
    const corpo = caminho.includes("data_sessao=lte.") ? [{ id: "p1" }]
      : caminho.startsWith("operacao_monitor_processos?select") ? [
        { processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", link_portal: LINK, encerramento_propostas: "2026-10-01T12:00:00Z" },
        { processo_id: "p2", organizacao_id: "o2", empresa_id: "e2", link_portal: `${LINK}0`, encerramento_propostas: new Date(AGORA).toISOString() }]
        : caminho.startsWith("operacao_processos?id=in") ? [
          { id: "p1", url_origem: null, data_sessao: new Date(AGORA - 600000).toISOString(), operacao_empresas: { cnpj: "12345678000195", razao_social: "Fornecedora Teste Ltda" } },
          { id: "p2", url_origem: null, data_sessao: futuro, operacao_empresas: { cnpj: null } }]
          : caminho.startsWith("operacao_monitor_mudancas") ? JSON.parse(op.body) : [];
    return { json: async () => corpo };
  };
  const logs = [];
  const original = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    await rodar({ rest, ler: async (u) => { lidos.push(u); return HTML; }, agora: () => AGORA });
  } finally { console.log = original; }
  assert.deepEqual(lidos, [LINK], "p1 (sessão do CRM agora) é lido; p2 (sessão do CRM amanhã) não");
  assert.ok(caminhos.some((x) => x.includes(",processo_id.in.(p1))")));
  const tudo = logs.join("\n");
  assert.ok(!tudo.includes("/processos/") && !tudo.includes("12345678000195") && !tudo.includes("Fornecedora"), tudo);
});

test("leitor: o log mostra só o domínio e o status, nunca o caminho do processo", async () => {
  const logs = [];
  const original = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    const ler = criarLeitor({ fetchImpl: async () => ({ status: 200, ok: true, text: async () => "ok" }), esperar: async () => {} });
    await ler(LINK);
  } finally { console.log = original; }
  assert.deepEqual(logs, ["[chat-portais] www.portaldecompraspublicas.com.br HTTP 200"]);
});

test("pregão encerrado (homologado nos itens ou revogado) sai da leitura do chat", async () => {
  const lidos = [];
  const rest = async (caminho) => {
    const corpo = caminho.startsWith("operacao_monitor_processos?select") ? [
      { processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", link_portal: LINK, situacao: "Divulgada no PNCP", itens: { 1: "Homologado" } },
      { processo_id: "p2", organizacao_id: "o1", empresa_id: "e1", link_portal: LINK, situacao: "Revogada", itens: null }]
      : caminho.startsWith("operacao_processos?") ? [{ id: "p1", url_origem: LINK, operacao_empresas: { cnpj: null } }, { id: "p2", url_origem: LINK, operacao_empresas: { cnpj: null } }] : [];
    return { json: async () => corpo };
  };
  const c = await rodar({ rest, ler: async (u) => { lidos.push(u); return HTML; }, agora: () => AGORA });
  assert.equal(c.links, 0);
  assert.deepEqual(lidos, []);
});
