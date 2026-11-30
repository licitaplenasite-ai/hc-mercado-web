/* global module */
// Filtro pronto "Credenciamento e chamadas públicas (agricultura familiar/PNAE)". Sem DOM nem rede: o painel
// (busca e boletim) e os robôs dos diários (scripts/fontes/diario_extracao.js, que não pode descartar esses
// avisos como "fomento/OSC") usam este mesmo dicionário. Teste: filtro-agricultura-familiar.test.js.
//
// Onde esses editais saem: no PNCP quase sempre como modalidade 12 (Credenciamento, Lei 14.133 art. 79) ou 8
// (Dispensa, Lei 11.947 art. 14 §1º); às vezes 9 (Inexigibilidade). Nos diários municipais o título é "CHAMADA
// PÚBLICA Nº .../2027" ou "AVISO DE CHAMAMENTO PÚBLICO ... CREDENCIAMENTO".
(function (raiz) {
  "use strict";
  const norm = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ");

  // Termo forte: sozinho já basta (é do mundo da agricultura familiar).
  const FORTE = /agricultur[ao]s?\s+familiar|agricultores?\s+familiar|empreendedor(?:es)?\s+familiar(?:es)?\s+rura|\bpnae\b|alimentacao\s+escolar.{0,80}(?:agricultur|11\.?947|chamada\s+publica)|programa\s+(?:nacional\s+)?de\s+aquisicao\s+de\s+alimentos|\bpaa\b|11\.?947|declaracao\s+de\s+aptidao\s+ao\s+pronaf|\bpronaf\b|\bdap\s*\/\s*caf\b|cadastro\s+nacional\s+da\s+agricultura\s+familiar|projetos?\s+de\s+venda/;
  // Procedimento (chamada pública, credenciamento) só vale junto com alimento: credenciamento sozinho é de
  // clínica, leiloeiro, banco...
  const PROCEDIMENTO = /chamada\s+publica|chamamento\s+publico|credenciamento/;
  const ALIMENTO = /generos?\s+alimenticios?|alimentacao\s+escolar|merenda|hortifrut|frutas|verduras|legumes|hortalicas|polpas?\s+de\s+fruta|farinha\s+de\s+mandioca|pescados?|\bpeixes?\b|\bovos\b|\bmel\b|alimentos/;

  // true quando o texto (objeto, título ou aviso inteiro) é chamada pública/credenciamento de agricultura familiar.
  function casa(texto) {
    const t = norm(texto);
    return FORTE.test(t) || (PROCEDIMENTO.test(t) && ALIMENTO.test(t));
  }

  // Filtro salvo no formato de BuscaAvancada.limparFiltro. palavrasRaw é "qualquer uma" e por substring, então só
  // entram termos que não pegam compra comum ("credenciamento" e "gêneros alimentícios" sozinhos ficam de fora;
  // para eles use casa()). Sem modalidade: o edital pode vir como Credenciamento, Dispensa ou Inexigibilidade.
  const FILTRO = {
    nome: "Credenciamento e chamadas públicas (agricultura familiar/PNAE)",
    palavrasRaw: "agricultura familiar, agricultores familiares, agricultor familiar, empreendedor familiar rural, empreendedores familiares rurais, PNAE, programa de aquisição de alimentos, 11.947, chamada pública, projeto de venda, hortifrutigranjeiros",
    excluir: "",
  };
  // Dicionário para mostrar ao usuário ou ampliar a busca.
  const TERMOS = {
    fortes: ["agricultura familiar", "agricultor familiar", "empreendedor familiar rural", "PNAE", "PAA", "Programa de Aquisição de Alimentos", "Lei 11.947/2009", "DAP/CAF", "Pronaf", "projeto de venda"],
    procedimento: ["chamada pública", "chamamento público", "credenciamento"],
    alimentos: ["gêneros alimentícios", "alimentação escolar", "merenda", "hortifrutigranjeiros", "frutas", "verduras", "legumes", "hortaliças", "polpa de fruta", "farinha de mandioca", "pescado", "ovos", "mel"],
    modalidadesPncp: { 8: "Dispensa", 9: "Inexigibilidade", 12: "Credenciamento" },
  };

  const api = { casa, FILTRO, TERMOS, norm };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.FiltroAgriculturaFamiliar = api;
})(globalThis);
