/* global module, require, process */
// Regra única de "este edital bate com as palavras do cliente?" (02/12, cobertura do boletim: "caldeira" achava 5 de 37).
// Usada no painel (painel.html, bateComSegmento) e no boletim por e-mail (scripts/boletim_editais.py chama este
// arquivo pelo node, modo linha de comando no fim). Testes: casar-termos.test.js.
//
// Regras:
// - sem acento e sem maiúscula; plural = singular (singular de termos-mercado.js: "pneus", "refeições", "materiais");
// - termo de várias palavras casa quando TODAS as palavras importantes aparecem, em qualquer ordem
//   ("material de limpeza" acha "limpeza: material e produtos"); "de", "para" etc. não contam;
// - palavra inteira: "caldeira" acha "caldeiras", mas NÃO "caldeirão" (panela de cozinha, outro mercado) nem "obra"
//   acha "manobra". Radical (termina em consoante como "aliment", "medic", "farmaceutic") continua valendo como
//   começo de palavra: é assim que os segmentos do cadastro foram escritos (SEGMENTO_PARA_PALAVRAS_CHAVE);
// - sinônimos: termo igual ao nome ou a um gatilho de um tema de termos-mercado.js também procura os termos do tema
//   ("escritório" acha "material de expediente", "uniforme" acha "fardamento");
// - a busca do PNCP (api/search) procura também nos itens; o achado dela é aceito quando o termo é de uma palavra só
//   e tem 3+ letras (confiaNaBusca). Com várias palavras a busca do PNCP traz edital com qualquer uma delas, e termo
//   curto ("ti") bate em sigla e pedaço de palavra lá; nos dois casos vale só a regra acima.
(function (raiz) {
  "use strict";
  const T = typeof module !== "undefined" && module.exports ? require("./termos-mercado.js") : raiz.TermosMercado;

  // "pneus" fica "pneus" no singular de termos-mercado (protege "ônibus"); aqui os dois lados viram "pneu"/"onibu".
  // "lençóis" vira "lencoi" lá; aqui volta a "lencol" (plural -óis de -ol: anzóis, faróis).
  const palavras = (texto) => T.chave(texto).split(" ").filter(Boolean)
    .map((p) => (p.length > 4 ? p.replace(/us$/, "u").replace(/oi$/, "ol") : p));
  // Radical digitado de propósito: 4+ letras terminando em consoante que não fecha palavra em português (r, l, s, z, m).
  const ehRadical = (p) => p.length >= 4 && /[bcdfgjknpqtvxi]$/.test(p);

  // Termos que aparecem em vários temas ("gêneros alimentícios", "credenciamento") ou que sozinhos trazem qualquer
  // compra ("material de consumo") não viram sinônimo: trariam edital de outro mercado.
  const GENERICOS = new Set(["material consumo"]);
  const usoPorTermo = new Map();
  for (const t of T.TEMAS) for (const k of new Set(t.termos.map(T.chave))) usoPorTermo.set(k, (usoPorTermo.get(k) || 0) + 1);
  const TEMAS = T.TEMAS.map((t) => ({
    chaves: new Set([t.tema, ...t.gatilhos].map(T.chave)),
    termos: t.termos.filter((x) => usoPorTermo.get(T.chave(x)) < 3 && !GENERICOS.has(T.chave(x))),
  }));

  function sinonimos(termo) {
    const k = T.chave(termo);
    const achados = new Set();
    if (!k) return [];
    for (const t of TEMAS) if (t.chaves.has(k)) t.termos.forEach((x) => achados.add(x));
    return [...achados].filter((x) => T.chave(x) !== k);
  }

  // Termo -> { termo, alternativas: [[palavra, ...], ...] } (o próprio termo primeiro, depois os sinônimos).
  function prepararTermo(termo) {
    const alternativas = [termo, ...sinonimos(termo)].map(palavras).filter((ps) => ps.length);
    return { termo, alternativas };
  }
  const memo = new Map();
  function preparar(termos) {
    if (termos && termos.preparado) return termos;
    const lista = [...new Set((termos || []).map((t) => String(t || "").trim()).filter(Boolean))];
    const chave = lista.join("\u0001");
    if (!memo.has(chave)) {
      if (memo.size > 50) memo.clear();
      memo.set(chave, Object.assign(lista.map(prepararTermo), { preparado: true }));
    }
    return memo.get(chave);
  }

  function palavraCasa(p, doTexto, listaTexto) {
    if (doTexto.has(p)) return true;
    return ehRadical(p) && listaTexto.some((w) => w.startsWith(p));
  }
  // Primeiro termo do cliente que casa com o texto, ou null.
  function termoQueCasa(texto, termos) {
    const lista = palavras(texto);
    if (!lista.length) return null;
    const doTexto = new Set(lista);
    for (const t of preparar(termos)) {
      if (t.alternativas.some((ps) => ps.every((p) => palavraCasa(p, doTexto, lista)))) return t.termo;
    }
    return null;
  }
  const casa = (texto, termos) => termoQueCasa(texto, termos) !== null;
  const umaPalavra = (termo) => palavras(termo).length === 1;
  const confiaNaBusca = (termo) => { const ps = palavras(termo); return ps.length === 1 && ps[0].length >= 3; };

  // Modo linha de comando (boletim em Python): lê JSON do stdin e escreve JSON no stdout.
  //   { termos, editais: [{ texto, numero }], achados: { termo: [numero] } } -> { indices: [i, ...], buscar: [termo] }
  //   indices: editais que casam pelo texto ou que a busca do PNCP achou por um termo DESTE cliente (confiaNaBusca);
  //   buscar: termos que vale procurar na busca do PNCP.
  // O boletim monta um só "achados" para todos os clientes: achado de termo que não é do cliente não pode entrar.
  function executar(entrada) {
    const termos = preparar(entrada.termos);
    const doCliente = new Set(termos.map((t) => T.chave(t.termo)));
    const achados = new Set();
    for (const [termo, numeros] of Object.entries(entrada.achados || {})) {
      if (doCliente.has(T.chave(termo)) && confiaNaBusca(termo)) (numeros || []).forEach((n) => achados.add(n));
    }
    const indices = [];
    (entrada.editais || []).forEach((e, i) => {
      if ((e.numero && achados.has(e.numero)) || casa(e.texto, termos)) indices.push(i);
    });
    return { indices, buscar: termos.map((t) => t.termo).filter(confiaNaBusca) };
  }

  const api = { palavras, sinonimos, preparar, termoQueCasa, casa, umaPalavra, confiaNaBusca, executar };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
    if (require.main === module) {
      let corpo = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { corpo += c; });
      process.stdin.on("end", () => { process.stdout.write(JSON.stringify(executar(JSON.parse(corpo || "{}")))); });
    }
  } else raiz.CasarTermos = api;
})(typeof window !== "undefined" ? window : globalThis);
