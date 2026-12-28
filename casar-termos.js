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
// - a busca do PNCP (api/search) procura também nos itens; o achado dela é aceito quando o termo tem uma palavra com
//   3+ letras (confiaNaBusca). Termo só curto ("ti") bate em sigla e pedaço de palavra lá: vale só a regra acima.
//   Com várias palavras a busca do PNCP exige TODAS (27/12: "papel xyzqwk" = 0 e "papel a4" = 8 de 23 "papel" no AM);
//   antes se achava que era "qualquer uma" e "papel A4"/"material de escritório" nunca entravam pelos itens.
// - item da compra conta mesmo sendo minoria quando o nome dele traz a expressão de 2+ palavras do cliente na ordem
//   (frase): "Papel sulfite A4, resma" numa compra de 74 itens é venda para quem procura "papel sulfite".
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
  // Auditoria 28/12: "obra" (construtora) trazia "mão de obra terceirizada de limpeza". No casar, "obra" dentro de
  // "mão de obra" não conta, salvo se o próprio termo tem "mão" (quem procura "mão de obra" continua achando).
  const semMaoDeObra = (lista) => lista.filter((p, i) => !(p === "obra" && lista[i - 1] === "mao") && !(p === "mao" && lista[i + 1] === "obra"));
  // Primeiro termo do cliente que casa com o texto, ou null.
  function termoQueCasa(texto, termos) {
    const lista = palavras(texto);
    if (!lista.length) return null;
    const doTexto = new Set(lista);
    const casaCom = (t, conjunto, ordem) => t.alternativas.some((ps) => {
      if (ps.includes("mao")) return ps.every((p) => palavraCasa(p, conjunto, ordem));
      const trecho = semMaoDeObra(ordem);
      const doTrecho = new Set(trecho);
      return ps.every((p) => palavraCasa(p, doTrecho, trecho));
    });
    // 09/12, busca de "eventos": entravam "aquisição de camisetas [...] destinados ao atendimento dos eventos" e
    // "captação de cotas de patrocínio para custeio dos eventos". O termo só de passagem não vale quando:
    // - o órgão está pedindo patrocínio (não compra nada), salvo se o cliente procura patrocínio;
    // - aparece só na finalidade ("destinados a atender...") e o objeto principal já diz outro mercado.
    const plano = String(texto || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    const pedePatrocinio = /cotas? de patrocinio/.test(plano);
    // Como nas etiquetas: o que está entre parênteses é detalhe, não o objeto principal.
    const semParenteses = plano.replace(/\([^)]*\)?/g, " ");
    const corte = semParenteses.search(FIM_DO_OBJETO);
    const principal = corte > 0 || semParenteses !== plano ? palavras(corte > 0 ? semParenteses.slice(0, corte) : semParenteses) : null;
    const principalDizOutroMercado = principal && achadosNoTrecho(principal).size > 0;
    const doPrincipal = principal && new Set(principal);
    for (const t of preparar(termos)) {
      if (!casaCom(t, doTexto, lista)) continue;
      if (pedePatrocinio && !/patrocin/.test(T.chave(t.termo))) continue;
      if (principalDizOutroMercado && !casaCom(t, doPrincipal, principal)) continue;
      return t.termo;
    }
    return null;
  }
  const casa = (texto, termos) => termoQueCasa(texto, termos) !== null;
  // "Não quero ver" e "Precisa ter também" (auditoria 27/12: "ar" derrubava "material hospitalar", "obra" derrubava
  // "mão de obra" por pedaço de palavra, "pneus" não excluía "pneu"): mesma palavra inteira + plural do casa(), sem
  // sinônimos (excluir "escritório" não pode sumir com "material de expediente"). Termo sem palavra útil: false.
  // Expressão é palavra por palavra: excluir "obra" tira também "mão de obra" (tem a palavra "obra").
  function contem(texto, termo) {
    const ps = palavras(termo);
    if (!ps.length) return false;
    const lista = palavras(texto);
    const doTexto = new Set(lista);
    return ps.every((p) => palavraCasa(p, doTexto, lista));
  }
  const umaPalavra = (termo) => palavras(termo).length === 1;
  const confiaNaBusca = (termo) => palavras(termo).some((p) => p.length >= 3);
  // Algum termo de 2+ palavras aparece no texto com as palavras juntas e na ordem (sem sinônimos). Usado no nome do
  // item: "Mesa de escritório ... material" não é "material de escritório"; "Papel sulfite A4" é "papel sulfite".
  function frase(texto, termos) {
    const lista = palavras(texto);
    return (termos || []).some((termo) => {
      const ps = palavras(termo);
      return ps.length > 1 && lista.some((_, i) => i + ps.length <= lista.length
        && ps.every((p, k) => lista[i + k] === p || (ehRadical(p) && lista[i + k].startsWith(p))));
    });
  }

  // Modo linha de comando (boletim em Python): lê JSON do stdin e escreve JSON no stdout.
  //   { termos, editais: [{ texto, numero }], achados: { termo: [numero] } } -> { indices: [i, ...], buscar: [termo] }
  //   indices: editais que casam pelo texto ou que a busca do PNCP achou por um termo DESTE cliente (confiaNaBusca);
  //   buscar: termos que vale procurar na busca do PNCP.
  //   Com "frase": true devolve também frases: [i, ...], os editais (nomes de item) com a expressão inteira (frase()).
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
    const saida = { indices, buscar: termos.map((t) => t.termo).filter(confiaNaBusca) };
    if (entrada.frase) saida.frases = (entrada.editais || []).flatMap((e, i) => (frase(e.texto, entrada.termos) ? [i] : []));
    return saida;
  }

  // Etiquetas de mercado do card (painel, "Encontrar Licitações"). 02/12: a regra antiga achava "obra" dentro de
  // "mão de obra" e contava palavra de passagem ("incluindo transporte, montagem...") igual ao objeto; o credenciamento
  // de sonorização de Urucurituba/AM saía ENGENHARIA, TRANSPORTE e SERVIÇOS GERAIS. Agora:
  // - os temas são os de termos-mercado.js (sem os de modalidade, que não dizem o mercado);
  // - só o objeto principal (antes de "incluindo", "para atender", "conforme"...) dá etiqueta; o resto só desempata;
  // - frase inteira e contígua, a mais longa ganha: "mão de obra" não vira também "obra";
  // - frase que começa pelo verbo do objeto ("locação de veículos") vence frase só de substantivo
  //   ("veículo tipo pick-up", que é da compra) e pesa o dobro;
  // - sem nenhuma frase no objeto principal, o gatilho do tema ("software", "lixo") vale como sinal fraco: 1 etiqueta;
  // - no máximo 2; nenhuma é melhor que uma errada.
  const MODALIDADES = new Set(["Credenciamento", "Pregão", "Dispensa", "Chamada pública", "Concorrência", "RDC",
    "Inexigibilidade", "Registro de preços (SRP)", "Adesão a ata (carona)", "Exclusivo ME/EPP"]);
  const palavrasDeModalidade = new Set(T.TEMAS.filter((t) => MODALIDADES.has(t.tema))
    .flatMap((t) => [t.tema, ...t.gatilhos]).map(T.chave));
  // Termos bons para busca mas que aparecem em objeto de qualquer mercado ("manutenção preventiva e corretiva" de
  // frota, "educação infantil" de merenda de creche, "dedicação exclusiva de mão de obra" de vigilância).
  const NAO_DIZ_O_MERCADO = new Set(["manutencao preventiva corretiva", "educacao infantil", "dedicacao exclusiva mao obra"]);
  // Gatilhos que aparecem em objeto de outro mercado ("sistema de abastecimento de água", "posto de combustível").
  const GATILHO_VAGO = new Set(["sistema", "programa", "projeto", "posto", "auxiliar", "motorista", "app", "nuvem", "oficina"]);
  const VERBOS_DO_OBJETO = new Set(["locacao", "aluguel", "aquisicao", "compra", "contratacao", "prestacao", "servico",
    "fornecimento", "execucao", "licenciamento", "coleta"].map((p) => palavras(p)[0]));
  const frasesDe = (lista, vagas) => [...new Set(lista.map(T.chave))].filter((k) => k && !GENERICOS.has(k)
    && !vagas.has(k) && !palavrasDeModalidade.has(k)).map((k) => palavras(k));
  const TEMAS_ETIQUETA = T.TEMAS.filter((t) => !MODALIDADES.has(t.tema)).map((t) => ({
    etiqueta: t.tema.replace(/\s*\(.*\)$/, "").toUpperCase(),
    frases: frasesDe(t.termos, NAO_DIZ_O_MERCADO),
    gatilhos: frasesDe(t.gatilhos, GATILHO_VAGO),
  }));
  const FIM_DO_OBJETO = /;|\b(incluindo|inclusive|compreendendo|abrangendo|com fornecimento|bem como|conforme|de acordo com|a fim de|para suprir|nas dependencias|(?:para|visando|objetivando|destinad[ao]s?|em)(?: (?:ao|a|o)s?)? atend\w*)\b/;
  const PESO_OBJETO = 3;
  const MAX_ETIQUETAS = 2;

  function achadosNoTrecho(lista, campo = "frases") {
    const achados = [];
    TEMAS_ETIQUETA.forEach((t, ordem) => t[campo].forEach((ps) => {
      for (let i = 0; i + ps.length <= lista.length; i++) {
        if (ps.every((p, k) => lista[i + k] === p || (ehRadical(p) && lista[i + k].startsWith(p)))) {
          achados.push({ ordem, inicio: i, tam: ps.length, verbo: ps.length > 1 && VERBOS_DO_OBJETO.has(ps[0]) });
        }
      }
    }));
    // Frase com o verbo do objeto primeiro, depois a mais longa; mesmo tamanho, o primeiro tema ("alimentação
    // escolar" é da merenda, não da agricultura familiar). Ordenação estável: achados já vêm na ordem dos temas.
    achados.sort((a, b) => b.verbo - a.verbo || b.tam - a.tam);
    const usada = [];
    const contagem = new Map();
    for (const a of achados) {
      if ([...Array(a.tam).keys()].some((k) => usada[a.inicio + k])) continue;
      for (let k = 0; k < a.tam; k++) usada[a.inicio + k] = true;
      contagem.set(a.ordem, (contagem.get(a.ordem) || 0) + (a.verbo ? 2 : 1));
    }
    return contagem;
  }

  function etiquetas(objeto) {
    const texto = String(objeto || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    // O que está entre parênteses é detalhe ("eventos (palco, ..., sanitários)"): vai para o resto.
    const parenteses = (texto.match(/\([^)]*\)?/g) || []).join(" ");
    const semParenteses = texto.replace(/\([^)]*\)?/g, " ");
    const corte = semParenteses.search(FIM_DO_OBJETO);
    const doPrincipal = palavras(corte > 0 ? semParenteses.slice(0, corte) : semParenteses);
    const principal = achadosNoTrecho(doPrincipal);
    if (!principal.size) {
      const fraco = [...achadosNoTrecho(doPrincipal, "gatilhos")].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      return fraco ? [TEMAS_ETIQUETA[fraco[0]].etiqueta] : [];
    }
    const resto = achadosNoTrecho(palavras((corte > 0 ? semParenteses.slice(corte) : "") + " " + parenteses));
    return [...principal.keys()]
      .map((ordem) => ({ ordem, pontos: principal.get(ordem) * PESO_OBJETO + (resto.get(ordem) || 0) }))
      .sort((a, b) => b.pontos - a.pontos || a.ordem - b.ordem)
      .map((x) => TEMAS_ETIQUETA[x.ordem].etiqueta)
      .filter((e, i, l) => l.indexOf(e) === i).slice(0, MAX_ETIQUETAS);
  }

  const api = { palavras, sinonimos, preparar, termoQueCasa, casa, contem, umaPalavra, confiaNaBusca, frase, executar, etiquetas };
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
