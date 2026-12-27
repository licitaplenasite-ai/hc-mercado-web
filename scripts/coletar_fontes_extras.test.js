const test = require("node:test");
const assert = require("node:assert/strict");
const { coletarFonte, chaveComparacao, ordemDaRodada, rodarFontes } = require("./coletar_fontes_extras");

const ORGAO = { nome: "ÓRGÃO TESTE", cnpj: "13659617000165", uf: "AM", municipio: "Manaus" };
const diasAtras = (n) => new Date(Date.now() - 3 * 3600000 - n * 86400000).toISOString().slice(0, 10);
const item = (idExterno, extra = {}) => ({ idExterno, aberto: true, objeto: `Objeto ${idExterno}`, modalidade: "Pregão", numero: idExterno.split("-")[1]?.split("/")[0], ano: 2026,
  publicacao: `${diasAtras(2)}T10:00:00`, encerramento: null, orgao: ORGAO, linkOficial: "https://oficial", linkEdital: "https://pdf", versao: "1", anexos: [], ...extra });

function adaptadorFalso(itens) {
  const detalhados = [];
  return { detalhados, FONTE: { id: "teste", portal: "Site teste", paginaOficial: "https://oficial" }, ORGAO,
    listar: async () => itens,
    detalhe: async (i) => { detalhados.push(i.idExterno); return { ...i, encerramento: "2099-12-01T09:00:00" }; } };
}

// Banco falso: devolve as linhas anteriores e as do PNCP, e anota upserts e DELETEs.
function bancoFalso({ anteriores = [], pncp = [] } = {}) {
  const chamadas = { upserts: [], deletes: [] };
  return { chamadas,
    restFetch: async (caminho, op = {}) => {
      if (op.method === "DELETE") { chamadas.deletes.push(decodeURIComponent(caminho)); return {}; }
      if (caminho.includes("numero_controle_pncp=like.")) {
        // Faixa na chave primária: sem ela a consulta varria a UF e dava statement timeout (10/12).
        assert.ok(caminho.includes("chave=gte.13659617000165&chave=lt.13659617000166"), caminho);
        return { json: async () => pncp };
      }
      return { json: async () => anteriores };
    },
    upsertEmLotes: async (tabela, linhas) => { chamadas.upserts.push(...linhas); return linhas.length; } };
}

test("chave de comparação junta a mesma modalidade, número e ano do PNCP", () => {
  assert.equal(chaveComparacao("Pregão - Presencial", "014", 2026), chaveComparacao("Pregão - Eletrônico", "14/2026", "2026"));
  assert.notEqual(chaveComparacao("Pregão", "14", 2026), chaveComparacao("Credenciamento", "14", 2026));
  assert.equal(chaveComparacao("Pregão", null, 2026), null);
});

test("só relê o PDF do processo com publicação nova; o resto vem do banco", async () => {
  const adaptador = adaptadorFalso([item("PP-001/2026"), item("PP-002/2026", { versao: "9" })]);
  const banco = bancoFalso({ anteriores: [
    { chave: "fonte:teste:PP-001/2026", dado: { versao: "1", encerramento: "2099-11-25T09:00:00", modalidadeNome: "Pregão - Presencial" } },
    { chave: "fonte:teste:PP-002/2026", dado: { versao: "8", encerramento: null } },
  ] });
  const r = await coletarFonte(adaptador, { banco, simular: false, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(adaptador.detalhados, ["PP-002/2026"]);
  assert.equal(r.pdfsLidos, 1);
  const p1 = banco.chamadas.upserts.find((l) => l.chave === "fonte:teste:PP-001/2026");
  assert.deepEqual([p1.encerramento, p1.dado.modalidadeNome], ["2099-11-25", "Pregão - Presencial"]);
  assert.ok(banco.chamadas.deletes.some((d) => d.includes("chave=like.fonte:teste:*&publicacao=lt.2026-07-28")), "retenção só desta fonte");
});

test("processo que apareceu no PNCP e processo encerrado saem da tabela", async () => {
  const adaptador = adaptadorFalso([item("PP-014/2026"), item("PP-015/2026"), item("PP-016/2026", { aberto: false })]);
  const banco = bancoFalso({
    anteriores: [{ chave: "fonte:teste:PP-014/2026", dado: { versao: "1" } }, { chave: "fonte:teste:PP-016/2026", dado: { versao: "1" } }],
    pncp: [{ dado: { modalidadeNome: "Pregão - Eletrônico", numeroCompra: "14", anoCompra: 2026 } }],
  });
  const r = await coletarFonte(adaptador, { banco, simular: false, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(banco.chamadas.upserts.map((l) => l.chave), ["fonte:teste:PP-015/2026"]);
  const apagadas = banco.chamadas.deletes.find((d) => d.includes("chave=in."));
  assert.ok(apagadas.includes('"fonte:teste:PP-014/2026"') && apagadas.includes('"fonte:teste:PP-016/2026"'));
  assert.equal(r.encerradasOuNoPncp, 2);
});

test("SIMULAR não toca no banco e devolve as linhas para imprimir", async () => {
  const adaptador = adaptadorFalso([item("PP-001/2026")]);
  const r = await coletarFonte(adaptador, { banco: null, simular: true, desdeIso: "2026-07-28", cliente: {} });
  assert.equal(r.linhas.length, 1);
  assert.equal(r.linhas[0].dado.fonte, "Portal do órgão, fora do PNCP");
});

test("falha ao ler um PDF não derruba a fonte", async () => {
  const adaptador = { ...adaptadorFalso([item("PP-001/2026")]), detalhe: async () => { throw new Error("PDF quebrado"); } };
  const r = await coletarFonte(adaptador, { banco: null, simular: true, desdeIso: "2026-07-28", cliente: {} });
  assert.equal(r.linhas.length, 1);
  assert.equal(r.linhas[0].encerramento, null);
});

test("prazo vencido sai da tabela, mesmo com o portal ainda dizendo aberto", async () => {
  const adaptador = adaptadorFalso([item("PP-020/2026", { encerramento: "2020-01-10T09:00:00" }), item("PP-021/2026")]);
  const banco = bancoFalso({ anteriores: [{ chave: "fonte:teste:PP-020/2026", dado: { versao: "1" } }] });
  await coletarFonte(adaptador, { banco, simular: false, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(banco.chamadas.upserts.map((l) => l.chave), ["fonte:teste:PP-021/2026"]);
  assert.ok(banco.chamadas.deletes.some((d) => d.includes('"fonte:teste:PP-020/2026"')));
  assert.ok(banco.chamadas.deletes.some((d) => /chave=like\.fonte:teste:\*&encerramento=lt\.\d{4}-\d{2}-\d{2}$/.test(d)), "poda por prazo só desta fonte");
});

test("sem prazo: aberto só até 30 dias da publicação; sem prazo nem data depois do detalhe não entra", async () => {
  const semDetalhe = { ...adaptadorFalso([]), detalhe: async (i) => i };
  semDetalhe.listar = async () => [
    item("PP-040/2026", { publicacao: `${diasAtras(10)}T10:00:00` }),
    item("PP-041/2026", { publicacao: `${diasAtras(31)}T10:00:00` }),
    item("PP-042/2026", { publicacao: null }),
  ];
  const banco = bancoFalso();
  const r = await coletarFonte(semDetalhe, { banco, simular: false, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(banco.chamadas.upserts.map((l) => l.chave), ["fonte:teste:PP-040/2026"]);
  assert.deepEqual([r.abertas, r.semDataAinda], [1, 1], "o de 31 dias nem passa do filtro (nunca foi gravado)");
  assert.ok(banco.chamadas.deletes.some((d) => d.includes(`encerramento=is.null&publicacao=lt.${diasAtras(30)}`)), "poda dos sem prazo antigos");
});

test("sem vez de detalhe na rodada, o que já estava gravado segura as datas", async () => {
  const adaptador = adaptadorFalso([item("PP-050/2026", { versao: "2", publicacao: null })]);
  const banco = bancoFalso({ anteriores: [{ chave: "fonte:teste:PP-050/2026", dado: { versao: "1", publicacao: `${diasAtras(3)}T00:00:00`, encerramento: "2099-01-01T09:00:00" } }] });
  process.env.MAX_DETALHES = "0";
  delete require.cache[require.resolve("./coletar_fontes_extras")];
  const { coletarFonte: coletarSemDetalhe } = require("./coletar_fontes_extras");
  delete process.env.MAX_DETALHES;
  await coletarSemDetalhe(adaptador, { banco, simular: false, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(adaptador.detalhados, []);
  assert.deepEqual(banco.chamadas.upserts.map((l) => [l.chave, l.encerramento]), [["fonte:teste:PP-050/2026", "2099-01-01"]]);
});

test("linha da fonte: CPF mascarado (CNPJ não) e link só http(s)", async () => {
  const adaptador = adaptadorFalso([item("PP-030/2026", { objeto: "Contratação; pregoeiro CPF 123.456.789-09; órgão CNPJ 12345678000190",
    processo: "Proc. 98765432100", linkEdital: "javascript:alert(1)", linkOficial: null })]);
  adaptador.FONTE.paginaOficial = "ftp://x";
  const [linha] = (await coletarFonte(adaptador, { banco: null, simular: true, desdeIso: "2026-07-28", cliente: {} })).linhas;
  assert.equal(linha.dado.objeto, "Contratação; pregoeiro CPF ***.***.***-**; órgão CNPJ 12345678000190");
  assert.equal(linha.dado.processo, "Proc. ***.***.***-**");
  assert.equal(linha.dado.link, null);
});

test("fonte com cota: lê no máximo MAX_DETALHES do adaptador e para no aviso de cota", async () => {
  const lidos = [];
  const adaptador = { ...adaptadorFalso([1, 2, 3, 4].map((n) => item(`PP-06${n}/2026`))), MAX_DETALHES: 3,
    detalhe: async (i) => { lidos.push(i.idExterno); if (lidos.length === 2) throw Object.assign(new Error("cota"), { pararDetalhes: true }); return i; } };
  const r = await coletarFonte(adaptador, { banco: null, simular: true, desdeIso: "2026-07-28", cliente: {} });
  assert.deepEqual(lidos, ["PP-061/2026", "PP-062/2026"]);
  assert.equal(r.pdfsLidos, 2);
  assert.equal(r.linhas.length, 4, "sem detalhe fica com os dados da listagem");
});

test("sem tempo: fonte não é chamada, fica 'pulada' com as falhas de antes e vai primeiro na rodada seguinte", async () => {
  const anterior = { fontes: { aadc: { ok: false, falhasSeguidas: 2 }, bll: { ok: true, falhasSeguidas: 0 } } };
  const chamadas = [];
  let restante = 60000;
  const coletar = async (a) => { chamadas.push(a.FONTE.id); restante = 10000; return { publicadas: 3, abertas: 1 }; };
  const r = await rodarFontes(["faepi", "aadc", "bll"], { anterior, coletar, restanteMs: () => restante });
  assert.deepEqual(chamadas, ["faepi"]);
  assert.equal(r.falhas, 0);
  assert.deepEqual(r.fontes.aadc, { ok: false, falhasSeguidas: 2, pulada: "sem tempo" });
  assert.equal(r.fontes.bll.pulada, "sem tempo");
  assert.equal(r.fontes.faepi.ok, true);
  assert.deepEqual(ordemDaRodada(["faepi", "aadc", "bll"], r), ["aadc", "bll", "faepi"]);
  // Na rodada seguinte, com tempo, a pulada roda e perde a marca.
  const r2 = await rodarFontes(["faepi", "aadc"], { anterior: r, coletar: async () => ({ publicadas: 1, abertas: 0 }), restanteMs: () => 600000 });
  assert.equal(r2.fontes.aadc.pulada, undefined);
});

test("fonte com vazioNormal (SENAI CETIQT) sem publicação na janela não reprova o robô", async () => {
  const r = await rodarFontes(["cetiqt"], { anterior: { fontes: { cetiqt: { falhasSeguidas: 5 } } }, coletar: async () => ({ publicadas: 0, abertas: 0 }), restanteMs: () => 600000 });
  assert.equal(r.falhas, 0);
  assert.equal(r.fontes.cetiqt.ok, true);
});
