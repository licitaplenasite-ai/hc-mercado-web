// Testes do robô de chat na nuvem do Compras RJ (scripts/chat_portais_rj.js). Sem rede: trecho real salvo em 03/12/2026.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { linkRj, lerChatRj, rodarRj, conferirRobots, usuariosRj } = require("./chat_portais_rj");

const HTML = fs.readFileSync(path.join(__dirname, "fixtures/chat_portais/compras-rj-37600-historico.html"), "utf8");
const LINK = "https://www.compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=37600";

test("linkRj: só a página pública do processo, normalizada para idLic", () => {
  assert.equal(linkRj(`${LINK}&x=1#h`), LINK);
  assert.equal(linkRj("https://compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=37600"), LINK);
  for (const ruim of ["https://www.compras.rj.gov.br.evil.com/EditaisLicitacoes/detalhar.action?idLic=1", "https://www.compras.rj.gov.br/EditaisLicitacoes/loginEdital.action?idLic=1",
    "https://www.compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=abc", "https://u:p@www.compras.rj.gov.br/EditaisLicitacoes/detalhar.action?idLic=1", "", null]) {
    assert.equal(linkRj(ruim), null, String(ruim));
  }
});

test("lerChatRj: histórico real, entidades decodificadas 2x, lances do Sistema fora, equipe de apoio como comissão", () => {
  const { mensagens } = lerChatRj(HTML);
  assert.deepEqual(mensagens[0], { autor: "Sistema", data_hora: "2026-10-16T10:00:05", texto: "Abertura da Sessão realizada." });
  assert.equal(mensagens.some((m) => /^Lance registrado/.test(m.texto)), false);
  assert.equal(mensagens.find((m) => m.data_hora === "2026-10-16T10:01:53").texto.startsWith("Está aberta a sessão do processo eletrônico"), true);
  assert.equal(mensagens.find((m) => m.data_hora === "2026-10-16T10:01:46").autor, "Comissão (Equipe de Apoio)");
  assert.equal(mensagens.filter((m) => m.autor === "Agente de Contratação").length, 6);
  assert.ok(mensagens.some((m) => m.autor === "ALFA DISTRIBUIDORA LTDA")); // licitante é lido; quem descarta é mudancasDoPortal
  assert.equal(lerChatRj("<html>manutenção</html>"), null);
  // CPF no texto ou na razão social de MEI não chega ao banco.
  const cpf = lerChatRj('<div id="modalHistorico"><table><tr><td>16/10/2026 10:00:05 - FULANA 970.481.432-15 : CPF 12345678909 ok</td></tr></table>').mensagens[0];
  assert.equal(cpf.autor, "FULANA ***.***.***-**");
  assert.equal(cpf.texto, "CPF ***.***.***-** ok");
});

test("conferirRobots: 404 libera; Disallow do caminho bloqueia", async () => {
  await conferirRobots(async () => { throw new Error("www.compras.rj.gov.br HTTP 404"); });
  await assert.rejects(conferirRobots(async () => "User-agent: *\nDisallow: /EditaisLicitacoes/"), /passou a proibir/);
  await assert.rejects(conferirRobots(async () => { throw new Error("HTTP 503"); }), /não consegui ler/);
});

function restFalso(procs) {
  const chamadas = [];
  const vistas = new Set();
  const rest = async (caminho, opcoes = {}) => {
    chamadas.push({ caminho, opcoes });
    if (caminho.startsWith("operacao_processos")) return { json: async () => procs };
    const corpo = JSON.parse(opcoes.body);
    const novas = corpo.filter((l) => !vistas.has(`${l.processo_id}|${l.chave}`));
    novas.forEach((l) => vistas.add(`${l.processo_id}|${l.chave}`));
    return { json: async () => novas.map((l) => ({ alerta: l.alerta })) };
  };
  return { rest, chamadas };
}
const proc = (id, extra = {}) => ({ id, organizacao_id: "o1", empresa_id: `e${id}`, url_origem: LINK, criado_por: `u${id}`,
  operacao_empresas: { cnpj: "11.222.333/0001-81", razao_social: "BETA REPRESENTACOES LTDA" }, ...extra });

test("rodarRj: 1 leitura para 2 clientes no mesmo processo; só órgão gravado; mensagem nova alerta e relida não", async () => {
  const { rest, chamadas } = restFalso([proc(1), proc(2), proc(3, { url_origem: "https://outro.site/x" })]);
  const lidos = [];
  const agora = () => Date.parse("2026-10-21T16:20:00-03:00"); // logo depois da convocação das 16:08
  const ler = async (u) => { lidos.push(u); return HTML; };
  const c = await rodarRj({ rest, ler, agora });
  assert.deepEqual(lidos, [LINK]);
  assert.equal(c.links, 1);
  const linhas = JSON.parse(chamadas.find((x) => x.caminho.startsWith("operacao_monitor_mudancas")).opcoes.body);
  assert.equal(linhas.some((l) => /ALFA|BETA REPRESENTACOES LTDA :/.test(l.detalhe.autor)), false);
  assert.ok(linhas.every((l) => l.fonte === "portal" && l.tipo === "chat"));
  // Recentes (até 30 min): convocação 16:08 e "Sistema" classificado 16:14 (não muda o rumo) -> só as que importam alertam.
  const alertas = linhas.filter((l) => l.alerta && l.processo_id === 1);
  assert.ok(alertas.some((l) => /convocamos a segunda colocada/i.test(l.resumo)));
  assert.ok(alertas.every((l) => !/Classificado para o Item/.test(l.resumo)));
  assert.equal(c.novas, linhas.filter((l) => l.alerta).length);
  const de_novo = await rodarRj({ rest, ler, agora });
  assert.equal(de_novo.novas, 0);
});

test("rodarRj: pregão com sessão do CRM há mais de 15 dias sai da leitura (não fica lido para sempre)", async () => {
  const { rest, chamadas } = restFalso([]);
  await rodarRj({ rest, ler: async () => assert.fail("sem processo não lê"), agora: () => Date.parse("2026-12-28T12:00:00Z") });
  assert.match(decodeURIComponent(chamadas[0].caminho), /&or=\(data_sessao\.is\.null,data_sessao\.gte\.2026-12-13T12:00:00\.000Z\)/);
});

test("rodarRj: página sem histórico conta falha e não grava", async () => {
  const { rest, chamadas } = restFalso([proc(1)]);
  const c = await rodarRj({ rest, ler: async () => "<html>fora do ar</html>" });
  assert.equal(c.falhas, 1);
  assert.equal(chamadas.some((x) => x.caminho.startsWith("operacao_monitor_mudancas")), false);
});

test("usuariosRj: o \"parei\" do Compras RJ vai só a quem acompanha pregão RJ (sem repetir, sem link de outro portal)", async () => {
  const { rest } = restFalso([proc(1), proc(2, { criado_por: "u1" }), proc(3, { url_origem: "https://outro.site/x" }), proc(4, { criado_por: null })]);
  assert.deepEqual(await usuariosRj(rest), ["u1"]);
});
