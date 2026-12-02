// Regressão 30/11: o dono (AM) não via FAEPI, AADC nem diários no painel. Linhas de fonte fora do PNCP quase nunca
// têm prazo (encerramento nulo): o boletim da tela só as mostrava 3 dias, a busca só achava pelo objeto e o selo era
// o genérico "Portal do órgão, fora do PNCP". Usa a forma real da linha (fixture do Conveniar -> comum.paraLinha).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const cot = require("./fontes/faepi_cotacoes");
const { paraLinha } = require("./fontes/comum");
const PortalOrigem = require("../portal-origem.js");

const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
function extrairFuncao(nome) {
  const inicio = html.search(new RegExp(`  function ${nome}\\(`));
  assert.ok(inicio >= 0, `Função ${nome} deve existir`);
  return html.slice(inicio, html.indexOf("\n  }", inicio) + 4);
}
const contexto = vm.createContext({
  CasarTermos: require("../casar-termos.js"),
  PortalOrigem, CAMPOS_DETALHE_PNCP: [], CAMPOS_PORTAL_PNCP: [],
  ufEstaSelecionada: (uf, ufs) => ufs.length === 0 || ufs.includes(uf),
});
for (const nome of ["normalizar", "bateComSegmento", "linkPncp", "textoBuscaFonte", "mesclarComCacheRobo", "filtrarResultadosDoBoletim"]) {
  vm.runInContext(extrairFuncao(nome), contexto);
}

const dias = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
function linhaFaepi(publicacao) {
  const [processo] = cot.processosDaPagina(fs.readFileSync(path.join(__dirname, "fixtures", "fontes", "faepi_cotacoes", "em-andamento.html"), "utf8"));
  const item = cot.itemDoProcesso(processo, { de: publicacao, ate: publicacao }, dias(0));
  return paraLinha(cot.FONTE, item).dado;
}

test("forma real da linha FAEPI: sem prazo, selo FAEPI e link do portal de origem", () => {
  const r = linhaFaepi(dias(1));
  assert.equal(r.encerramento, null);
  assert.equal(r.uf, "AM");
  assert.equal(PortalOrigem.rotuloFonte(r), "FAEPI");
  assert.match(r.link, /^https:\/\/faepi\.conveniar\.com\.br\//);
  assert.equal(contexto.linkPncp(r.numeroControlePNCP), null);
});

test("busca: fonte fora do PNCP entra pelo objeto, pelo órgão ou pelo selo e fica com o link do portal", () => {
  const r = linhaFaepi(dias(1));
  for (const palavra of ["faepi", "IFAM"]) {
    const [achado] = contexto.mesclarComCacheRobo([], [r], ["AM"], [palavra]);
    assert.equal(achado?.numeroControlePNCP, r.numeroControlePNCP, palavra);
    assert.equal(achado.link, r.link);
  }
  assert.equal(contexto.mesclarComCacheRobo([], [r], ["AM"], ["pneu recapado"]).length, 0);
  // Diário: órgão genérico não puxa a linha; só o objeto (ou o selo) casa.
  for (const fonteId of ["diario-aam", "qd", "dou"]) {
    const diario = { ...r, numeroControlePNCP: `fonte:${fonteId}:1`, fonteId, orgao: "Secretaria Municipal de Saúde", objeto: "Aquisição de pneus" };
    assert.equal(contexto.mesclarComCacheRobo([], [diario], ["AM"], ["saude"]).length, 0, fonteId);
    assert.equal(contexto.mesclarComCacheRobo([], [diario], ["AM"], ["pneus"]).length, 1, fonteId);
  }
  // Linha do PNCP continua casando só pelo objeto.
  const pncp = { numeroControlePNCP: "04312401000110-1-000123/2026", uf: "AM", objeto: "papel A4", orgao: "FAEPI" };
  assert.equal(contexto.mesclarComCacheRobo([], [pncp], ["AM"], ["faepi"]).length, 0);
});

test("boletim da tela: fonte sem prazo fica 7 dias; PNCP sem prazo continua com 3", () => {
  const ids = (lista) => contexto.filtrarResultadosDoBoletim(lista).map((r) => r.numeroControlePNCP);
  const fonte5 = linhaFaepi(dias(5));
  const fonte9 = { ...linhaFaepi(dias(9)), numeroControlePNCP: "fonte:faepi_cotacoes:velha" };
  const pncp5 = { numeroControlePNCP: "pncp-5", publicacao: dias(5), encerramento: null };
  const fonteVencida = { ...fonte5, numeroControlePNCP: "fonte:aadc:vencida", encerramento: dias(1) };
  assert.deepEqual(ids([fonte5, fonte9, pncp5, fonteVencida]), [fonte5.numeroControlePNCP]);
});

test("consulta do boletim traz a fonte sem prazo da semana e o cartão mostra prazo a confirmar", () => {
  assert.match(html, /and\(numero_controle_pncp\.is\.null,encerramento\.is\.null,publicacao\.gte\.\$\{corteFontesIso\}\)/);
  assert.match(html, /r\.fonte \? "Prazo a confirmar" : "Prazo não informado"/);
  assert.match(html, /r\.fonte && !r\.encerramento \? "A confirmar no portal de origem"/);
  assert.match(html, /fonte-badge">\$\{escapeHtml\(PortalOrigem\.rotuloFonte\(r\)\)\}/);
});

test("lembrete some no cartão de fonte e o botão Portal só abre link http(s)", () => {
  assert.match(html, /edital\.numeroControlePNCP && edital\.encerramento && !String\(id\)\.startsWith\("fonte:"\)/);
  assert.match(html, /r\.numeroControlePNCP && r\.encerramento && !String\(r\.numeroControlePNCP\)\.startsWith\("fonte:"\)/);
  assert.ok(html.includes('if (url && /^https?:\\/\\//i.test(url)) window.open(url, "_blank", "noopener");'));
});
