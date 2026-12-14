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
const codigoFiltro = ["instantePrazo", "prazoEfetivo", "filtrarResultadosDoBoletim"].map(funcaoDoPainel).join("\n")
  + "\nconst MS_DIA = 86400000;\n";

function criarCalendario(resultados) {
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
      return seletor.includes(".tem-dados")
        ? this.dias.filter((dia) => dia.classe.includes("tem-dados")) : this.dias;
    },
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
  const contexto = vm.createContext({
    window: {},
    document: { getElementById(id) { return fixos[id] || elementos.get(id); } },
    renderizarPainelBoletim: (_alvo, lista, aviso, opcoes) => renderizacoes.push({ lista, aviso, opcoes }),
    venceEmAteDias: (iso, limite, agora = Date.now()) => {
      const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? `${iso}T23:59:59-03:00` : iso || "");
      if (!Number.isFinite(ms) || ms < agora) return false;
      return Math.floor((ms - 3 * 3600000) / 86400000) - Math.floor((agora - 3 * 3600000) / 86400000) <= limite;
    },
    resultados, ABERTO,
  });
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
  const hoje = new Date();
  const iso = (dias) => new Date(hoje.getTime() + dias * 86400000).toLocaleDateString("sv", { timeZone: "America/Sao_Paulo" });
  const novoHoje = { id: "novo", publicacao: `${iso(0)}T09:00:00`, encerramento: `${iso(20)}T10:00:00` };
  const novoVenceLogo = { id: "novo-vence", publicacao: `${iso(0)}T10:00:00`, encerramento: `${iso(2)}T10:00:00` };
  const antigoVenceHoje = { id: "antigo-hoje", publicacao: `${iso(-12)}T09:00:00`, encerramento: iso(0) };
  const antigoVence5 = { id: "antigo-5", publicacao: `${iso(-9)}T09:00:00`, encerramento: `${iso(5)}T10:00:00` };
  const antigoLonge = { id: "antigo-longe", publicacao: `${iso(-9)}T09:00:00`, encerramento: `${iso(30)}T10:00:00` };
  const semPublicacao = { id: "sem-pub", publicacao: null, encerramento: `${iso(25)}T10:00:00` };
  const todos = [novoHoje, novoVenceLogo, antigoVenceHoje, antigoVence5, antigoLonge, semPublicacao];
  const { contexto, calendario, elementos, renderizacoes } = criarCalendario(todos);
  const ids = () => renderizacoes.at(-1).lista.map((r) => r.id).sort();
  // Abre no dia mais recente: só os publicados nele (e o sem data de publicação), nenhum antigo.
  // Dono, 14/12: mesmo publicado hoje, o que vence em até 7 dias fica só no Vencendo; e o dia não tem selo de prazo.
  assert.deepEqual(ids(), ["novo", "sem-pub"]);
  assert.equal(renderizacoes.at(-1).opcoes.semSeloPrazo, true);
  assert.match(calendario.html, /<strong>3<\/strong><span>Vencendo nos próximos 7 dias/);
  assert.match(calendario.html, /1 vence hoje · 2 até 3 dias/);
  elementos.get("bol-vencendo").click();
  assert.deepEqual(ids(), ["antigo-5", "antigo-hoje", "novo-vence"]);
  assert.equal(renderizacoes.at(-1).opcoes.semSeloPrazo, false);
  assert.match(calendario.html, /bol-vencendo selecionado/);
  // Dia antigo: só o publicado nele, sem os de outros dias.
  const diaAntigo = vm.runInContext(`bolChaveDia(${JSON.stringify(antigoVenceHoje.publicacao)})`, contexto);
  const antigoLongeDia = vm.runInContext(`bolChaveDia(${JSON.stringify(antigoLonge.publicacao)})`, contexto);
  assert.deepEqual(vm.runInContext(`bolListaDaVisao(resultados, ${JSON.stringify(diaAntigo)}).map((r) => r.id)`, contexto), []);
  assert.deepEqual(vm.runInContext(`bolListaDaVisao(resultados, ${JSON.stringify(antigoLongeDia)}).map((r) => r.id)`, contexto), ["antigo-longe"]);
  for (const visao of [iso(0), diaAntigo]) {
    const lista = vm.runInContext(`bolListaDaVisao(resultados, ${JSON.stringify(visao)})`, contexto);
    assert.ok(lista.every((r) => !r.publicacao || vm.runInContext(`bolChaveDia(${JSON.stringify(r.publicacao)})`, contexto) === visao));
  }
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
  assert.equal([...calendario.html.matchAll(/<button\b[^>]*data-dia=/g)].length, 30);
  assert.match(calendario.html, /aria-pressed="false"/);
});

test("edições viram etiquetas no dia, verdes quando todas as licitações foram lidas", () => {
  const { contexto, calendario } = criarCalendario([]);
  vm.runInContext(`escapeHtml = String; lerConjunto = () => new Set(["A", "B"]);
    window.__bolEdicoesLista = [
      { id: "e1", edicao: "2026-09-10", numero: 1744, quantidade: 2, numeros: ["A", "B"], empresa: "X", filtro_nome: "principal" },
      { id: "e2", edicao: "2026-09-10", numero: 1745, quantidade: 3, numeros: ["A", "C"] }];
    window.__bolRedesenharCalendario();`, contexto);
  assert.match(calendario.html, /class="bol-cal-edicao lida"[^>]*>✓ Boletim 1744 · 2</);
  assert.match(calendario.html, /class="bol-cal-edicao nova"[^>]*>Boletim 1745 · 3</);
  assert.match(calendario.html, /aria-label="Boletim 1745, 3 editais, não lido"/);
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
  const celula = (dia) => calendario.html.split(`data-dia="${dia}"`)[1].split("bol-cal-celula")[0];
  for (const n of ["1084", "1092", "1093"]) assert.match(celula("2026-12-11"), new RegExp(`Boletim ${n}`));
  assert.doesNotMatch(celula("2026-12-12"), /Boletim/);
  assert.doesNotMatch(celula("2026-12-13"), /Boletim/);
});
