const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const html = fs.readFileSync(path.join(__dirname, "..", "painel.html"), "utf8");
const inicio = html.indexOf("  let bolResultadosCompletos = [];");
const fim = html.indexOf("  function filtrarResultadosDoBoletim(", inicio);
assert.ok(inicio >= 0 && fim > inicio, "Bloco do calendário deve existir no painel");
const codigoCalendario = html.slice(inicio, fim);
const codigoFormatarData = html.match(/ {2}function formatarDataIso\(s\) \{[\s\S]*?\n {2}\}/)[0];
// O calendário passa tudo por filtrarResultadosDoBoletim (prazo efetivo), como na tela: as datas fixas de setembro
// precisam de prazo aberto para não sair por velhice.
const ABERTO = "2099-01-01";
const funcaoDoPainel = (nome) => html.match(new RegExp(` {2}function ${nome}\\([\\s\\S]*?\\n {2}\\}`))[0];
const codigoFiltro = ["instantePrazo", "prazoEfetivo", "filtrarResultadosDoBoletim", "combinarResultadosDoBoletim", "normalizar", "controlePncpDe"].map(funcaoDoPainel).join("\n")
  + "\nconst MS_DIA = 86400000;\nconst FUSO_BRASILIA_MS = -3 * 60 * 60 * 1000;\n";

// agora: relógio fixo dentro do vm (Date.now do contexto), para testes que não podem depender do dia em que rodam.
function criarCalendario(resultados, { agora } = {}) {
  const elementos = new Map();
  const renderizacoes = [];
  const calendario = {
    set innerHTML(valor) {
      this.html = valor;
      elementos.clear();
      this.dias = [...valor.matchAll(/<(?:button|div)\b[^>]*class="([^"]*bol-cal-dia[^"]*)"[^>]*data-dia="([^"]+)"/g)]
        .map((match) => ({
          classe: match[1], dataset: { dia: match[2] },
          addEventListener(evento, callback) { this[evento] = callback; },
        }));
      for (const id of ["bol-vencendo"]) {
        if (valor.includes(`id="${id}"`)) {
          elementos.set(id, { addEventListener(evento, callback) { this[evento] = callback; } });
        }
      }
    },
    querySelectorAll(seletor) {
      if (seletor.includes("bol-cal-edicao")) {
        return [...this.html.matchAll(/data-dia-edicao="([^"]+)"/g)].map(([, dia]) => (this.selos[dia] = {
          dataset: { diaEdicao: dia }, addEventListener(evento, callback) { this[evento] = callback; },
        }));
      }
      return seletor.includes(".tem-dados")
        ? this.dias.filter((dia) => dia.classe.includes("tem-dados")) : this.dias;
    },
    selos: {},
  };
  // Botões dos 4 últimos meses (no lugar das setas) e o título "Boletins de <Mês> de <Ano>".
  const meses = {
    set innerHTML(valor) {
      this.html = valor;
      this.botoes = [...valor.matchAll(/data-mes="([^"]+)"[^>]*>([^<]+)</g)].map(([, mes, nome]) => ({
        nome, dataset: { mes }, addEventListener(evento, callback) { this[evento] = callback; },
      }));
    },
    querySelectorAll() { return this.botoes; },
  };
  const titulo = { textContent: "" };
  const fixos = { "bol-calendario": calendario, "bol-meses": meses, "bol-mes-titulo": titulo };
  const relogio = () => agora || Date.now();
  const contexto = vm.createContext({
    window: {},
    document: { getElementById(id) { return fixos[id] || elementos.get(id); } },
    renderizarPainelBoletim: (_alvo, lista, aviso, opcoes) => renderizacoes.push({ lista: [...lista], aviso, opcoes }),
    venceEmAteDias: (iso, limite, agora = relogio()) => {
      const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? `${iso}T23:59:59-03:00` : iso || "");
      if (!Number.isFinite(ms) || ms < agora) return false;
      return Math.floor((ms - 3 * 3600000) / 86400000) - Math.floor((agora - 3 * 3600000) / 86400000) <= limite;
    },
    resultados, ABERTO,
  });
  if (agora) vm.runInContext(`Date.now = () => ${agora};`, contexto);
  vm.runInContext(codigoFormatarData + codigoFiltro + codigoCalendario, contexto);
  vm.runInContext('bolMesReferencia = new Date(2026, 8, 1); renderizarBoletimComCalendario(resultados, "");', contexto);
  return { contexto, calendario, elementos, renderizacoes, meses, titulo };
}

test("abre no dia mais recente e um dia sem dados mostra lista vazia", () => {
  const { calendario, renderizacoes } = criarCalendario([{ publicacao: "2026-09-10T12:00:00", encerramento: ABERTO }, { publicacao: "2026-09-08T12:00:00", encerramento: ABERTO }]);
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.publicacao), ["2026-09-10T12:00:00"]);
  assert.equal(renderizacoes.at(-1).opcoes.semVencendo, true, "o chip Vencem em 3 dias sai do boletim");
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-11").click();
  assert.equal(renderizacoes.at(-1).lista.length, 0);
  assert.match(renderizacoes.at(-1).aviso, /Nenhum edital novo publicado nesse dia/);
});

test("clicar de novo no dia não volta para todos os dias; meses navegam", () => {
  const { calendario, renderizacoes, meses, titulo } = criarCalendario([
    { publicacao: "2026-09-11T12:00:00", encerramento: ABERTO }, { publicacao: "2026-09-10T12:00:00", encerramento: ABERTO },
  ]);
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-10").click();
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-10").click();
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.publicacao), ["2026-09-10T12:00:00"]);
  assert.doesNotMatch(calendario.html, /Ver todos os dias/);
  assert.equal(meses.botoes.length, 4, "4 últimos meses");
  const primeiro = meses.botoes[0];
  primeiro.click();
  const [ano, mes] = primeiro.dataset.mes.split("-").map(Number);
  assert.equal(titulo.textContent, `${primeiro.nome} de ${ano}`);
  assert.match(calendario.html, new RegExp(`data-dia="${ano}-${String(mes + 1).padStart(2, "0")}-01"`));
  assert.match(meses.html, new RegExp(`class="bol-mes ativo" data-mes="${primeiro.dataset.mes}"`));
});

// Dono, 02/12: o dia trazia junto edital antigo vencendo ("Vence hoje"). Dia = só os novos dele; Vencendo à parte.
test("composição: dia só com os novos dele, Vencendo só com os que vencem em 7 dias", () => {
  const AGORA = Date.parse("2026-12-14T12:00:00-03:00"); // segunda-feira
  const novoHoje = { id: "novo", publicacao: "2026-12-14T09:00:00", encerramento: "2027-01-05T10:00:00" };
  const novoVenceLogo = { id: "novo-vence", publicacao: "2026-12-14T10:00:00", encerramento: "2026-12-16T10:00:00" };
  const antigoVenceHoje = { id: "antigo-hoje", publicacao: "2026-12-02T09:00:00", encerramento: "2026-12-14" };
  const antigoVence5 = { id: "antigo-5", publicacao: "2026-12-04T09:00:00", encerramento: "2026-12-19T10:00:00" };
  const antigoLonge = { id: "antigo-longe", publicacao: "2026-12-04T09:00:00", encerramento: "2027-01-15T10:00:00" };
  const semPublicacao = { id: "sem-pub", publicacao: null, encerramento: "2027-01-08T10:00:00" };
  const doSabado = { id: "sabado", publicacao: "2026-12-12T15:00:00", encerramento: "2027-01-10T10:00:00" };
  const todos = [novoHoje, novoVenceLogo, antigoVenceHoje, antigoVence5, antigoLonge, semPublicacao, doSabado];
  const { contexto, calendario, elementos, renderizacoes } = criarCalendario(todos, { agora: AGORA });
  const ids = () => renderizacoes.at(-1).lista.map((r) => r.id).sort();
  const daVisao = (dia) => [...vm.runInContext(`bolListaDaVisao(resultados, "${dia}").map((r) => r.id)`, contexto)].sort();
  // Abre no dia mais recente: o publicado nele e o do sábado (entra na segunda), sem o sem data de publicação.
  // Dono, 14/12: mesmo publicado hoje, o que vence em até 7 dias fica só no Vencendo; e o dia não tem selo de prazo.
  assert.deepEqual(ids(), ["novo", "sabado"]);
  assert.equal(renderizacoes.at(-1).opcoes.semSeloPrazo, true);
  assert.match(calendario.html, /<strong>3<\/strong><span>Vencendo nos próximos 7 dias/);
  assert.match(calendario.html, /1 vence hoje · 2 até 3 dias/);
  assert.match(calendario.html, /aria-label="12\/12\/2026: sem boletim/);
  elementos.get("bol-vencendo").click();
  assert.deepEqual(ids(), ["antigo-5", "antigo-hoje", "novo-vence"]);
  assert.equal(renderizacoes.at(-1).opcoes.semSeloPrazo, false);
  assert.match(calendario.html, /bol-vencendo selecionado/);
  // Dia passado: o que hoje está no Vencendo fica só lá (auditoria 27/12, regra do dono: dia sem "vence em").
  assert.deepEqual(daVisao("2026-12-02"), []);
  assert.deepEqual(daVisao("2026-12-04"), ["antigo-longe"]);
  assert.deepEqual(daVisao("2026-12-12"), [], "sábado não tem lista");
});

// Regra do e-mail (dias_da_edicao): sábado, domingo e feriado nacional entram no próximo dia útil.
test("feriados nacionais: Natal de sexta vai para a segunda 28/12 e 1º/01/2027 para a segunda 04/01", () => {
  const AGORA = Date.parse("2027-01-05T12:00:00-03:00");
  const ed = (id, publicacao) => ({ id, publicacao: `${publicacao}T10:00:00`, encerramento: "2027-03-01T10:00:00" });
  const { contexto, calendario } = criarCalendario([ed("natal", "2026-12-25"), ed("sab", "2026-12-26"), ed("dom", "2026-12-27"),
    ed("seg", "2026-12-28"), ed("ano-novo", "2027-01-01"), ed("sex-santa", "2027-03-26")], { agora: AGORA });
  const daVisao = (dia) => [...vm.runInContext(`bolListaDaVisao(resultados, "${dia}").map((r) => r.id)`, contexto)].sort();
  assert.deepEqual(daVisao("2026-12-28"), ["dom", "natal", "sab", "seg"]);
  assert.deepEqual(daVisao("2027-01-04"), ["ano-novo"]);
  assert.equal(vm.runInContext('bolFeriadoNacional("2027-03-26") && !bolFeriadoNacional("2027-02-09") && !bolFeriadoNacional("2027-05-27")', contexto), true,
    "Sexta-feira Santa é feriado nacional; Carnaval e Corpus Christi não");
  vm.runInContext("bolMesReferencia = new Date(2026, 11, 1); window.__bolRedesenharCalendario();", contexto);
  assert.match(calendario.html, /aria-label="25\/12\/2026: sem boletim/);
  assert.match(calendario.html, /data-dia="2026-12-28"[^>]*aria-label="28\/12\/2026: 4 oportunidade\(s\)"/);
});

// Auditoria 26/12 (E1): o e-mail de quarta avisou o publicado na terça à noite; o link da edição de quarta precisa mostrá-lo.
test("edital recuperado na edição seguinte aparece no dia da edição que o avisou", () => {
  const AGORA = Date.parse("2026-12-16T12:00:00-03:00");
  const ed = (id, publicacao) => ({ id, numeroControlePNCP: id, publicacao, encerramento: "2027-01-30T10:00:00" });
  const { contexto } = criarCalendario([ed("noite", "2026-12-15T21:40:00"), ed("tarde", "2026-12-15T10:00:00"), ed("jornal", "2026-12-15T11:00:00")], { agora: AGORA });
  vm.runInContext(`window.__filtroBoletimEmpresa = "e1";
    window.__bolEdicoesLista = [{ edicao: "2026-12-15", filtro_id: "empresa:e1", numeros: ["tarde"] }, { edicao: "2026-12-16", filtro_id: "empresa:e1", numeros: ["noite"] },
    { edicao: "2026-12-16", filtro_id: "jornal:j1", numeros: ["jornal", "tarde"] }, { edicao: "2026-12-16", filtro_id: "empresa:e2", numeros: ["jornal"] }];`, contexto);
  const daVisao = (dia) => [...vm.runInContext(`bolListaDaVisao(resultados, "${dia}").map((r) => r.id)`, contexto)].sort();
  assert.deepEqual(daVisao("2026-12-16"), ["noite"]);
  assert.deepEqual(daVisao("2026-12-15"), ["jornal", "tarde"], "jornal e edição de outra empresa não movem o edital de dia");
});

// Auditoria 27/12 (regra do dono, pedida mais de 10 vezes): edital de dia passado que vence em breve fica só no Vencendo.
test("dia passado não repete o que hoje está vencendo; revogada sai e suspensa não vence", () => {
  const AGORA = Date.parse("2026-12-27T13:00:00-03:00");
  const ed = (id, encerramento, situacaoCompraNome) => ({ id, publicacao: "2026-12-18T10:00:00", encerramento, situacaoCompraNome });
  const { contexto } = criarCalendario([ed("vence-amanha", "2026-12-28T09:00:00"), ed("longe", "2027-02-01T09:00:00"),
    ed("revogada", "2027-02-01T09:00:00", "Revogada"), ed("suspensa", "2026-12-29T09:00:00", "Suspensa"),
    ed("anulada-vencendo", "2026-12-29T09:00:00", "Anulada")], { agora: AGORA });
  const daVisao = (dia) => [...vm.runInContext(`bolListaDaVisao(resultados, "${dia}", ${AGORA}).map((r) => r.id)`, contexto)].sort();
  assert.deepEqual(daVisao("2026-12-18"), ["longe"]);
  assert.deepEqual(daVisao(vm.runInContext("BOL_VENCENDO", contexto)), ["vence-amanha"]);
});

test("datas sem horário mantêm o dia de publicação no fuso de Manaus", () => {
  const anterior = process.env.TZ;
  process.env.TZ = "America/Manaus";
  try {
    const { contexto, calendario } = criarCalendario([]);
    assert.equal(vm.runInContext('bolChaveDia("2026-09-11")', contexto), "2026-09-11");
    assert.equal(vm.runInContext('bolChaveDia("2026-09-11T02:00:00Z")', contexto), "2026-09-10");
    assert.equal(vm.runInContext('bolChaveDia("inválida")', contexto), null);
    assert.match(calendario.html, /data-dia="2026-09-11"[^>]*aria-label="11\/09\/2026:/);
    calendario.dias.find((dia) => dia.dataset.dia === "2026-09-11").click();
    assert.match(calendario.html, /Mostrando os editais novos de 11\/09\/2026/);
  } finally {
    if (anterior === undefined) delete process.env.TZ;
    else process.env.TZ = anterior;
  }
});

test("todos os dias reais são botões acessíveis, incluindo dias sem dados", () => {
  const { calendario } = criarCalendario([]);
  assert.equal([...calendario.html.matchAll(/<button\b[^>]*class="bol-cal-dia\b/g)].length, 30);
  // Setembro/2026: 22 dias de semana menos o feriado de 7/09 = 21 dias com boletim (os outros ficam desabilitados).
  assert.equal([...calendario.html.matchAll(/<button\b[^>]*data-dia=/g)].length, 21);
  assert.match(calendario.html, /aria-pressed="false"/);
});

test("edições viram etiquetas no dia, verdes quando todas as licitações foram lidas", () => {
  const { contexto, calendario } = criarCalendario([]);
  vm.runInContext(`escapeHtml = String; lerConjunto = () => new Set(["A", "B"]);
    window.__bolEdicoesLista = [
      { id: "e1", edicao: "2026-09-10", numero: 1744, quantidade: 2, numeros: ["A", "B"], empresa: "X", filtro_nome: "principal" },
      { id: "e2", edicao: "2026-09-10", numero: 1745, quantidade: 3, numeros: ["A", "C"] }];
    window.__bolRedesenharCalendario();`, contexto);
  // Duas edições no mesmo dia: uma etiqueta só (a última). Sem edital publicado no dia, a etiqueta não tem número.
  assert.doesNotMatch(calendario.html, /Boletim 1744/);
  assert.match(calendario.html, /class="bol-cal-edicao nova"[^>]*>Boletim 1745</);
  assert.match(calendario.html, /aria-label="Boletim 1745, 0 editais publicados no dia, não lido"/);
  vm.runInContext(`window.__bolEdicoesLista = [{ id: "e1", edicao: "2026-09-10", numero: 1744, quantidade: 2, numeros: ["A", "B"] }];
    window.__bolRedesenharCalendario();`, contexto);
  assert.match(calendario.html, /class="bol-cal-edicao lida"[^>]*>✓ Boletim 1744</);
});

// Ao vivo, 14/12: dia 14 mostrava 4 na lista e "Boletim 1101 · 10" no selo (o e-mail conta também editais de outros dias).
test("o selo do dia mostra o mesmo número da lista do dia e clicar nele escolhe o dia no calendário", () => {
  const { contexto, calendario, renderizacoes } = criarCalendario([
    { id: "a", publicacao: "2026-09-10T12:00:00", encerramento: ABERTO }, { id: "b", publicacao: "2026-09-10T15:00:00", encerramento: ABERTO },
    { id: "c", publicacao: "2026-09-08T12:00:00", encerramento: ABERTO },
  ]);
  vm.runInContext(`escapeHtml = String; lerConjunto = () => new Set();
    window.__bolEdicoesLista = [{ id: "e8", edicao: "2026-09-08", numero: 1060, quantidade: 12, numeros: ["c", "x"] },
      { id: "e10", edicao: "2026-09-10", numero: 1070, quantidade: 22, numeros: ["a"] }];
    window.__bolRedesenharCalendario();`, contexto);
  assert.match(calendario.html, />Boletim 1060 · 1</);
  assert.match(calendario.html, />Boletim 1070 · 2</);
  assert.doesNotMatch(calendario.html, /· 12<|· 22</);
  calendario.selos["2026-09-08"].click();
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.id), ["c"]);
  assert.match(calendario.html, /data-dia="2026-09-08" aria-pressed="true"/, "o calendário continua na tela, com o dia escolhido");
  assert.match(calendario.html, /bol-cal-dia-badge">1</);
});

// Regra do e-mail (editais_do_dia): sem data de publicação, o edital fica fora de todo dia (só no Vencendo, se vencer logo).
test("edital sem data de publicação não entra em dia nenhum e o número do dia bate com a lista", () => {
  const { calendario, renderizacoes } = criarCalendario([
    { id: "a", publicacao: "2026-09-10T12:00:00", encerramento: ABERTO },
    { id: "sem-pub", publicacao: null, encerramento: ABERTO },
  ]);
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.id), ["a"]);
  assert.match(calendario.html, /data-dia="2026-09-10"[^>]*aria-label="10\/09\/2026: 1 oportunidade\(s\)"/);
  assert.match(calendario.html, /bol-cal-dia-badge">1</);
});

test("dia futuro não é clicável e diz que o boletim ainda não saiu", () => {
  const { contexto, calendario } = criarCalendario([]);
  vm.runInContext("bolMesReferencia = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1); window.__bolRedesenharCalendario();", contexto);
  assert.equal(calendario.dias.length, 0, "nenhum dia do mês que vem tem data-dia (botão de escolher)");
  assert.match(calendario.html, /disabled aria-label="[^"]+: o boletim desse dia ainda não saiu"/);
});

// Ao vivo, 14/12: em novembro o dia 24 mostrava 0, embora o e-mail daquele dia tivesse 10 editais (já encerrados).
test("dia passado mostra o que saiu nele pelas edições guardadas, inclusive encerrados; Vencendo não muda", () => {
  const iso = (dias) => new Date(Date.now() + dias * 86400000).toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" });
  const aberto = { numeroControlePNCP: "aberto", publicacao: `${iso(0)}T09:00:00`, encerramento: `${iso(20)}T10:00:00` };
  const venceLogo = { numeroControlePNCP: "vence", publicacao: `${iso(-5)}T09:00:00`, encerramento: `${iso(2)}T10:00:00` };
  const { contexto, calendario, renderizacoes } = criarCalendario([aberto, venceLogo]);
  // Publicado no sábado 05/09 (segunda 07/09 é feriado): entra no boletim de terça 08/09. Encerrou depois.
  const encerrado = { numeroControlePNCP: "enc", publicacao: "2026-09-05", encerramento: "2026-09-25T10:00:00" };
  // Achado nos itens pelo e-mail, ainda aberto, que a base do painel não trouxe.
  const doEmail = { numeroControlePNCP: "itens", publicacao: `${iso(-1)}T09:00:00`, encerramento: `${iso(30)}T10:00:00` };
  vm.runInContext(`bolChaveDaVisao = "filtro"; window.__bolDefinirHistorico(${JSON.stringify([encerrado, doEmail, { ...aberto, objeto: "cópia do histórico" }])});`, contexto);
  assert.match(calendario.html, /<strong>1<\/strong><span>Vencendo/, "o bloco Vencendo segue só com o aberto que vence");
  vm.runInContext('bolMesReferencia = new Date(2026, 8, 1); window.__bolRedesenharCalendario();', contexto);
  assert.match(calendario.html, /data-dia="2026-09-08"[^>]*aria-label="08\/09\/2026: 1 oportunidade\(s\)"/);
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-08").click();
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.numeroControlePNCP), ["enc"]);
  const diaDoEmail = vm.runInContext(`bolDiaDoEdital(${JSON.stringify(doEmail)})`, contexto);
  assert.ok([...vm.runInContext(`bolListaDaVisao(bolBaseDoCalendario(), "${diaDoEmail}").map((r) => r.numeroControlePNCP)`, contexto)].includes("itens"));
  const doDia = vm.runInContext(`bolListaDaVisao(bolBaseDoCalendario(), bolDiaDoEdital(${JSON.stringify(aberto)})).filter((r) => r.numeroControlePNCP === "aberto")`, contexto);
  assert.equal(doDia.length, 1, "o mesmo edital na base e no histórico aparece uma vez");
  assert.equal(doDia[0].objeto, undefined, "vale o registro da base atual");
});

test("link do e-mail escolhe o dia da edição quando os editais dela chegam", () => {
  const { contexto, calendario, renderizacoes } = criarCalendario([{ id: "a", publicacao: "2026-09-10T12:00:00", encerramento: ABERTO }]);
  vm.runInContext(`bolChaveDaVisao = "filtro"; window.__bolPedirDia("2026-09-04");
    window.__bolDefinirHistorico([{ numeroControlePNCP: "enc", publicacao: "2026-09-04", encerramento: "2026-09-30" }]);`, contexto);
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.numeroControlePNCP), ["enc"]);
  assert.match(calendario.html, /data-dia="2026-09-04" aria-pressed="true"/);
});

test("dia do edital é o de Brasília em qualquer fuso do computador", () => {
  const anterior = process.env.TZ;
  try {
    for (const fuso of ["UTC", "Asia/Tokyo", "America/Manaus"]) {
      process.env.TZ = fuso;
      const { contexto } = criarCalendario([]);
      // 01:00 UTC de 11/12 = 22:00 de 10/12 em Brasília.
      assert.equal(vm.runInContext('bolChaveDia("2026-12-11T01:00:00Z")', contexto), "2026-12-10", fuso);
      assert.equal(vm.runInContext('bolChaveDia("2026-12-10T23:30:00")', contexto), "2026-12-10", fuso);
      assert.equal(vm.runInContext('bolChaveDia("2026-12-31")', contexto), "2026-12-31", fuso);
    }
  } finally {
    if (anterior === undefined) delete process.env.TZ;
    else process.env.TZ = anterior;
  }
});

test("o calendário não posiciona edital sem data de publicação pela data de abertura", () => {
  const resultados = [{ publicacao: null, encerramento: "2026-10-15", fonte: "SENAC/AM" }];
  const { contexto, renderizacoes } = criarCalendario(resultados);
  const dias = vm.runInContext("[...bolAgruparPorDia(bolResultadosCompletos).keys()]", contexto);
  assert.equal(dias.length, 0);
  assert.equal(renderizacoes.at(-1).lista.length, 0, "sem dia publicado nenhum, a visão do dia fica vazia");
});

// QA, 02/12: o dia escolhido ficava preso num dia sem editais depois de trocar empresa/filtro ou de virar o dia.
test("dia escolhido sem editais nos dados novos volta ao dia mais recente; escolha automática acompanha", () => {
  const { contexto, calendario, renderizacoes } = criarCalendario([
    { id: "a", publicacao: "2026-09-10T12:00:00", encerramento: ABERTO }, { id: "b", publicacao: "2026-09-08T12:00:00", encerramento: ABERTO },
  ]);
  const ids = () => [...renderizacoes.at(-1).lista.map((r) => r.id)];
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-08").click();
  assert.deepEqual(ids(), ["b"]);
  // Mesma empresa, dado novo que ainda tem o dia 8: a escolha manual fica.
  vm.runInContext('renderizarBoletimComCalendario([{ id: "a", publicacao: "2026-09-10T12:00:00", encerramento: ABERTO }, { id: "b", publicacao: "2026-09-08T12:00:00", encerramento: ABERTO }, { id: "c", publicacao: "2026-09-11T12:00:00", encerramento: ABERTO }], "")', contexto);
  assert.deepEqual(ids(), ["b"]);
  // Outra empresa: o dia 8 não tem nada; volta ao mais recente dela.
  vm.runInContext('renderizarBoletimComCalendario([{ id: "x", publicacao: "2026-09-09T12:00:00", encerramento: ABERTO }], "")', contexto);
  assert.deepEqual(ids(), ["x"]);
  // Escolha automática acompanha o dia novo (aba aberta de um dia para o outro).
  vm.runInContext('renderizarBoletimComCalendario([{ id: "x", publicacao: "2026-09-09T12:00:00", encerramento: ABERTO }, { id: "y", publicacao: "2026-09-12T12:00:00", encerramento: ABERTO }], "")', contexto);
  assert.deepEqual(ids(), ["y"]);
  // Troca de filtro / edições recarregadas: volta ao mais recente mesmo com escolha manual válida.
  calendario.dias.find((dia) => dia.dataset.dia === "2026-09-09").click();
  assert.deepEqual(ids(), ["x"]);
  vm.runInContext("window.__bolVoltarAoDiaMaisRecente()", contexto);
  assert.deepEqual(ids(), ["y"]);
});

test("Vencendo usa a abertura/sessão quando não há fim de propostas (fontes extras)", () => {
  const amanha = new Date(Date.now() + 86400000).toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" });
  const ontem = new Date(Date.now() - 86400000).toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" });
  const { contexto } = criarCalendario([
    { id: "sesc", publicacao: `${ontem}T09:00:00`, encerramento: null, dataSessao: amanha },
    { id: "sem-prazo", publicacao: `${ontem}T09:00:00`, encerramento: null },
  ]);
  assert.deepEqual([...vm.runInContext("bolListaDaVisao(resultados, BOL_VENCENDO).map((r) => r.id)", contexto)], ["sesc"]);
  assert.match(vm.runInContext("montarCartaoVencendo(resultados, false)", contexto), /<strong>1<\/strong>/);
});

// Dono, 14/12: SENAC/AM sem data de publicação, vencendo em 3 dias, aparecia no boletim do dia ("Vence em 3 dias").
test("edital sem data de publicação que vence em até 7 dias fica só no bloco Vencendo", () => {
  const iso = (dias) => new Date(Date.now() + dias * 86400000).toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" });
  const novo = { id: "novo", publicacao: `${iso(0)}T09:00:00`, encerramento: `${iso(20)}T10:00:00` };
  const semDataVence = { id: "senac", publicacao: null, encerramento: iso(3), fonte: "SENAC/AM" };
  const { elementos, renderizacoes } = criarCalendario([novo, semDataVence]);
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.id), ["novo"]);
  elementos.get("bol-vencendo").click();
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.id), ["senac"]);
});

// Dono, 14/12: boletim é de segunda a sexta; a rodada de sexta que o GitHub soltou no sábado (12/12) vai para a sexta.
test("edição gravada no sábado ou domingo aparece na sexta anterior", () => {
  const { contexto, calendario } = criarCalendario([]);
  vm.runInContext(`escapeHtml = String; lerConjunto = () => new Set();
    bolMesReferencia = new Date(2026, 11, 1);
    window.__bolEdicoesLista = [
      { id: "sab", edicao: "2026-12-12", numero: 1092, quantidade: 11, numeros: ["A"] },
      { id: "dom", edicao: "2026-12-13", numero: 1093, quantidade: 1, numeros: ["B"] },
      { id: "sex", edicao: "2026-12-11", numero: 1084, quantidade: 12, numeros: ["C"] }];
    window.__bolRedesenharCalendario();`, contexto);
  const celula = (dia) => calendario.html.split(`aria-label="${dia}: `)[1].split("bol-cal-celula")[0];
  // Uma etiqueta por dia: a última rodada (ao vivo, 14/12, o dia 11 tinha "Boletim 1092" e "Boletim 1084" lado a lado).
  assert.match(celula("11/12/2026"), /Boletim 1093/);
  for (const n of ["1084", "1092"]) assert.doesNotMatch(calendario.html, new RegExp(`Boletim ${n}`));
  assert.doesNotMatch(celula("12/12/2026"), /Boletim/);
  assert.doesNotMatch(celula("13/12/2026"), /Boletim/);
});

// Ao vivo, 14/12 (HCM): o pregão de Itacoatiara aparecia no PNCP (cartão 5) e no Diário Oficial da União (cartão 6).
test("mesmo edital no PNCP e no Diário Oficial aparece uma vez (o do PNCP) e o dia conta uma vez", () => {
  const objeto = "Aquisição de materiais médico-hospitalares para o Hospital Regional José Mendes";
  const pncp = { numeroControlePNCP: "04241980000150-1-000034/2026", publicacao: "2026-09-10T09:00:00", encerramento: ABERTO,
    objeto, uf: "AM", municipio: "Itacoatiara", orgao: "MUNICIPIO DE ITACOATIARA", numeroCompra: "034", anoCompra: 2026 };
  const dou = { numeroControlePNCP: "fonte:dou:123", fonte: "Diário Oficial da União", publicacao: "2026-09-10", encerramento: ABERTO,
    objeto: "AQUISIÇÃO DE MATERIAIS MÉDICO-HOSPITALARES PARA O HOSPITAL REGIONAL JOSÉ MENDES.", uf: "AM", municipio: "Itacoatiara" };
  const ligado = { numeroControlePNCP: "fonte:dou:9", fonte: "Diário Oficial da União", publicacao: "2026-09-10", encerramento: ABERTO,
    objeto: "Texto do aviso diferente", uf: "AM", numeroControlePncpVinculado: pncp.numeroControlePNCP, vinculoRegra: 2 };
  // Objeto curto e genérico de outro município, e um de mesmo objeto mas com outro número: são editais diferentes.
  const generico = { numeroControlePNCP: "fonte:dou:7", fonte: "Diário Oficial da União", publicacao: "2026-09-10", encerramento: ABERTO,
    objeto: "Material de expediente", uf: "AM", municipio: "Parintins" };
  const pncpGenerico = { ...generico, numeroControlePNCP: "x-1-000001/2026", fonte: undefined, municipio: "Parintins" };
  const outroNumero = { ...dou, numeroControlePNCP: "fonte:dou:55", numeroCompra: "35", anoCompra: 2026 };
  const { calendario, renderizacoes } = criarCalendario([pncp, dou, ligado, generico, pncpGenerico, outroNumero]);
  assert.deepEqual(renderizacoes.at(-1).lista.map((r) => r.numeroControlePNCP).sort(),
    [pncp.numeroControlePNCP, "fonte:dou:55", "fonte:dou:7", "x-1-000001/2026"].sort());
  assert.match(calendario.html, /bol-cal-dia-badge">4</);
});

// Ao vivo, 14/12 (HCM, depois do dfd6bd2): duplicados entre duas fontes fora do PNCP passavam.
test("duplicado entre fontes fora do PNCP: texto continuado, travessão e lado sem município; números diferentes não juntam", () => {
  const ab = { encerramento: ABERTO };
  const amajariObjeto = "CONTRATAÇÃO DE EMPRESA ESPECIALIZADA EM OBRA DE ENGENHARIA PARA EXECUÇÃO DE UM LABORATÓRIO MUNICIPAL DE MALÁRIA NA VILA NOVA/TRAIRÃO, NO MUNICIPIO DE AMAJARI – RR";
  const amajariMunicipal = { ...ab, numeroControlePNCP: "fonte:diario-mun-amr:0B9A6B7F", fonte: "Diário Municipal", publicacao: "2026-12-02",
    objeto: amajariObjeto, orgao: "Prefeitura Municipal de Amajarí", municipio: "Amajarí", uf: "RR", link: "https://www.diariomunicipal.com.br/amr/materia/0B9A6B7F" };
  const amajariDou = { ...ab, numeroControlePNCP: "fonte:dou:308", fonte: "Diário Oficial da União", publicacao: "2026-12-02", uf: "RR",
    objeto: amajariObjeto.replace("AMAJARI – RR", "AMAJARI - RR, CONFORME PROJETOS, MEMORIAIS, PLANILHAS E DEMAIS ANEXOS"),
    link: "https://pesquisa.in.gov.br/imprensa/jsp/visualiza/index.jsp?data=02/12/2026&pagina=308" };
  const moveisObjeto = "REGISTRO DE PREÇOS PARA CONTRATAÇÃO DE PESSOA JURÍDICA PARA FUTUROS E EVENTUAIS FORNECIMENTOS DE EQUIPAMENTOS E MATERIAIS PERMANENTES: MOBILIÁRIO EM GERAL; EQUIPAMENTOS MÉDICO-HOSPITALARES; ELETRODOMÉSTICOS";
  const moveisMunicipal = { ...ab, numeroControlePNCP: "fonte:diario-mun-aam:8D1D02E8", fonte: "Diário Municipal", publicacao: "2026-12-09", uf: "AM",
    objeto: moveisObjeto, orgao: "", link: "https://www.diariomunicipal.com.br/aam/materia/8D1D02E8" };
  const moveisBll = { ...ab, numeroControlePNCP: "fonte:bll:90104", fonte: "BLL Compras", publicacao: "2026-12-08", uf: "AM", objeto: moveisObjeto,
    orgao: "Prefeitura Municipal de Manacapuru", municipio: "Manacapuru", modalidadeNome: "Pregão Eletrônico", numeroCompra: "90.104", anoCompra: 2026 };
  // Eirunepé, 03/12: Concorrência 016/2026 e 017/2026 são editais diferentes (objetos e números diferentes).
  const eirunepe = (numero, objeto) => ({ ...ab, numeroControlePNCP: `fonte:diario-mun-aam:EIR${numero}`, fonte: "Diário Municipal", publicacao: "2026-12-03",
    uf: "AM", municipio: "Eirunepé", orgao: "Prefeitura Municipal de Eirunepé", modalidadeNome: "Concorrência", numeroCompra: numero, anoCompra: 2026, objeto });
  const c16 = eirunepe("016", "CONTRATAÇÃO DE EMPRESA DE ENGENHARIA PARA PAVIMENTAÇÃO EM BLOQUETES DE VIAS URBANAS DO MUNICÍPIO DE EIRUNEPÉ");
  const c17 = eirunepe("017", "CONTRATAÇÃO DE EMPRESA DE ENGENHARIA PARA CONSTRUÇÃO DE ESCOLA MUNICIPAL COM SEIS SALAS NO MUNICÍPIO DE EIRUNEPÉ");
  // Mesmo objeto, números diferentes: continuam dois editais.
  const c18 = eirunepe("018", c17.objeto);
  const { contexto } = criarCalendario([]);
  const ficam = (lista) => [...vm.runInContext(`semDuplicadoEntreFontes(${JSON.stringify(lista)}).map((r) => r.numeroControlePNCP)`, contexto)].sort();
  assert.deepEqual(ficam([amajariDou, amajariMunicipal]), [amajariMunicipal.numeroControlePNCP], "fica o que tem órgão e município");
  assert.deepEqual(ficam([moveisMunicipal, moveisBll]), [moveisBll.numeroControlePNCP], "fica o que tem órgão e número");
  assert.deepEqual(ficam([c16, c17, c18]), [c16, c17, c18].map((r) => r.numeroControlePNCP).sort());
  // Texto de 80+ letras igual: UF diferente não impede (órgão federal publica com a UF da sede); data longe impede.
  assert.equal(ficam([amajariMunicipal, { ...amajariDou, uf: "AM" }]).length, 1);
  assert.equal(ficam([amajariMunicipal, { ...amajariDou, publicacao: "2026-12-20" }]).length, 2);
});

test("dia selecionado: rótulo da semana e badge legíveis sobre o fundo azul", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "painel-design.css"), "utf8");
  assert.match(css, /\.bol-cal-dia\.selecionado \.bol-cal-dia-sem \{ color: rgba\(255, 255, 255, \.85\); \}/);
  assert.match(css, /\.bol-cal-dia\.selecionado \.bol-cal-dia-badge \{ background: #fff; color: var\(--action-strong\); \}/);
});

// Ao vivo, 14/12 (HCM, 04/12): a Polícia Federal publica no PNCP com a UF/município da sede, o DOU com o local da obra.
test("objeto longo igual junta PNCP e DOU mesmo com UF/município diferentes; número diferente continua separando", () => {
  const objeto = "Contratação de pessoa jurídica especializada na execução de obra de engenharia para a reforma de casa funcional do Posto Avançado da Policia Federal em Bonfim/RR, localizada na Rodovia BR-401, s/nº, na fronteira Brasil/Guiana";
  const pncp = { encerramento: ABERTO, numeroControlePNCP: "00394494000136-1-000068/2026", publicacao: "2026-12-04", uf: "DF", municipio: "Brasília",
    orgao: "Polícia Federal", modalidadeNome: "Concorrência - Eletrônica", numeroCompra: "68", anoCompra: 2026, objeto };
  const dou = { encerramento: ABERTO, numeroControlePNCP: "fonte:dou:bonfim", fonte: "Diário Oficial da União", publicacao: "2026-12-04", uf: "RR",
    municipio: "Bonfim", objeto: `${objeto.toUpperCase()}.` };
  const { contexto } = criarCalendario([]);
  const ficam = (lista) => [...vm.runInContext(`semDuplicadoEntreFontes(${JSON.stringify(lista)}).map((r) => r.numeroControlePNCP)`, contexto)];
  assert.deepEqual(ficam([dou, pncp]), [pncp.numeroControlePNCP]);
  assert.equal(ficam([pncp, { ...dou, numeroCompra: "69", anoCompra: 2026 }]).length, 2);
  // Objeto curto (menos de 80 letras) em UF diferente continua separado.
  const curto = "Reforma de casa funcional do Posto Avançado da Policia Federal em Bonfim";
  assert.equal(ficam([{ ...pncp, objeto: curto }, { ...dou, objeto: curto }]).length, 2);
});
