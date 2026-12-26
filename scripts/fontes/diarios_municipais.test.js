// Diários das associações de municípios (diariomunicipal.com.br): fixtures salvas em 30/11/2026 (FAMEP/PA, AMA/AL,
// AMUPE/PE) em scripts/fixtures/fontes/diarios_municipais/. Nenhum teste usa rede.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ext = require("./diario_extracao");
const { criar, lerBusca, municipioDaEntidade, FONTE } = require("./diario_aam");
const { montarLinha } = require("../coletar_diarios_am");
const { diariosPorUf, urlsRetencao, ASSOCIACOES } = require("../coletar_diarios_municipais");

const FIX = path.join(__dirname, "..", "fixtures", "fontes", "diarios_municipais");
const ler = (nome) => fs.readFileSync(path.join(FIX, nome), "utf8");
const ASSOC = {
  famep: { uf: "PA", materia: "72E91D3F", municipio: "Jacundá" },
  ama: { uf: "AL", materia: "66F52B64", municipio: "Colônia Leopoldina" },
  amupe: { uf: "PE", materia: "713C12D3", municipio: "Altinho" },
};

test("município sai do nome da entidade; consórcio e fundo ficam sem município", () => {
  assert.equal(municipioDaEntidade("Prefeitura Municipal de Jacundá"), "Jacundá");
  assert.equal(municipioDaEntidade("Municipio de Morro Agudo de Goiás"), "Morro Agudo de Goiás");
  assert.equal(municipioDaEntidade("CÂMARA MUNICIPAL DE SERRA DO SALITRE"), "SERRA DO SALITRE");
  assert.equal(municipioDaEntidade("Prefeitura de Jacuí - MG"), "Jacuí");
  assert.equal(municipioDaEntidade("CONSÓRCIO INTERMUNICIPAL MULTIFINALITARIO"), null);
  assert.equal(municipioDaEntidade(""), null);
});

test("AAM continua com a mesma fonte e chave de antes", () => {
  assert.deepEqual([FONTE.id, FONTE.rotulo, FONTE.paginaOficial], ["diario-aam", "Diário AAM", "https://www.diariomunicipal.com.br/aam/"]);
});

for (const [slug, a] of Object.entries(ASSOC)) {
  test(`${slug.toUpperCase()}: busca, matéria e linha com UF ${a.uf} e chave diario-mun`, async () => {
    const { cartoes } = lerBusca(ler(`${slug}-busca-aviso.html`));
    assert.equal(cartoes.length, 25);
    const modulo = criar({ slug, uf: a.uf, nome: `Diário ${slug}` });
    const cliente = {
      async texto(url) {
        assert.ok(url.startsWith(`https://www.diariomunicipal.com.br/${slug}/`), "só o diário da associação");
        if (url.includes("/pesquisar?")) return url.includes("titulo%5D=aviso&") && url.includes("pagina%5D=1") ? ler(`${slug}-busca-aviso.html`) : "<html></html>";
        if (url.endsWith(`/materia/${a.materia}`)) return ler(`${slug}-materia-${a.materia}.html`);
        throw new Error("HTTP 404");
      },
    };
    const log = console.log;
    console.log = () => {};
    const { publicacoes } = await modulo.listar({ cliente, desde: "2026-11-26", ate: "2026-11-30", lidos: new Set(), tempoRestanteMs: () => 1e9 }).finally(() => { console.log = log; });
    const pub = publicacoes.find((p) => p.idExterno === a.materia);
    assert.deepEqual([pub.orgao.uf, pub.orgao.municipio, pub.linkOficial], [a.uf, a.municipio, `https://www.diariomunicipal.com.br/${slug}/materia/${a.materia}`]);
    assert.doesNotMatch(pub.texto, /Publicado por:/, "rodapé com nome do servidor fica fora");
    const campos = ext.extrairPorRegras(pub);
    assert.ok(campos.objeto, "regra acha o objeto");
    const linha = montarLinha(modulo.FONTE, pub, { ...campos, extraidoPor: "regras" });
    assert.equal(linha.chave, `fonte:diario-mun-${slug}:${a.materia}`);
    assert.equal(linha.uf, a.uf);
    assert.doesNotMatch(JSON.stringify(linha), /\d{3}\.\d{3}\.\d{3}-\d{2}/, "CPF mascarado");
  });
}

test("associações agrupadas por UF; retenção sempre filtra uf e só apaga diario-mun", () => {
  const porUf = diariosPorUf(["agm", "fgm", "amupe", "inexistente"]);
  assert.deepEqual(Object.keys(porUf).sort(), ["GO", "PE"]);
  assert.deepEqual(Object.keys(porUf.GO), ["diario-mun-agm", "diario-mun-fgm"]);
  assert.ok(!ASSOCIACOES.some(([slug]) => slug === "aam"), "AAM fica no robô do AM");
  const sc = diariosPorUf(["sc"]);
  assert.deepEqual(Object.keys(sc.SC), ["diario-mun-sc"], "DOM/SC entra no prefixo diario-mun-");
  assert.equal(sc.SC["diario-mun-sc"].modulo.FONTE.uf, "SC");
  for (const url of urlsRetencao("PE")) {
    assert.match(url, /^oportunidades_abertas\?uf=eq\.PE&chave=like\.fonte%3Adiario-mun-\*&/);
  }
});

test("falha ao gravar uma UF não marca as matérias dela como lidas", async () => {
  const { processarUf } = require("../coletar_diarios_municipais");
  const pub = {
    idExterno: "A1", titulo: "AVISO DE LICITAÇÃO - PREGÃO ELETRÔNICO Nº 10/2099", tipo: "aviso", publicacao: "2099-01-02", edicao: null, pagina: null,
    orgao: { nome: "Prefeitura Municipal de Jacundá", municipio: "Jacundá", uf: "PA", esfera: "M" },
    linkOficial: "https://www.diariomunicipal.com.br/famep/materia/A1",
    texto: "AVISO DE LICITAÇÃO\nPREGÃO ELETRÔNICO Nº 10/2099\nObjeto: Aquisição de material de limpeza para as escolas municipais.\nData da sessão: 10/01/2099 às 09:00",
  };
  const FONTE = { id: "diario-mun-famep", rotulo: "Diário FAMEP", portal: "FAMEP", paginaOficial: "x", uf: "PA" };
  const diarios = { "diario-mun-famep": { modulo: { FONTE, listar: async () => ({ publicacoes: [pub], lidas: ["A1"] }) }, dias: 2 } };
  const banco = {
    restFetch: async () => ({ json: async () => [] }),
    upsertEmLotes: async () => { throw new Error("timeout do banco"); },
  };
  const lidos = { "diario-mun-famep": { VELHA: "2099-01-01" } };
  const log = console.log;
  const erro = console.error;
  console.log = () => {};
  console.error = () => {};
  const r = await processarUf("PA", diarios, { banco, lidos, ia: { apiKey: "", restantes: 0, uso: { chamadas: 0 } }, pendentes: {}, proximos: {} })
    .finally(() => { console.log = log; console.error = erro; });
  assert.deepEqual(lidos, { "diario-mun-famep": { VELHA: "2099-01-01" } }, "A1 não ficou marcada como lida");
  assert.equal(r.status["diario-mun-famep"].ok, false);
  assert.deepEqual(r.gravar, []);
});

test("rodízio: a fila começa numa UF diferente a cada hora e não perde nenhuma", () => {
  const { emRodizio } = require("../coletar_diarios_municipais");
  const ufs = ["GO", "PE", "RS"];
  assert.deepEqual(emRodizio(ufs, 0), ["GO", "PE", "RS"]);
  assert.deepEqual(emRodizio(ufs, 3600000), ["PE", "RS", "GO"]);
  assert.deepEqual(emRodizio([], 3600000), []);
});

test("429: espera o Retry-After (teto de 2 min) ou 30 s por tentativa", () => {
  const { esperaDo429 } = require("./comum");
  assert.equal(esperaDo429("5", 0), 5000);
  assert.equal(esperaDo429("9999", 0), 120000);
  assert.equal(esperaDo429(null, 1), 60000);
});

test("busca que falha não derruba a associação; 429 para as buscas; nenhuma busca ok vira erro", async () => {
  const modulo = criar({ slug: "famep", uf: "PA", nome: "FAMEP" });
  const ctx = (texto) => ({ cliente: { texto }, desde: "2026-11-26", ate: "2026-11-30", lidos: new Set(), tempoRestanteMs: () => 1e9 });
  const pedidas = [];
  const log = console.log;
  console.log = () => {};
  try {
    const r = await modulo.listar(ctx(async (url) => {
      pedidas.push(url);
      if (url.includes("titulo%5D=aviso&")) return url.includes("pagina%5D=1") ? ler("famep-busca-aviso.html") : "<html></html>";
      if (url.includes("/pesquisar?")) throw new Error(`HTTP 429 em ${url}`);
      throw new Error("HTTP 404");
    }));
    assert.ok(r.publicacoes.length > 0, "o que veio do termo \"aviso\" fica");
    assert.equal(pedidas.filter((u) => u.includes("/pesquisar?") && !u.includes("titulo%5D=aviso&")).length, 1, "depois do 429 não busca outros termos");
    await assert.rejects(modulo.listar(ctx(async () => { throw new Error("fetch failed"); })), /fetch failed/);
  } finally {
    console.log = log;
  }
});
