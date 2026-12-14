const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// Dono, 14/12: trocar de empresa ou mexer no filtro do Boletim deixava a tela "doida". Estes testes rodam o código
// real do painel.html (trechos extraídos, sem navegador) com Supabase e PNCP falsos e controlados.
const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
function extrairFuncao(nome) {
  const inicio = html.search(new RegExp(`  (?:async )?function ${nome}\\(`));
  assert.ok(inicio >= 0, `Função ${nome} deve existir`);
  return html.slice(inicio, html.indexOf("\n  }", inicio) + 4);
}
const blocoFila = html.slice(html.indexOf("  const PNCP_FILA_LIMITE"), html.indexOf("  async function fetchComTimeout("))
  + "\nglobalThis.filaPncp = filaPncp;\n";
assert.ok(blocoFila.includes("function naFilaPncp") && blocoFila.includes("function jsonPncpCompartilhado"));

const agora = "2026-09-11T16:00:00Z";
class DataFixa extends Date {
  constructor(...args) { super(...(args.length ? args : [agora])); }
  static now() { return Date.parse(agora); }
}
function adiado() {
  let resolver, rejeitar;
  const promessa = new Promise((ok, erro) => { resolver = ok; rejeitar = erro; });
  return { promessa, resolver, rejeitar };
}
const esperar = () => new Promise((ok) => setTimeout(ok, 0));
function registro(id) {
  return { numeroControlePNCP: id, objeto: "material", uf: "AM", publicacao: "2026-09-11T12:00:00Z" };
}

// Cada empresa tem um filtro; `filtroAtual` é o que lerFiltroBoletim devolve (o seletor "Filtro selecionado").
function criarBoletim() {
  const elementos = new Map();
  const renderizacoes = [];
  const bases = []; // pedidos à base do robô, na ordem: { ufs, adiado }
  const buscas = []; // pedidos ao vivo ao PNCP: { palavras, opcoes, adiado }
  const estado = { filtro: null, cache: null };
  const contexto = vm.createContext({
    Date: DataFixa,
    AbortController,
    console,
    BOL_FRESCOR_MS: 6 * 60 * 60 * 1000,
    BOL_REVALIDACAO_MS: 5 * 60 * 1000,
    bolAtualizacao: { emAndamento: false, ultimaLeitura: 0, tentativas: new Map() },
    bolGeracao: 0,
    bolCancelamento: null,
    bolChaveDaVisao: null,
    bolResultadosCompletos: [],
    bolJaGerado: false,
    window: {},
    document: { getElementById(id) {
      if (!elementos.has(id)) elementos.set(id, { addEventListener() {}, style: {} });
      return elementos.get(id);
    } },
    normalizarUfs: (ufs) => (Array.isArray(ufs) ? ufs : ufs ? [ufs] : []),
    lerFiltroBoletim: () => estado.filtro,
    chaveCacheBoletim: (filtro) => JSON.stringify([filtro.ufs, filtro.palavrasRaw]),
    buscarExtrasSistemaS: async () => [],
    ufEstaSelecionada: () => true,
    lerCacheResultadoBoletim: () => estado.cache,
    carregarBaseDoRoboParaBoletim: (ufs) => { const a = adiado(); bases.push({ ufs, adiado: a }); return a.promessa; },
    buscarOportunidadesAbertas: (_ufs, palavras, _paginas, opcoes) => { const a = adiado(); buscas.push({ palavras, opcoes, adiado: a }); return a.promessa; },
    mesclarComCacheRobo: (lista, registros) => [...lista, ...registros],
    resultadosDoRoboParaBoletim: (base) => (base && base.registros) || [],
    renderizarBoletimComCalendario: (lista, aviso) => renderizacoes.push({ ids: [...lista.map((r) => r.numeroControlePNCP)], aviso }),
    salvarCacheResultadoBoletim: () => {},
    complementarBoletimComSistemaS: () => {},
    precisaAtualizarBoletim: () => false,
    frescorBaseBoletim: () => "",
    textoUfs: (ufs) => ufs.join(", "),
    avisoPncpGuardado: () => "",
    escapeHtml: String,
    MS_DIA: 24 * 60 * 60 * 1000,
    bolVoltarAoDiaMaisRecente: () => {},
  });
  for (const nome of ["normalizar", "palavrasDoFiltroBoletim", "cancelarCargaBoletim", "instantePrazo", "prazoEfetivo",
    "metaBoletim", "filtrarResultadosDoBoletim", "combinarResultadosDoBoletim", "gerarBoletim"]) {
    vm.runInContext(extrairFuncao(nome), contexto);
  }
  return { contexto, elementos, renderizacoes, bases, buscas, estado, tela: () => elementos.get("bol-resultado").innerHTML };
}
const EMPRESA_A = { ufs: ["AM", "RR"], palavrasRaw: "merenda, limpeza" };
const EMPRESA_B = { ufs: ["AM"], palavrasRaw: "obra" };

test("troca rápida de empresa: resposta atrasada da empresa A chega depois da B e não aparece", async () => {
  const b = criarBoletim();
  b.estado.filtro = EMPRESA_A;
  const cargaA = b.contexto.gerarBoletim();
  b.estado.filtro = EMPRESA_B;
  const cargaB = b.contexto.gerarBoletim();
  // A carga da B começa na hora: antes esperava a da A terminar (emAndamento) e a tela ficava presa na A.
  assert.equal(b.bases.length, 2, "a empresa B não espera a carga da A");
  b.bases[1].adiado.resolver({ registros: [registro("da-B")] });
  await cargaB;
  b.bases[0].adiado.resolver({ registros: [registro("da-A")] });
  await cargaA;
  assert.deepEqual(b.renderizacoes.at(-1).ids, ["da-B"]);
  assert.ok(b.renderizacoes.every((r) => !r.ids.includes("da-A")), "nada da empresa A desenha depois da troca");
  assert.equal(b.contexto.bolAtualizacao.emAndamento, false);
});

test("troca no meio da busca ao vivo cancela os pedidos da empresa anterior", async () => {
  const b = criarBoletim();
  b.estado.filtro = EMPRESA_A;
  const cargaA = b.contexto.gerarBoletim({ atualizarAoVivo: true });
  b.bases[0].adiado.resolver({ registros: [] });
  await esperar();
  assert.equal(b.buscas.length, 1);
  const sinalA = b.buscas[0].opcoes.signal;
  assert.equal(sinalA.aborted, false);
  b.estado.filtro = EMPRESA_B;
  const cargaB = b.contexto.gerarBoletim();
  assert.equal(sinalA.aborted, true, "a busca da empresa A para de pedir ao PNCP");
  b.bases[1].adiado.resolver({ registros: [registro("da-B")] });
  await cargaB;
  b.buscas[0].adiado.resolver({ encontrados: [registro("da-A")], falhaConexao: false });
  await cargaA;
  assert.deepEqual(b.renderizacoes.at(-1).ids, ["da-B"]);
});

test("empresa sem filtro mostra o formulário na hora, sem a lista da empresa anterior", async () => {
  const b = criarBoletim();
  b.contexto.window.__filtroBoletimEmpresaNome = "RYMO";
  b.estado.filtro = EMPRESA_A;
  const cargaA = b.contexto.gerarBoletim();
  b.estado.filtro = null;
  await b.contexto.gerarBoletim();
  assert.match(b.tela(), /RYMO<\/strong> ainda não tem filtro/);
  b.bases[0].adiado.resolver({ registros: [registro("da-A")] });
  await cargaA;
  assert.equal(b.renderizacoes.length, 0, "a resposta atrasada da empresa anterior não desenha");
  assert.match(b.tela(), /ainda não tem filtro/);
});

test("filtro vazio ou só com vírgulas e espaços conta como sem filtro e não consulta nada", async () => {
  const b = criarBoletim();
  b.estado.filtro = { ufs: ["AM"], palavrasRaw: " ,  , ;  " };
  await b.contexto.gerarBoletim();
  assert.equal(b.bases.length, 0);
  assert.equal(b.buscas.length, 0);
  assert.match(b.elementos.get("bol-meta").textContent, /Escolha estados e palavras-chave/);
});

test("palavras do filtro: sem vazias, sem espaço sobrando, sem repetida por maiúscula ou acento", () => {
  const { contexto } = criarBoletim();
  const lista = (raw) => [...contexto.palavrasDoFiltroBoletim(raw)];
  assert.deepEqual(lista("merenda, , Merenda,  material   de limpeza,"), ["merenda", "material de limpeza"]);
  assert.deepEqual(lista("gêneros alimentícios, generos alimenticios; Gêneros Alimentícios"), ["gêneros alimentícios"]);
  assert.deepEqual(lista("limpeza;\nobra\n,papel"), ["limpeza", "obra", "papel"]);
  assert.deepEqual(lista(""), []);
  assert.deepEqual(lista(null), []);
});

test("salvar filtro com palavra acrescentada e depois retirada busca sempre a lista atual", async () => {
  const b = criarBoletim();
  b.estado.filtro = { ufs: ["AM"], palavrasRaw: "merenda" };
  const primeira = b.contexto.gerarBoletim({ atualizarAoVivo: true });
  b.estado.filtro = { ufs: ["AM"], palavrasRaw: "merenda, limpeza, Limpeza " };
  const acrescentada = b.contexto.gerarBoletim({ atualizarAoVivo: true });
  b.estado.filtro = { ufs: ["AM"], palavrasRaw: "limpeza" };
  const retirada = b.contexto.gerarBoletim({ atualizarAoVivo: true });
  for (const base of b.bases) base.adiado.resolver({ registros: [] });
  await esperar();
  // Só a última carga chega ao PNCP: as anteriores foram canceladas antes da busca ao vivo.
  assert.equal(b.buscas.length, 1);
  assert.deepEqual([...b.buscas[0].palavras], ["limpeza"]);
  b.buscas[0].adiado.resolver({ encontrados: [registro("limpeza-1")], falhaConexao: false });
  await Promise.all([primeira, acrescentada, retirada]);
  assert.deepEqual(b.renderizacoes.at(-1).ids, ["limpeza-1"]);
  assert.equal(b.contexto.bolAtualizacao.emAndamento, false);
});

test("erro do proxy sem edição anterior mostra aviso amigável e o boletim volta a carregar depois", async () => {
  const b = criarBoletim();
  b.estado.filtro = EMPRESA_B;
  const carga = b.contexto.gerarBoletim();
  b.bases[0].adiado.rejeitar(new Error("HTTP 429"));
  await carga;
  assert.match(b.tela(), /Não foi possível montar o boletim agora/);
  assert.equal(b.contexto.bolAtualizacao.emAndamento, false);
  const deNovo = b.contexto.gerarBoletim();
  assert.equal(b.bases.length, 2, "a tela não fica travada depois do erro");
  b.bases[1].adiado.resolver({ registros: [registro("voltou")] });
  await deNovo;
  assert.deepEqual(b.renderizacoes.at(-1).ids, ["voltou"]);
});

test("exceção ao desenhar a edição guardada não trava o boletim para as próximas trocas", async () => {
  const b = criarBoletim();
  b.estado.filtro = EMPRESA_B;
  b.estado.cache = { salvoEm: agora, resultados: [registro("guardado")] };
  b.contexto.renderizarBoletimComCalendario = () => { throw new Error("cartão quebrado"); };
  await b.contexto.gerarBoletim();
  assert.equal(b.contexto.bolAtualizacao.emAndamento, false, "antes ficava true para sempre");
  b.estado.filtro = EMPRESA_A;
  b.estado.cache = null;
  void b.contexto.gerarBoletim();
  assert.equal(b.bases.length, 1, "a troca seguinte começa normalmente");
});

test("fila do PNCP: no máximo 6 pedidos no ar e erro de um não segura a vaga", async () => {
  const contexto = vm.createContext({ fetchComSessao: null, Date, setTimeout, clearTimeout, AbortController, Error });
  vm.runInContext(blocoFila, contexto);
  let noAr = 0, pico = 0;
  const tarefa = (i) => contexto.naFilaPncp(async () => {
    noAr += 1; pico = Math.max(pico, noAr);
    await esperar();
    noAr -= 1;
    if (i % 5 === 0) throw new Error("HTTP 503");
    return i;
  });
  const resultados = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => tarefa(i)));
  assert.equal(pico, 6);
  assert.equal(resultados.filter((r) => r.status === "fulfilled").length, 24);
  assert.equal(contexto.filaPncp.ativos, 0);
  assert.equal(contexto.filaPncp.espera.length, 0);
});

test("detalhe e itens do mesmo edital: um pedido só em voo, resposta boa guardada e falha tentada de novo", async () => {
  const pedidos = [];
  let responderOk = true;
  const contexto = vm.createContext({
    Date, setTimeout, clearTimeout, AbortController, Error,
    fetchComSessao: async (url) => { pedidos.push(url); await esperar(); return { ok: responderOk, json: async () => ({ detalhe: { url } }) }; },
  });
  vm.runInContext(blocoFila, contexto);
  const url = "/api/pncp-detalhe?cnpj=00394452000103&ano=2026&sequencial=26177";
  const respostas = await Promise.all(Array.from({ length: 15 }, () => contexto.jsonPncpCompartilhado(url)));
  assert.equal(pedidos.length, 1, "15 cartões do mesmo edital = 1 pedido");
  assert.ok(respostas.every((r) => r.detalhe.url === url));
  await contexto.jsonPncpCompartilhado(url);
  assert.equal(pedidos.length, 1, "redesenho do boletim usa a resposta guardada");

  const outra = "/api/pncp-itens?cnpj=1&ano=2026&sequencial=2";
  responderOk = false;
  assert.equal(await contexto.jsonPncpCompartilhado(outra), null);
  responderOk = true;
  assert.ok(await contexto.jsonPncpCompartilhado(outra), "falha (429/5xx) não fica guardada");
  assert.equal(pedidos.filter((p) => p === outra).length, 2);
});

test("busca do PNCP já cancelada não chega a pedir ao proxy", async () => {
  const pedidos = [];
  const contexto = vm.createContext({
    Date, setTimeout, clearTimeout, AbortController, Error,
    fetchComSessao: async (url) => { pedidos.push(url); return { ok: true }; },
  });
  vm.runInContext(blocoFila + extrairFuncao("fetchComTimeout") + "\n" + extrairFuncao("fetchPaginaComRetry"), contexto);
  const ctrl = new AbortController();
  ctrl.abort();
  assert.equal(await contexto.fetchPaginaComRetry("/api/pncp-proxy?url=x", 1000, ctrl.signal), null);
  await assert.rejects(contexto.fetchComTimeout("/api/pncp-proxy?url=x", { signal: ctrl.signal }, 1000));
  assert.equal(pedidos.length, 0);
  assert.equal(contexto.filaPncp.ativos, 0);
});

test("troca de empresa tira a lista anterior da tela na hora e cancela a carga em andamento", async () => {
  const b = criarBoletim();
  const filtroPronto = adiado();
  Object.assign(b.contexto, {
    carregarFiltroBoletimConta: () => filtroPronto.promessa,
    preencherConfigBoletim: () => {},
  });
  vm.runInContext(extrairFuncao("trocarFiltroBoletimDaEmpresa"), b.contexto);
  b.estado.filtro = EMPRESA_A;
  void b.contexto.gerarBoletim();
  b.elementos.get("bol-resultado").innerHTML = "lista da HCM";
  const geracaoAntes = b.contexto.bolGeracao;
  const troca = b.contexto.trocarFiltroBoletimDaEmpresa();
  assert.match(b.tela(), /Carregando o boletim desta empresa/);
  assert.ok(b.contexto.bolGeracao > geracaoAntes, "a carga da empresa anterior fica obsoleta");
  b.estado.filtro = EMPRESA_B;
  filtroPronto.resolver();
  await esperar();
  b.bases.at(-1).adiado.resolver({ registros: [registro("da-B")] });
  b.bases[0].adiado.resolver({ registros: [registro("da-A")] });
  await troca;
  await esperar();
  assert.deepEqual(b.renderizacoes.at(-1).ids, ["da-B"]);
  assert.ok(b.renderizacoes.every((r) => !r.ids.includes("da-A")));
});
