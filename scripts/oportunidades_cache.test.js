/* global setImmediate */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
function extrairFuncao(nome) {
  const inicio = html.search(new RegExp(`  (?:async )?function ${nome}\\(`));
  assert.ok(inicio >= 0, `Função ${nome} deve existir`);
  return html.slice(inicio, html.indexOf("\n  }", inicio) + 4);
}
const registro = (id) => ({ numeroControlePNCP: id, uf: "AM", objeto: "material de expediente" });

function criarContexto({ palavras = "expediente", armazenado = {} } = {}) {
  const armazenamento = new Map(Object.entries(armazenado));
  const elementos = new Map();
  const renderizacoes = [];
  const consultas = [];
  const elemento = (id) => {
    if (!elementos.has(id)) {
      elementos.set(id, { id, value: "", innerHTML: "", disabled: false, textContent: "", hidden: false, style: {},
        before(novo) { elementos.set(novo.id, novo); } });
    }
    return elementos.get(id);
  };
  elemento("op-palavras").value = palavras;
  const contexto = vm.createContext({
    // "Carregar mais" (02/12): páginas por palavra e botão ficam fora de buscarOportunidades.
    opPaginasPorTermo: 4, OP_PAGINAS_MAX: 20, botaoCarregarMais() {},
    OP_RESULTADO_CHAVE: "hc_oportunidades_resultado",
    OP_RESULTADO_JANELA_MS: 10 * 60 * 1000,
    opBuscaSeq: 0,
    opJaBuscado: false,
    JSON, Date, Number, Array, String,
    localStorage: { getItem: (k) => armazenamento.get(k) ?? null, setItem: (k, v) => armazenamento.set(k, String(v)) },
    document: {
      getElementById: (id) => (elementos.has(id) || id !== "op-resultado-nota" ? elemento(id) : null),
      createElement: () => ({ style: {} }),
    },
    ufsDoSelect: () => ["AM"],
    lerRaio: async () => null,
    BA: { textoExcluido: () => false, dentroDoRaio: () => true },
    normalizarUfs: (ufs) => ufs,
    ufEstaSelecionada: () => true,
    classificarEsfera: () => "",
    idOportunidade: (r) => r.numeroControlePNCP,
    escapeHtml: String,
    carregarOportunidadesSupabase: async () => null,
    mesclarComCacheRobo: (lista) => lista,
    // Auditoria 27/12: prazo de propostas e duplicado entre fontes têm testes próprios (painel_filtros_busca.test.js).
    recebendoProposta: () => true,
    semDuplicadoEntreFontes: (lista) => lista,
    buscarExtrasSistemaS: async () => [],
    renderizarPainelBoletim: (_alvo, resultados) => renderizacoes.push(resultados.map((r) => r.numeroControlePNCP)),
    buscarOportunidadesAbertas: (ufs, lista) => new Promise((resolve) => consultas.push({ palavras: lista.join(","), resolve })),
    // Busca v2 (busca-extra.js) sem filtros extras: não muda a lista.
    filtroExtraDaTela: () => ({}),
    window: { BuscaExtra: { filtrarExtra: (lista) => lista, dataDoPeriodo: (r) => r.publicacao } },
  });
  vm.runInContext("let empresaOperacionalId = null, opEmpresaDoFormulario = null;", contexto); // filtro por empresa (27/12): sem empresa, chave antiga
  for (const nome of ["empresaDoFiltroOportunidades", "chaveFiltroOportunidades", "salvarFiltroOportunidades", "lerResultadoOportunidades", "salvarResultadoOportunidades", "definirNotaResultadoOportunidades", "avisoPncpGuardado", "buscarOportunidades"]) {
    vm.runInContext(extrairFuncao(nome), contexto);
  }
  const nota = () => elementos.get("op-resultado-nota")?.textContent || "";
  return { contexto, armazenamento, elemento, renderizacoes, consultas, nota };
}

// Grava um resultado anterior com a mesma chave de filtro que a busca vai calcular.
function comResultadoSalvo(idadeMs, ids) {
  const ambiente = criarContexto();
  const chaveFiltro = JSON.stringify(ambiente.contexto.salvarFiltroOportunidades(["AM"], "", "", "", "expediente", "", { excluir: "", regiao: "", raio: null, esfera: "", valorMin: "", valorMax: "", codigo: "", orgaoTexto: "" }));
  return criarContexto({ armazenado: { hc_oportunidades_resultado: JSON.stringify({ chaveFiltro, salvoEm: Date.now() - idadeMs, resultados: ids.map(registro), aviso: "" }) } });
}
const tique = () => new Promise((resolve) => setImmediate(resolve));

test("primeira busca mostra loading, busca ao vivo e guarda o resultado", async () => {
  const x = criarContexto();
  const busca = x.contexto.buscarOportunidades();
  assert.match(x.elemento("op-resultado").innerHTML, /Buscando licitações no PNCP/);
  await tique();
  x.consultas[0].resolve({ encontrados: [registro("A")], falhaConexao: false });
  await busca;
  assert.deepEqual(x.renderizacoes, [["A"]]);
  assert.equal(JSON.parse(x.armazenamento.get("hc_oportunidades_resultado")).resultados.length, 1);
});

test("PNCP fora do ar e servidor devolveu o guardado: a lista sai sem aviso técnico", async () => {
  const x = criarContexto();
  const busca = x.contexto.buscarOportunidades();
  await tique();
  x.consultas[0].resolve({ encontrados: [registro("A")], falhaConexao: false, guardadoEm: "2026-11-20T15:30:00Z" });
  await busca;
  assert.equal(JSON.parse(x.armazenamento.get("hc_oportunidades_resultado")).aviso, "");
});

test("reabrir com o mesmo filtro dentro da janela mostra o salvo sem consultar o PNCP", async () => {
  const x = comResultadoSalvo(60 * 1000, ["A", "B"]);
  await x.contexto.buscarOportunidades({ restauracao: true });
  assert.deepEqual(x.renderizacoes, [["A", "B"]]);
  assert.equal(x.consultas.length, 0);
  assert.doesNotMatch(x.elemento("op-resultado").innerHTML, /Buscando/);
});

test("fora da janela mostra o salvo na hora e atualiza em segundo plano só se houver novidade", async () => {
  const x = comResultadoSalvo(20 * 60 * 1000, ["A"]);
  const busca = x.contexto.buscarOportunidades({ restauracao: true });
  assert.deepEqual(x.renderizacoes, [["A"]]);
  assert.doesNotMatch(x.elemento("op-resultado").innerHTML, /Buscando/);
  assert.match(x.nota(), /conferindo novidades/);
  await tique();
  x.consultas[0].resolve({ encontrados: [registro("A"), registro("N")], falhaConexao: false });
  await busca;
  assert.deepEqual(x.renderizacoes, [["A"], ["A", "N"]]);
  assert.match(x.nota(), /Atualizado com o PNCP/);

  const semNovidade = comResultadoSalvo(20 * 60 * 1000, ["A"]);
  const outra = semNovidade.contexto.buscarOportunidades({ restauracao: true });
  await tique();
  semNovidade.consultas[0].resolve({ encontrados: [registro("A")], falhaConexao: false });
  await outra;
  assert.deepEqual(semNovidade.renderizacoes, [["A"]]);
  assert.match(semNovidade.nota(), /nenhuma novidade/);
});

test("PNCP parcial ou fora do ar não substitui a lista salva", async () => {
  const x = comResultadoSalvo(20 * 60 * 1000, ["A", "B"]);
  const salvo = x.armazenamento.get("hc_oportunidades_resultado");
  const busca = x.contexto.buscarOportunidades({ restauracao: true });
  await tique();
  x.consultas[0].resolve({ encontrados: [], falhaConexao: true });
  await busca;
  assert.deepEqual(x.renderizacoes, [["A", "B"]]);
  assert.equal(x.armazenamento.get("hc_oportunidades_resultado"), salvo);
  assert.doesNotMatch(x.nota(), /não respondeu|PNCP/);
});

test("filtro diferente mostra loading e resposta atrasada da busca anterior é descartada", async () => {
  const x = comResultadoSalvo(20 * 60 * 1000, ["A"]);
  const primeira = x.contexto.buscarOportunidades({ restauracao: true });
  x.elemento("op-palavras").value = "limpeza";
  const segunda = x.contexto.buscarOportunidades();
  assert.match(x.elemento("op-resultado").innerHTML, /Buscando licitações no PNCP/);
  await tique();
  x.consultas[1].resolve({ encontrados: [registro("L")], falhaConexao: false });
  await segunda;
  x.consultas[0].resolve({ encontrados: [registro("VELHO")], falhaConexao: false });
  await primeira;
  assert.deepEqual(x.renderizacoes, [["A"], ["L"]]);
});

test("troca de empresa durante o raio: a busca velha não salva o filtro em nenhuma empresa nem consulta o PNCP", async () => {
  const x = criarContexto();
  let soltarRaio;
  x.contexto.window.__clienteIdAtual = "u1";
  x.contexto.lerRaio = () => new Promise((resolve) => { soltarRaio = resolve; });
  x.elemento("op-raio-km").value = "100";
  vm.runInContext('empresaOperacionalId = "hcm"; opEmpresaDoFormulario = "hcm";', x.contexto);
  const busca = x.contexto.buscarOportunidades();
  vm.runInContext('empresaOperacionalId = "haiku"; opEmpresaDoFormulario = "haiku";', x.contexto); // o handler de lp:empresa-ativa
  soltarRaio(null);
  await busca;
  assert.deepEqual([...x.armazenamento.keys()].filter((k) => k.startsWith("hc_oportunidades_filtro")), []);
  assert.equal(x.consultas.length, 0);
});

test("busca normal salva o filtro na empresa dona do formulário", async () => {
  const x = criarContexto();
  x.contexto.window.__clienteIdAtual = "u1";
  vm.runInContext('empresaOperacionalId = "hcm"; opEmpresaDoFormulario = "hcm";', x.contexto);
  const busca = x.contexto.buscarOportunidades();
  await tique();
  x.consultas[0].resolve({ encontrados: [registro("A")], falhaConexao: false });
  await busca;
  assert.equal(JSON.parse(x.armazenamento.get("hc_oportunidades_filtro:u1:hcm")).palavrasRaw, "expediente");
});
