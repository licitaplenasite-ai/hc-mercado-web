const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("./monitor-processo-ui.js");

test("contadores: arquivos novos somam novos e trocados; tipos sem contador não entram", () => {
  const c = M.contar([{ tipo: "aviso" }, { tipo: "esclarecimento" }, { tipo: "esclarecimento" }, { tipo: "arquivo_novo" }, { tipo: "arquivo_retificado" },
    { tipo: "data" }, { tipo: "outro" }, { tipo: "chat" }]);
  assert.deepEqual(Object.fromEntries(c.map((x) => [x.chave, x.total])), { aviso: 1, esclarecimento: 2, impugnacao: 0, arquivo: 2, data: 1, chat: 1 });
  assert.equal(M.contar(null).every((x) => x.total === 0), true);
});

test("novo = com alerta e detectado nos últimos 7 dias", () => {
  const agora = Date.parse("2026-11-19T12:00:00Z");
  assert.equal(M.recente({ alerta: true, detectado_em: "2026-11-13T12:00:00Z" }, agora), true);
  assert.equal(M.recente({ alerta: true, detectado_em: "2026-11-11T12:00:00Z" }, agora), false);
  assert.equal(M.recente({ alerta: false, detectado_em: "2026-11-19T11:00:00Z" }, agora), false);
});

test("selo do Funil e links oficiais", () => {
  assert.deepEqual(M.seloFunil(true, 3), { classe: "perto", texto: "Mudou o edital (3)" });
  assert.deepEqual(M.seloFunil(true, 0), { classe: "ok", texto: "Monitorado" });
  assert.equal(M.seloFunil(false, 0), null);
  assert.equal(M.linkPncp("07237373000120-1-000084/2025"), "https://pncp.gov.br/app/editais/07237373000120/2025/84");
  assert.equal(M.linkPncp("javascript:x"), null);
  assert.equal(M.linkQuadro("17908505901022025"), "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/landing?destino=quadro-informativo&compra=17908505901022025");
  assert.equal(M.linkQuadro("1\"><x"), null);
});

test("link do Jurídico só quando saiu resultado, chat ou recurso, e só com processo válido", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  assert.equal(M.linkRecurso(id, [{ tipo: "resultado", resumo: "Resultado publicado" }]), `painel.html?juridico=recurso&processo=${id}#juridico`);
  assert.equal(M.linkRecurso(id, [{ tipo: "outro", resumo: "Recurso interposto pela empresa X" }]), `painel.html?juridico=recurso&processo=${id}#juridico`);
  // Com a empresa da mudança, o link troca a empresa ativa do painel; id que não é UUID fica fora.
  const empresa = "aaaaaaaa-2222-3333-4444-555555555555";
  assert.equal(M.linkRecurso(id, [{ tipo: "resultado", empresa_id: empresa }]), `painel.html?juridico=recurso&empresa=${empresa}&processo=${id}#juridico`);
  assert.equal(M.linkRecurso(id, [{ tipo: "resultado", empresa_id: "x&y" }]), `painel.html?juridico=recurso&processo=${id}#juridico`);
  assert.equal(M.linkRecurso(id, [{ tipo: "arquivo_novo", resumo: "Anexo do edital" }]), null);
  assert.equal(M.linkRecurso("nao-e-uuid", [{ tipo: "resultado" }]), null);
  assert.equal(M.linkRecurso(id, null), null);
});

test("chat: junta robô (Serpro, PCP) e extensão sem repetir, mais nova primeiro, com autor, item e fonte", () => {
  const md5 = "a".repeat(32);
  const lista = M.juntarChat([
    { tipo: "chat", chave: "chat|sp:1", fonte: "comprasgov", ocorrido_em: "2026-12-03T18:05:00Z", detalhe: { autor: "Pregoeiro", item: 3 },
      resumo: 'Mensagem no chat do pregão (item 3) (para outro licitante): "Convoco a empresa X"' },
    { tipo: "chat", chave: "chat|sp:2", fonte: "comprasgov", ocorrido_em: "2026-12-03T18:01:00Z", detalhe: { autor: "Sistema" }, resumo: 'Mensagem no chat do pregão: "Item 1 encerrado"' },
    { tipo: "chat", chave: `chat|${md5}`, fonte: "extensao", ocorrido_em: "2026-12-01T13:00:00Z", detalhe: { item: 1 }, resumo: 'Mensagem no chat do pregão (item 1): "Bom dia"' },
    { tipo: "data", chave: "data|x", resumo: "Mudou a data" },
  ], [
    { chave: md5, numero_item: 1, data_hora: "2026-12-01T10:00:00", autor: "Pregoeiro", texto: "Bom dia" }, // mesma da mudança acima
    { chave: "b".repeat(32), numero_item: 3, data_hora: "2026-12-03T15:05:20", autor: "Pregoeiro", texto: "Convoco a  empresa X" }, // Serpro já leu
    { chave: "c".repeat(32), numero_item: 0, data_hora: "2026-12-03T15:10:00", autor: "Pregoeiro", texto: "Retomaremos às 16h" },
  ]);
  assert.deepEqual(lista.map((x) => x.texto), ["Retomaremos às 16h", "Convoco a empresa X", "Item 1 encerrado", "Bom dia"]);
  assert.deepEqual(lista.map((x) => x.autor), ["Pregoeiro", "Pregoeiro", "Sistema", "Chat"]);
  assert.deepEqual(lista.map((x) => x.fonte), ["extensao", "comprasgov", "comprasgov", "extensao"]);
  assert.equal(lista[1].item, 3);
  assert.equal(lista[1].paraOutro, true);
  assert.equal(lista[0].item, null, "item 0 = mensagem da compra");
});

test("chat: destaque só para mensagem nova do pregoeiro e só depois da 1ª carga", () => {
  const lista = [{ chave: "1", autor: "Pregoeiro" }, { chave: "2", autor: "Sistema" }, { chave: "3", autor: "Pregoeiro" }];
  assert.deepEqual(M.novasDoPregoeiro(lista, null), []);
  assert.deepEqual(M.novasDoPregoeiro(lista, new Set(["1"])).map((x) => x.chave), ["3"]);
});

test("montarChat: lê as duas fontes, liga o Realtime filtrado pelo processo e para ao fechar", async () => {
  const P = "11111111-1111-4111-8111-111111111111";
  const consultas = [], canais = [];
  const consulta = (tabela) => {
    const q = { filtros: [], select() { return q; }, eq(c, v) { q.filtros.push(`${c}=${v}`); return q; }, order() { return q; }, limit() { return q; },
      maybeSingle: async () => ({ data: { id_compra: "07000303003232026" } }),
      then(ok) { consultas.push(`${tabela}?${q.filtros.join("&")}`); return Promise.resolve({ data: [] }).then(ok); } };
    return q;
  };
  const cliente = { from: consulta, removeChannel: (c) => { c.removido = true; },
    channel: () => { const c = { on(ev, filtro) { c.filtro = filtro; return c; }, subscribe() { canais.push(c); return c; } }; return c; } };
  const alvo = { isConnected: true, ownerDocument: { visibilityState: "visible", createElement: () => ({ append() {}, setAttribute() {} }) }, replaceChildren() {} };
  const chat = await M.montarChat({ alvo, cliente, processoId: P, intervaloMs: 3600000 });
  assert.ok(consultas.includes(`operacao_monitor_mudancas?processo_id=${P}&tipo=chat`));
  assert.ok(consultas.includes("pregoes_gravados_mensagens?id_compra=07000303003232026"));
  assert.equal(canais[0].filtro.filter, `processo_id=eq.${P}`);
  chat.fechar();
  assert.equal(canais[0].removido, true);
});

test("montarHoje: vindo do link de um processo, só as mudanças da empresa dele", async () => {
  const E = "22222222-2222-4222-8222-222222222222";
  const filtros = [];
  const q = { select() { return q; }, eq(c, v) { filtros.push(`${c}=${v}`); return q; }, gte() { return q; }, order() { return q; },
    limit: async () => ({ data: [] }) };
  const alvo = { hidden: false, replaceChildren() {} };
  await M.montarHoje({ alvo, cliente: { from: () => q }, empresaId: E });
  assert.ok(filtros.includes(`empresa_id=${E}`));
  filtros.length = 0;
  await M.montarHoje({ alvo, cliente: { from: () => q } });
  assert.ok(!filtros.some((f) => f.startsWith("empresa_id=")), "sem link: todas as empresas, como antes");
});
