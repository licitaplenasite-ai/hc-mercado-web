// Troca de empresa ativa (25/11, bug do dono: Boletim preso na HCM ao escolher a Raimon). Cada empresa tem as suas
// edições do aviso por e-mail e os seus lidos/favoritos; a troca nunca deixa dado de uma empresa na tela da outra.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
function funcao(nome) {
  const inicio = html.search(new RegExp(`  (?:async )?function ${nome}\\(`));
  assert.ok(inicio >= 0, `${nome} deve existir`);
  return html.slice(inicio, html.indexOf("\n  }", inicio) + 4);
}

test("edições: só as da empresa ativa, os jornais dela ou sem dono e as do filtro antigo da conta", () => {
  const ctx = vm.createContext({});
  vm.runInContext(funcao("edicoesDaEmpresa"), ctx);
  const lista = [
    { id: 1, filtro_id: "empresa:hcm" }, { id: 2, filtro_id: "empresa:raimon" },
    { id: 3, filtro_id: "jornal:j-hcm" }, { id: 4, filtro_id: "jornal:j-raimon" }, { id: 5, filtro_id: "jornal:j-conta" },
    { id: 6, filtro_id: "principal" },
  ];
  const donos = { "j-hcm": "hcm", "j-raimon": "raimon", "j-conta": null };
  const ids = (empresa) => [...ctx.edicoesDaEmpresa(lista, empresa, donos).map((e) => e.id)];
  assert.deepEqual(ids("hcm"), [1, 3, 5, 6]);
  assert.deepEqual(ids("raimon"), [2, 4, 5, 6]);
  assert.deepEqual(ids(null), [1, 2, 3, 4, 5, 6]); // conta sem empresa cadastrada
  assert.equal(ctx.edicoesDaEmpresa([], "hcm", {}).length, 0);
});

test("lidos e favoritos ficam separados por pessoa e empresa; a lista antiga sem dono é o ponto de partida", () => {
  const dados = new Map([["hc_lidos", JSON.stringify(["antigo"])]]);
  const inicio = html.indexOf("  function chaveArmazenamento(nome)");
  const fim = html.indexOf("  const OPCOES_STATUS_LICITACAO", inicio);
  const ctx = { window: { __clienteIdAtual: "u1" }, localStorage: { getItem: (k) => (dados.has(k) ? dados.get(k) : null), setItem: (k, v) => dados.set(k, v) }, Set, JSON, Array };
  vm.runInNewContext(`${html.slice(inicio, fim)}
    this.empresa = (id) => { window.__filtroBoletimEmpresa = id; };
    this.marcar = (nome, id) => alternarNoConjunto(nome, id);
    this.ler = (nome) => JSON.stringify([...lerConjunto(nome)].sort());`, ctx);
  ctx.empresa("hcm");
  assert.equal(ctx.ler("lidos"), '["antigo"]');
  ctx.marcar("lidos", "edital-hcm");
  ctx.empresa("raimon");
  assert.equal(ctx.ler("lidos"), '["antigo"]', "lido na HCM não aparece na Raimon");
  ctx.marcar("lidos", "edital-raimon");
  ctx.marcar("favoritos", "fav-raimon");
  ctx.empresa("hcm");
  assert.equal(ctx.ler("lidos"), '["antigo","edital-hcm"]');
  assert.equal(ctx.ler("favoritos"), "[]");
  assert.equal(dados.get("hc_lidos"), JSON.stringify(["antigo"]), "a lista antiga não é reescrita");
  assert.ok(dados.has("hc_lidos:u1:raimon") && dados.has("hc_lidos:u1:hcm"));
});

test("troca de empresa: um evento único reprograma o Boletim e sai da edição aberta da outra empresa", () => {
  assert.match(funcao("selecionarEmpresaAcompanhamentoAgora"), /dispatchEvent\(new CustomEvent\("lp:empresa-ativa"/);
  // manterTela (troca pelo cartão "Para qual empresa"): o Boletim não redesenha a lista por baixo do cartão aberto.
  assert.match(html, /addEventListener\("lp:empresa-ativa", \(ev\) => \{ if \(!ev\.detail\?\.manterTela\) void trocarFiltroBoletimDaEmpresa\(\); \}\)/);
  assert.match(funcao("trocarFiltroBoletimDaEmpresa"), /abriuEdicao = [^\n]*__bolEdicoesDaEmpresaAtiva\(\)[\s\S]*if \(!abriuEdicao\) void gerarBoletim\(\)/);
  assert.match(html, /window\.__bolEdicoesDaEmpresaAtiva = \(\) => \{[^}]*window\.__bolEdicaoAberta = false;/);
  // Link do e-mail com boletim ou jornal de outra empresa: só troca para uma empresa que está na lista do usuário.
  assert.match(html, /const minhas = dona \? [^\n]*empresaOperacionalParaDossie\(\)[\s\S]{0,90}if \(minhas\.some\(\(e\) => e\.id === dona\)\)/);
  assert.doesNotMatch(html, /if \(edicaoDoLink && empresaDoLink\)/, "o link não grava a empresa sem conferir a lista");
  // A Plena e a previsão do Dashboard acompanham a empresa ativa.
  assert.match(fs.readFileSync(path.join(__dirname, "..", "chat-ia-ui.js"), "utf8"), /addEventListener\("lp:empresa-ativa"/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "crm-relatorios-ui.js"), "utf8"), /ativa\.id !== estado\.ativaVista/);
});

// Auditoria de 07/12: resposta atrasada da empresa anterior e links que abriam a tela na empresa errada.
const operacao = fs.readFileSync(path.join(__dirname, "..", "operacao.html"), "utf8");
const processosHtml = fs.readFileSync(path.join(__dirname, "..", "processos.html"), "utf8");

test("operação: documentos lidos para a empresa anterior não entram na tela da nova (Editar/Excluir agiriam neles)", async () => {
  const inicio = operacao.indexOf("  async function carregarDocumentos() {");
  const fonte = operacao.slice(inicio, operacao.indexOf("\n  }", inicio) + 4);
  let soltar, pedida = null;
  const consulta = { select() { return this; }, eq(_coluna, id) { pedida = id; return this; }, order() { return new Promise((r) => { soltar = r; }); } };
  const nada = () => {};
  const ctx = { estado: { empresaId: "emp-a", documentos: [{ id: "doc-b" }], pdfOrdem: [] }, sb: { from: () => consulta }, aviso: nada,
    renderizarDocumentos: nada, renderizarSecoesSicaf: nada, atualizarPdfUnico: nada, renderizarMetricas: nada, renderizarChecklist: nada,
    // tela guardada (estado-tela.js): a lista só redesenha se mudou e a carga boa vai para o guardado
    soCampos: (linhas) => linhas, CAMPOS_DOC: [], fotoDocs: null, desenharDocumentos: nada, guardarFoto: nada };
  vm.runInNewContext(`${fonte}\nthis.carregar = carregarDocumentos;`, ctx);
  const atrasada = ctx.carregar();
  ctx.estado.empresaId = "emp-b"; // trocou de empresa antes de a resposta chegar
  soltar({ data: [{ id: "doc-a" }], error: null });
  assert.equal(await atrasada, false);
  assert.equal(pedida, "emp-a");
  assert.deepEqual(ctx.estado.documentos.map((d) => d.id), ["doc-b"], "a lista da empresa nova fica intacta");
  const naHora = ctx.carregar();
  soltar({ data: [{ id: "doc-b2" }], error: null });
  assert.equal(await naHora, true);
  assert.deepEqual(ctx.estado.documentos.map((d) => d.id), ["doc-b2"]);
  // Agenda: mesma guarda, antes de desenhar.
  assert.match(operacao, /from\("operacao_agenda"\)\.select\("\*"\)\.eq\("empresa_id", empresaId\)[^\n]*\n\s*if \(estado\.empresaId !== empresaId\) return;/);
});

// Funil (arquivados e selos da esteira de outra empresa): teste de comportamento em acompanhamento_empresa.test.js.

test("link com ?empresa= válida grava a empresa ativa (Documentos e Processos); a inválida não grava", () => {
  // empresaLink só é truthy quando empresaDoLink achou o id na lista do usuário (null = fora do acesso, undefined = sem parâmetro).
  const grava = /if ?\(empresaLink\) ?try ?\{ ?localStorage\.setItem\("licitaplena_empresa_operacional_id", ?empresaLink\); ?\}/;
  assert.match(operacao, grava);
  assert.match(processosHtml, grava);
  const { empresaDoLink } = require("../operacao-identificacao");
  assert.equal(empresaDoLink("?empresa=fora", [{ id: "minha" }]), null);
});

test("Jurídico: a lista de processos recarrega na troca de empresa e avisa quando o processo do link não é da ativa", () => {
  const ui = fs.readFileSync(path.join(__dirname, "..", "juridico-ui.js"), "utf8");
  assert.equal(ui.split("addEventListener?.('lp:empresa-ativa'").length - 1, 2, "abas Modelos e Montar peça");
  assert.match(ui, /else aviso\.textContent = 'Este processo não está na empresa ativa\./);
});

test("Encontrar Licitações: cada empresa guarda o seu último filtro; o filtro antigo sem dono vai para a empresa ativa", () => {
  const dados = new Map([["hc_oportunidades_filtro", JSON.stringify({ palavrasRaw: "antigo", ufs: ["AM"] })]]);
  const localStorage = { getItem: (k) => (dados.has(k) ? dados.get(k) : null), setItem: (k, v) => dados.set(k, String(v)), removeItem: (k) => dados.delete(k) };
  const ctx = vm.createContext({ window: { __clienteIdAtual: "u1" }, localStorage, JSON, normalizarUfs: (u) => [].concat(u || []) });
  vm.runInContext(`let empresaOperacionalId = null;
    ${["empresaDoFiltroOportunidades", "chaveFiltroOportunidades", "salvarFiltroOportunidades", "lerFiltroOportunidades"].map(funcao).join("\n")}
    this.empresa = (id) => { empresaOperacionalId = id; };
    this.ler = () => { const f = lerFiltroOportunidades(); return f ? f.palavrasRaw + "|" + (f.ufs || []).join(",") : null; };
    this.salvar = (p, ufs, empresaId) => salvarFiltroOportunidades(ufs, "", "", "", p, "", {}, empresaId);`, ctx);

  ctx.empresa("hcm");
  assert.equal(ctx.ler(), "antigo|AM"); // migração: a empresa ativa na primeira abertura herda o filtro antigo
  assert.equal(dados.has("hc_oportunidades_filtro"), false);
  ctx.empresa("haiku");
  assert.equal(ctx.ler(), null); // a outra empresa não herda o filtro da HCM
  ctx.salvar("notebook", ["SP"]);
  ctx.empresa("hcm");
  assert.equal(ctx.ler(), "antigo|AM");
  ctx.salvar("material de limpeza", ["AM"]);
  ctx.salvar("cadeira", ["RJ"], "haiku"); // troca: o filtro da tela fica na empresa anterior, mesmo já com a nova ativa
  assert.equal(ctx.ler(), "material de limpeza|AM");
  ctx.empresa("haiku");
  assert.equal(ctx.ler(), "cadeira|RJ");
  ctx.window.__clienteIdAtual = "u2"; // outra pessoa no mesmo navegador não vê o filtro da primeira
  assert.equal(ctx.ler(), null);
});
