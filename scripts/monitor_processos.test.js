const test = require("node:test");
const assert = require("node:assert/strict");
const m = require("./monitor_processos");

const NUM = "07237373000120-1-000084/2025";

test("referência: número do PNCP, link do app do PNCP e compra de 17 dígitos", () => {
  assert.deepEqual(m.referenciaDoProcesso({ origem_externa_id: NUM }), { numero: NUM, idCompra: null });
  assert.deepEqual(m.referenciaDoProcesso({ url_origem: "https://pncp.gov.br/app/editais/07237373000120/2025/84" }), { numero: NUM, idCompra: null });
  assert.deepEqual(m.referenciaDoProcesso({ origem_externa_id: "pedido-1", url_origem: "https://x/landing?destino=a&compra=17908505901022025" }),
    { numero: null, idCompra: "17908505901022025" });
  assert.equal(m.referenciaDoProcesso({ origem_externa_id: "pedido-1" }), null);
  assert.equal(m.referenciaDoProcesso({ url_origem: "https://x/?compra=179085059010220251" }), null);
});

test("classifica impugnação, esclarecimento e aviso pelo texto do órgão", () => {
  assert.equal(m.classificarTexto("Reabertura de prazo e publicidade das IMPUGNAÇÕES"), "impugnacao");
  assert.equal(m.classificarTexto("Resposta ao pedido de esclarecimento 2"), "esclarecimento");
  assert.equal(m.classificarTexto("Errata nº 1"), "aviso");
  assert.equal(m.classificarTexto("Ajustes no edital"), null);
});

const ev = (cat, tipo, quando, extra = {}) => ({ categoriaLogManutencao: cat, tipoLogManutencao: tipo, logManutencaoDataInclusao: quando, ...extra });

test("histórico do PNCP vira mudança em linguagem simples, itens do mesmo minuto juntos", () => {
  const r = m.mudancasDoHistorico([
    ev(1, 1, "2026-11-09T08:08:37", { justificativa: "Ajustes no edital." }),
    ev(6, 0, "2026-10-29T07:01:25", { documentoTipo: "Edital", documentoTitulo: "v2", documentoSequencial: 3 }),
    ev(6, 2, "2026-10-29T07:01:24", { documentoTipo: "Edital", documentoTitulo: "v1", documentoSequencial: 2, justificativa: "Arquivo excluído pelo sistema para inclusão de um novo arquivo" }),
    ev(6, 2, "2026-10-30T07:00:00", { documentoTipo: "Outros", documentoTitulo: "x", documentoSequencial: 4, justificativa: "Publicado por engano" }),
    ev(6, 0, "2026-10-31T07:00:00", { documentoTipo: "Outros", documentoTitulo: "Resposta Esclarecimento 1", documentoSequencial: 5 }),
    ev(4, 1, "2026-11-10T10:56:20", { itemNumero: 7 }), ev(4, 1, "2026-11-10T10:56:22", { itemNumero: 2 }), ev(4, 1, "2026-11-10T10:57:01", { itemNumero: 9 }),
    ev(1, 0, "2025-09-29T07:31:52"),
  ]);
  const tipos = r.map((x) => x.tipo);
  assert.deepEqual(tipos, ["retificacao", "arquivo_novo", "arquivo_retificado", "arquivo_removido", "esclarecimento", "item_alterado", "item_alterado", "outro"]);
  assert.match(r[0].resumo, /Motivo informado: "Ajustes no edital\."/);
  assert.match(r[5].resumo, /2 itens foram alterados pelo órgão \(itens 2, 7\)/);
  assert.match(r[6].resumo, /O item 9 foi alterado/);
  assert.equal(r[0].ocorrido_em, "2026-11-09T11:08:37.000Z");
  assert.equal(new Set(r.map((x) => x.chave)).size, r.length);
});

test("compra: situação, datas e resultado só mudam com retrato anterior", () => {
  const antes = { situacao: "Divulgada no PNCP", abertura: "2026-10-29T11:00:00.000Z", encerramento: "2026-11-23T13:00:00.000Z", existeResultado: false };
  const agora = { ...antes, situacao: "Suspensa", encerramento: "2026-11-30T13:00:00.000Z", existeResultado: true, atualizacao: "2026-11-09T08:08:37" };
  const r = m.mudancasDaCompra(antes, agora);
  assert.deepEqual(r.map((x) => x.tipo), ["situacao", "data", "resultado"]);
  assert.match(r[1].resumo, /23\/11\/2026, 10:00 para 30\/11\/2026, 10:00/);
  assert.deepEqual(m.mudancasDaCompra(null, agora), []);
  assert.deepEqual(m.mudancasDaCompra(antes, { ...antes }), []);
});

test("itens: cancelados agrupados; item novo não conta como mudança", () => {
  const r = m.mudancasDosItens({ 1: "Em andamento", 2: "Em andamento", 3: "Em andamento" },
    { 1: "Anulado/Revogado/Cancelado", 2: "Anulado/Revogado/Cancelado", 3: "Homologado", 4: "Em andamento" });
  assert.deepEqual(r.map((x) => [x.tipo, x.detalhe.itens]), [["item_cancelado", [1, 2]], ["resultado", [3]]]);
  assert.deepEqual(m.mudancasDosItens(null, { 1: "x" }), []);
});

function falsos(respostas) {
  const urls = [];
  const leitor = { usadas: 0, async json(url) { urls.push(url); this.usadas++; const k = Object.keys(respostas).find((p) => url.includes(p)); return k ? respostas[k] : null; } };
  const rest = async () => ({ json: async () => respostas.chat || [] });
  return { leitor, rest, urls };
}
const COMPRA = { situacaoCompraNome: "Divulgada no PNCP", dataAberturaProposta: "2026-10-29T08:00:00", dataEncerramentoProposta: "2026-11-23T10:00:00",
  dataAtualizacaoGlobal: "2026-11-09T08:08:37", linkSistemaOrigem: "https://x/landing?compra=17908505901022025" };

test("primeira verificação grava o histórico sem alerta; a seguinte só alerta o novo e usa o cache", async () => {
  const agora = Date.parse("2026-11-19T12:00:00Z");
  const a = falsos({ "/historico": [ev(1, 1, "2026-11-09T08:08:37", { justificativa: "Ajustes" })], "/itens": [{ numeroItem: 1, situacaoCompraItemNome: "Em andamento" }], "/compras/2025/84": COMPRA,
    chat: [{ chave: "a".repeat(32), numero_item: 1, data_hora: "2026-11-19T09:00:00", texto: "Senhores, a sessão foi suspensa", tipo: "outro", gravado_em: "2026-11-19T12:00:00Z" }] });
  const r1 = await m.verificarProcesso({ numero_controle_pncp: NUM, retrato: {}, verificado_em: null }, { leitor: a.leitor, rest: a.rest, agora });
  assert.ok(r1.mudancas.length >= 2 && r1.mudancas.every((x) => x.alerta === false));
  assert.equal(r1.patch.id_compra, "17908505901022025");
  assert.equal(r1.patch.situacao, "Divulgada no PNCP");
  assert.equal(r1.mudancas.find((x) => x.tipo === "chat").fonte, "extensao");

  // Mesma atualização no PNCP e histórico lido há pouco: 1 requisição externa (a consulta) e nada novo.
  const b = falsos({ "/compras/2025/84": COMPRA });
  const r2 = await m.verificarProcesso({ numero_controle_pncp: NUM, retrato: r1.patch.retrato, verificado_em: r1.patch.verificado_em }, { leitor: b.leitor, rest: b.rest, agora: agora + 3600000 });
  assert.equal(b.urls.length, 1);
  assert.deepEqual(r2.mudancas, []);

  // Suspensa e prazo novo: alerta ligado.
  const c = falsos({ "/historico": [ev(1, 1, "2026-11-09T08:08:37", { justificativa: "Ajustes" }), ev(1, 1, "2026-11-19T14:00:00", { justificativa: "Suspensão para análise de impugnação" })],
    "/compras/2025/84": { ...COMPRA, situacaoCompraNome: "Suspensa", dataEncerramentoProposta: "2026-11-30T10:00:00", dataAtualizacaoGlobal: "2026-11-19T14:00:00" } });
  const r3 = await m.verificarProcesso({ numero_controle_pncp: NUM, retrato: r1.patch.retrato, verificado_em: r1.patch.verificado_em }, { leitor: c.leitor, rest: c.rest, agora: agora + 7200000 });
  const alertas = r3.mudancas.filter((x) => x.alerta).map((x) => x.tipo);
  // A retificação antiga volta na lista, mas o banco a ignora (on_conflict processo_id,chave já gravada na 1ª vez).
  assert.deepEqual(alertas.sort(), ["data", "impugnacao", "retificacao", "situacao"]);
  assert.ok(r1.mudancas.some((x) => x.chave === r3.mudancas.find((y) => y.tipo === "retificacao").chave));
});

test("sem número do PNCP: resolve pelo Compras.gov; sem resposta, espera um dia", async () => {
  const a = falsos({ dadosabertos: { resultado: [{ numeroControlePNCP: NUM }] }, "/compras/2025/84": COMPRA, "/historico": [], "/itens": [] });
  const r = await m.verificarProcesso({ id_compra: "17908505901022025", retrato: {} }, { leitor: a.leitor, rest: a.rest, agora: 0 });
  assert.equal(r.patch.numero_controle_pncp, NUM);
  const b = falsos({});
  const r2 = await m.verificarProcesso({ id_compra: "17908505901022025", retrato: {} }, { leitor: b.leitor, rest: b.rest, agora: 0 });
  assert.match(r2.patch.erro, /Sem número/);
  assert.equal(r2.patch.proximo_em, new Date(24 * 3600000).toISOString());
});

test("leitor espera a pausa entre requisições e trata 404 como vazio", async () => {
  let relogio = 0;
  const esperas = [];
  const leitor = m.criarLeitor({ fetchImpl: async () => ({ status: 404, ok: false }), esperar: async (ms) => { esperas.push(ms); relogio += ms; }, agora: () => relogio });
  assert.equal(await leitor.json("https://pncp.gov.br/a"), null);
  assert.equal(await leitor.json("https://pncp.gov.br/b"), null);
  assert.deepEqual(esperas, [1500]);
});

test("chat: citação do CNPJ da empresa vira aviso próprio (destinatário ou texto, com ou sem pontuação)", () => {
  const CNPJ = "11222333000181";
  const msgs = [
    { chave: "1".repeat(32), numero_item: 2, texto: "Senhor fornecedor, envie a proposta ajustada", fornecedor_chave: CNPJ },
    { chave: "2".repeat(32), numero_item: 0, texto: "Convoco a empresa 11.222.333/0001-81 para o anexo" },
    { chave: "3".repeat(32), numero_item: 0, texto: "Convoco a empresa 99.888.777/0001-66" },
  ];
  const r = m.mudancasDoChat(msgs, CNPJ);
  assert.deepEqual(r.map((x) => Boolean(x.detalhe.cita_cnpj)), [true, true, false]);
  assert.match(r[0].resumo, /citou a sua empresa \(CNPJ 11\.222\.333\/0001-81\) no chat \(item 2\)/);
  assert.equal(m.mudancasDoChat(msgs, null).some((x) => x.detalhe.cita_cnpj), false);
  assert.equal(m.citaCnpj({ texto: "x" }, "123"), false);
});

test("alerta: itens escolhidos filtram, citação sempre avisa, primeira verificação não avisa", () => {
  assert.equal(m.comAlerta({ tipo: "chat", detalhe: { item: 5 } }, false, [1, 3]), false);
  assert.equal(m.comAlerta({ tipo: "chat", detalhe: { item: 3 } }, false, [1, 3]), true);
  assert.equal(m.comAlerta({ tipo: "chat", detalhe: { item: null } }, false, [1, 3]), true); // mensagem geral
  assert.equal(m.comAlerta({ tipo: "item_alterado", detalhe: { itens: [4, 7] } }, false, [7]), true);
  assert.equal(m.comAlerta({ tipo: "item_alterado", detalhe: { itens: [4] } }, false, []), true);
  assert.equal(m.comAlerta({ tipo: "chat", detalhe: { item: 5, cita_cnpj: true } }, true, [1]), true);
  assert.equal(m.comAlerta({ tipo: "situacao", detalhe: {} }, true, []), false);
  assert.equal(m.comAlerta({ tipo: "outro", detalhe: {} }, false, []), false);
});

test("data da sessão trocada à mão e mais tarde que a do PNCP não é sobrescrita", () => {
  const pncpVelho = "2026-11-27T12:00:00.000Z", manual = "2026-12-03T18:00:00+00:00";
  const antes = { encerramento: pncpVelho };
  // Editada à mão (difere do último PNCP) e mais tarde: fica.
  assert.equal(m.encerramentoAGravar({ encerramento_propostas: manual }, antes, { encerramento: pncpVelho }), manual);
  // Igual ao último PNCP (não foi mexida): o PNCP novo vale, inclusive antecipação.
  assert.equal(m.encerramentoAGravar({ encerramento_propostas: "2026-11-27T12:00:00+00:00" }, antes, { encerramento: "2026-11-25T12:00:00.000Z" }), "2026-11-25T12:00:00.000Z");
  // Editada à mão, mas o PNCP passou a trazer data ainda mais tarde: o PNCP vale.
  assert.equal(m.encerramentoAGravar({ encerramento_propostas: manual }, antes, { encerramento: "2026-12-10T12:00:00.000Z" }), "2026-12-10T12:00:00.000Z");
  // Primeira leitura, sem data no monitor: PNCP.
  assert.equal(m.encerramentoAGravar({}, undefined, { encerramento: pncpVelho }), pncpVelho);
  // PNCP sem data: a manual fica.
  assert.equal(m.encerramentoAGravar({ encerramento_propostas: manual }, antes, { encerramento: null }), manual);
});

test("comAlerta: mensagem do pregoeiro (extensão) avisa mesmo de item fora dos escolhidos; a do sistema segue o filtro", () => {
  const [pregoeiro, sistema] = m.mudancasDoChat([
    { chave: "a".repeat(32), numero_item: 7, autor: "Pregoeiro", texto: "Item 7: envie o anexo" },
    { chave: "b".repeat(32), numero_item: 7, autor: "Sistema", texto: "Item 7 encerrado" }]);
  assert.equal(pregoeiro.detalhe.autor, "Pregoeiro");
  assert.equal(m.comAlerta(pregoeiro, false, [1, 2]), true);
  assert.equal(m.comAlerta(sistema, false, [1, 2]), false);
  assert.equal(m.comAlerta(pregoeiro, true, [1, 2]), false, "1ª verificação: histórico sem alerta");
});

test("semAvisoRepetido: mensagem que a extensão já avisou na hora entra sem alerta; o resto fica igual; falha na leitura não trava", async () => {
  const linhas = [
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T14:00:40.000Z", resumo: 'Mensagem no chat do pregão (item 3): "Envie a proposta ajustada em 2 horas"' },
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T14:00:00.000Z", resumo: 'Mensagem no chat do pregão: "Outra mensagem"' },
    { processo_id: "p2", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T14:00:00.000Z", resumo: 'Mensagem no chat do pregão: "Envie a proposta ajustada em 2 horas"' }, // outro processo
    { processo_id: "p1", tipo: "status", alerta: true, resumo: "Situação mudou" },
    // "Boa tarde" avisado na hora não cala a mensagem maior que começa igual, no mesmo minuto.
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T14:05:10.000Z", resumo: 'Mensagem no chat do pregão: "Boa tarde, convoco a empresa X para enviar a proposta"' },
    // Mesma frase repetida 1 h depois é outra mensagem.
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T15:00:00.000Z", resumo: 'Mensagem no chat do pregão: "Envie a proposta ajustada em 2 horas"' },
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: null, resumo: 'Mensagem no chat do pregão: "Boa tarde"' }, // sem hora: não cala
    { processo_id: "p1", tipo: "chat", alerta: true, ocorrido_em: "2026-12-07T14:06:00.000Z", resumo: `Mensagem no chat do pregão: "${"z".repeat(200)}…"` }, // texto longo: começo igual
  ];
  const consultas = [];
  const rest = async (c) => { consultas.push(c); return { json: async () => [
    { processo_id: "p1", ocorrido_em: "2026-12-07T14:00:00.000Z", resumo: 'Pregoeiro no chat: "Envie a proposta ajustada em 2 horas"' },
    { processo_id: "p1", ocorrido_em: "2026-12-07T14:05:00.000Z", resumo: 'Pregoeiro no chat: "Boa tarde"' },
    { processo_id: "p1", ocorrido_em: "2026-12-07T14:06:30.000Z", resumo: `Pregoeiro no chat: "${"z".repeat(500)}"` },
  ] }; };
  const r = await m.semAvisoRepetido(linhas, rest, Date.parse("2026-12-07T15:00:00Z"));
  assert.deepEqual(r.map((l) => l.alerta), [false, true, true, true, true, true, true, false]);
  assert.match(consultas[0], /processo_id=in\.\(p1,p2\)&tipo=eq\.chat&detalhe->>na_hora=eq\.true/);
  assert.match(consultas[0], /select=processo_id,resumo,ocorrido_em/);
  assert.equal(linhas[0].alerta, true, "não altera a linha recebida");
  assert.deepEqual(await m.semAvisoRepetido(linhas, async () => { throw new Error("fora do ar"); }), linhas);
  assert.equal(consultas.length, 1);
  assert.deepEqual(await m.semAvisoRepetido([linhas[3]], rest), [linhas[3]]);
  assert.equal(consultas.length, 1, "sem chat com alerta não consulta o banco");
});

test("encerramentoDoVigia: cada situação que encerra, com o motivo", () => {
  const e = m.encerramentoDoVigia;
  assert.deepEqual(e("Revogada", { 1: "Em Andamento" }), { motivo: "licitação revogada" });
  assert.deepEqual(e("Anulada", {}), { motivo: "licitação anulada" });
  assert.deepEqual(e("Homologada", null), { motivo: "licitação homologada" });
  assert.deepEqual(e("Deserta", null), { motivo: "licitação deserta" });
  assert.deepEqual(e("Fracassada", null), { motivo: "licitação fracassada" });
  assert.deepEqual(e("Divulgada no PNCP", { 1: "Homologado", 2: "Homologado" }), { motivo: "licitação homologada" });
  assert.deepEqual(e("Divulgada no PNCP", { 1: "Deserto" }), { motivo: "licitação deserta" });
  assert.deepEqual(e("Divulgada no PNCP", { 1: "Fracassado", 2: "Fracassado" }), { motivo: "licitação fracassada" });
  assert.deepEqual(e("Divulgada no PNCP", { 1: "Anulado/Revogado/Cancelado" }), { motivo: "itens cancelados pelo órgão" });
  assert.deepEqual(e("Divulgada no PNCP", { 1: "Homologado", 2: "Homologado", 3: "Deserto" }),
    { motivo: "todos os itens encerrados (2 homologados, 1 deserto)" });
});

test("encerramentoDoVigia: continua vigiando (suspensa, em andamento, item sem resultado, sem itens)", () => {
  const e = m.encerramentoDoVigia;
  assert.equal(e("Divulgada no PNCP", { 1: "Em Andamento" }), null);
  assert.equal(e("Suspensa", { 1: "Em Andamento" }), null);
  assert.equal(e("Divulgada no PNCP", { 1: "Homologado", 2: "Em Andamento" }), null, "1 item ainda em disputa");
  assert.equal(e("Divulgada no PNCP", {}), null);
  assert.equal(e(null, undefined), null);
  assert.equal(e("Divulgada no PNCP", { 1: "" }), null);
});

test("verificarProcesso carimba o fim do vigia 1 vez só, e só com a coluna (SQL aplicado)", async () => {
  const agora = Date.parse("2026-12-20T12:00:00Z");
  const respostas = { "/historico": [], "/itens": [{ numeroItem: 1, situacaoCompraItemNome: "Homologado" }], "/compras/2025/84": { ...COMPRA, situacaoCompraNome: "Revogada" } };
  const base = { numero_controle_pncp: NUM, retrato: {}, verificado_em: null };
  const a = falsos(respostas);
  const r1 = await m.verificarProcesso({ ...base, chat_encerrado_em: null }, { leitor: a.leitor, rest: a.rest, agora });
  assert.equal(r1.patch.chat_encerrado_motivo, "licitação revogada");
  assert.equal(r1.patch.chat_encerrado_em, new Date(agora).toISOString());
  // Já carimbado: não carimba de novo (o e-mail-resumo não repete).
  const b = falsos(respostas);
  const r2 = await m.verificarProcesso({ ...base, chat_encerrado_em: "2026-12-19T12:00:00Z" }, { leitor: b.leitor, rest: b.rest, agora });
  assert.ok(!("chat_encerrado_em" in r2.patch) && !("chat_encerrado_motivo" in r2.patch));
  // Sem a coluna (linha lida sem chat_encerrado_em): não manda campo que o banco recusaria.
  const c = falsos(respostas);
  const r3 = await m.verificarProcesso(base, { leitor: c.leitor, rest: c.rest, agora });
  assert.ok(!("chat_encerrado_em" in r3.patch));
  // Em andamento: não carimba.
  const d = falsos({ ...respostas, "/itens": [{ numeroItem: 1, situacaoCompraItemNome: "Em Andamento" }], "/compras/2025/84": COMPRA });
  const r4 = await m.verificarProcesso({ ...base, chat_encerrado_em: null }, { leitor: d.leitor, rest: d.rest, agora });
  assert.ok(!("chat_encerrado_em" in r4.patch));
});

test("encerramentoDoVigia: itens lidos até o teto de páginas não encerram (pode faltar item)", () => {
  assert.equal(m.encerramentoDoVigia("Divulgada no PNCP", { 1: "Homologado" }, false), null);
  assert.deepEqual(m.encerramentoDoVigia("Revogada", { 1: "Em Andamento" }, false), { motivo: "licitação revogada" }, "a situação da compra vale");
});

test("verificarProcesso: última página de itens cheia não encerra; licitação que reabre tem o carimbo limpo", async () => {
  const agora = Date.parse("2026-12-20T12:00:00Z");
  const cheia = Array.from({ length: 500 }, (_, i) => ({ numeroItem: i + 1, situacaoCompraItemNome: "Homologado" }));
  const leitor = { usadas: 0, async json(url) { return url.includes("/itens") ? cheia : url.includes("/historico") ? [] : COMPRA; } };
  const rest = async () => ({ json: async () => [] });
  const r1 = await m.verificarProcesso({ numero_controle_pncp: NUM, retrato: {}, verificado_em: null, chat_encerrado_em: null }, { leitor, rest, agora });
  assert.equal(r1.patch.retrato.itens_completos, false);
  assert.ok(!("chat_encerrado_em" in r1.patch));
  // Encerrada antes, agora em andamento (reaberta): limpa data, motivo e o "avisado".
  const a = falsos({ "/historico": [], "/itens": [{ numeroItem: 1, situacaoCompraItemNome: "Em Andamento" }], "/compras/2025/84": COMPRA });
  const r2 = await m.verificarProcesso({ numero_controle_pncp: NUM, retrato: {}, verificado_em: null, chat_encerrado_em: "2026-12-19T12:00:00Z" },
    { leitor: a.leitor, rest: a.rest, agora });
  assert.deepEqual([r2.patch.chat_encerrado_em, r2.patch.chat_encerrado_motivo, r2.patch.chat_encerrado_avisado_em], [null, null, null]);
});

test("rodar: sem a coluna chat_encerrado_em (SQL não aplicado) relê a fila sem ela e não manda o carimbo", async () => {
  const chamadas = [];
  const rest = async (caminho, op = {}) => {
    chamadas.push({ caminho, op });
    if (caminho.startsWith("operacao_monitor_processos?proximo_em") && caminho.includes("chat_encerrado_em")) throw new Error("HTTP 400: column does not exist");
    const corpo = caminho.startsWith("operacao_processos?status") ? [{ id: "p1", organizacao_id: "o1", empresa_id: "e1", origem_externa_id: NUM }]
      : caminho.startsWith("operacao_monitor_processos?proximo_em") ? [{ processo_id: "p1", organizacao_id: "o1", empresa_id: "e1", numero_controle_pncp: NUM, retrato: {}, verificado_em: null }]
        : caminho.startsWith("operacao_processos?id=in.") ? [{ id: "p1", operacao_empresas: { cnpj: null } }] : [];
    return { json: async () => corpo };
  };
  const leitor = { usadas: 0, async json(url) { return url.includes("/itens") ? [{ numeroItem: 1, situacaoCompraItemNome: "Homologado" }] : url.includes("/historico") ? [] : { ...COMPRA, situacaoCompraNome: "Revogada" }; } };
  const c = await m.rodar({ rest, leitor, agora: () => Date.parse("2026-12-20T12:00:00Z") });
  assert.equal(c.verificados, 1);
  const patch = chamadas.find((x) => x.op.method === "PATCH" && x.caminho.startsWith("operacao_monitor_processos?processo_id=eq.p1"));
  assert.ok(patch && !/chat_encerrado/.test(patch.op.body));
});
