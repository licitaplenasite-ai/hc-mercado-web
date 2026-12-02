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
  MS_DIA: 24 * 60 * 60 * 1000,
});
for (const nome of ["instantePrazo", "normalizar", "bateComSegmento", "linkPncp", "textoBuscaFonte", "mesclarComCacheRobo", "filtrarResultadosDoBoletim"]) {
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

// 02/12 (dono): o boletim só mostra edital aberto ou por vir; o SESC/AM com abertura passada saía "Encerrado".
test("boletim da tela: só aberto ou futuro; sem prazo, só publicado nos últimos 30 dias", () => {
  const ids = (lista) => contexto.filtrarResultadosDoBoletim(lista).map((r) => r.numeroControlePNCP);
  const futuro = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const aberto = { numeroControlePNCP: "pncp-aberto", publicacao: dias(40), encerramento: `${futuro(5)}T10:00:00` };
  const encerradoRecente = { numeroControlePNCP: "pncp-encerrado", publicacao: dias(1), encerramento: `${dias(1)}T10:00:00` };
  const venceHoje = { numeroControlePNCP: "pncp-hoje", publicacao: dias(3), encerramento: dias(0) };
  const sescAberturaPassada = { ...linhaFaepi(dias(1)), numeroControlePNCP: "fonte:sesc_am:1", encerramento: dias(2) };
  const sessaoPassada = { numeroControlePNCP: "fonte:x:sessao", publicacao: dias(1), encerramento: null, dataSessao: dias(1) };
  const sessaoFutura = { numeroControlePNCP: "fonte:x:futura", publicacao: dias(1), encerramento: null, dataSessao: futuro(2) };
  const semPrazoRecente = { ...linhaFaepi(dias(25)), numeroControlePNCP: "fonte:faepi:recente" };
  const semPrazoVelho = { ...linhaFaepi(dias(31)), numeroControlePNCP: "fonte:faepi:velho" };
  const semData = { numeroControlePNCP: "fonte:x:sem-data", publicacao: null, encerramento: null };
  assert.deepEqual(ids([aberto, encerradoRecente, venceHoje, sescAberturaPassada, sessaoPassada, sessaoFutura,
    semPrazoRecente, semPrazoVelho, semData]), ["pncp-aberto", "pncp-hoje", "fonte:x:futura", "fonte:faepi:recente"]);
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
