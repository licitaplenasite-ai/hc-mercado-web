const assert = require("node:assert/strict");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const C = require("./casar-termos.js");

test("caldeira no texto dos itens casa; caldeirão (panela) não é caldeira", () => {
  assert.ok(C.casa("Lenha de eucalipto para o secador de grãos. Item 2: manutenção de caldeira a lenha", ["caldeira"]));
  assert.ok(C.casa("Aquisição de CALDEIRAS industriais", ["caldeira"]));
  assert.equal(C.casa("Caldeirão de alumínio 50 litros para a cozinha", ["caldeira"]), false);
});

test("plural e singular, acento e maiúscula não importam", () => {
  assert.ok(C.casa("Aquisição de pneus para a frota", ["Pneu"]));
  assert.ok(C.casa("Fornecimento de refeições", ["refeição"]));
  assert.ok(C.casa("MEDICAMENTO DE USO CONTÍNUO", ["medicamentos"]));
  assert.ok(C.casa("materiais elétricos", ["material eletrico"]));
});

test("várias palavras casam em qualquer ordem, sem exigir a frase exata", () => {
  assert.ok(C.casa("Limpeza: material e produtos para as escolas", ["material de limpeza"]));
  assert.ok(C.casa("Aquisição de materiais de higiene e limpeza", ["material de limpeza"]));
  assert.equal(C.casa("Material de construção", ["material de limpeza"]), false);
});

test("sinônimo de termos-mercado.js: escritório acha material de expediente; uniforme acha fardamento", () => {
  assert.ok(C.casa("Aquisição de material de expediente", ["escritório"]));
  assert.ok(C.casa("Fardamento para a guarda municipal", ["uniforme"]));
  // "material de consumo" é genérico demais para virar sinônimo de limpeza
  assert.equal(C.casa("Aquisição de material de consumo", ["material de limpeza"]), false);
});

test("palavra inteira: obra não acha manobra; radical do cadastro continua começo de palavra", () => {
  assert.equal(C.casa("Serviço de manobra de veículos", ["obra"]), false);
  assert.ok(C.casa("Obras de pavimentação", ["obra"]));
  assert.ok(C.casa("Gêneros alimentícios", ["aliment"]));
  assert.ok(C.casa("Medicamentos básicos", ["medicament"]));
});

test("obra solto não casa com mão de obra; mão de obra continua achando (auditoria 28/12)", () => {
  assert.equal(C.casa("Prestação de serviços de mão de obra terceirizada de limpeza", ["obra"]), false);
  assert.equal(C.casa("Mão-de-obra temporária", ["obras"]), false);
  assert.ok(C.casa("Execução de obra de reforma, com fornecimento de mão de obra", ["obra"]));
  assert.ok(C.casa("Prestação de serviços de mão de obra terceirizada", ["mão de obra"]));
  assert.equal(C.termoQueCasa("Mão de obra de limpeza", ["obra", "limpeza"]), "limpeza");
});

test("termo vazio ou só de ligação nunca casa tudo", () => {
  assert.equal(C.casa("qualquer coisa", ["de", ""]), false);
  assert.equal(C.casa("", ["caldeira"]), false);
  assert.equal(C.termoQueCasa("Pneus e caldeiras", ["caneta", "caldeira"]), "caldeira");
});

test("confiaNaBusca: termo com uma palavra de 3+ letras usa o achado da busca do PNCP (várias palavras também)", () => {
  assert.ok(C.confiaNaBusca("caldeiras"));
  // 27/12, RYMO: a busca do PNCP exige todas as palavras; "papel A4" só entrava pelo objeto e o boletim ficava vazio.
  assert.ok(C.confiaNaBusca("material de limpeza"));
  assert.ok(C.confiaNaBusca("papel A4"));
  assert.equal(C.confiaNaBusca("TI"), false);
  assert.equal(C.confiaNaBusca("ti ia"), false);
});

test("frase: expressão de 2+ palavras juntas e na ordem no nome do item (sem acento/caixa/plural)", () => {
  const termos = ["papel sulfite", "papel A4", "material de escritório", "papelaria"];
  assert.ok(C.frase("PAPEL SULFITE A4 tamanho 210x297mm, resma com 500 folhas", termos));
  assert.ok(C.frase("Pacote de papel A4 branco", termos));
  assert.ok(C.frase("Materiais de Escritório diversos", termos));
  // palavras soltas não bastam: a mesa não é "material de escritório"
  assert.equal(C.frase("Mesa de Escritório Especificação técnica: MATERIAL MDF", termos), false);
  // termo de uma palavra não vale como frase (fica na regra dos 20% dos itens)
  assert.equal(C.frase("Papelaria em geral", termos), false);
  assert.equal(C.frase("", termos), false);
});

test("plural -óis: lençóis = lençol", () => {
  assert.ok(C.casa("Aquisição de lençóis hospitalares", ["lençol"]));
  assert.ok(C.casa("Lençol de solteiro", ["lençóis"]));
});

test("linha de comando (boletim em Python): achado do PNCP vale para termo do cliente com palavra de 3+ letras", () => {
  const entrada = {
    termos: ["caldeira", "material de limpeza"],
    editais: [
      { texto: "Lenha para secador", numero: "A" },
      { texto: "Vassouras", numero: "B" },
      { texto: "Material de limpeza", numero: "C" },
      { texto: "Papel", numero: "D" },
    ],
    achados: { caldeira: ["A"], "material de limpeza": ["B"] },
  };
  const saida = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "casar-termos.js")], { input: JSON.stringify(entrada) }));
  assert.deepEqual(saida, { indices: [0, 1, 2], buscar: ["caldeira", "material de limpeza"] });
  // "frase": true devolve também os textos com a expressão inteira (nomes de item, conferência do boletim em Python)
  const comFrase = C.executar({ termos: ["papel sulfite"], frase: true, editais: [{ texto: "Papel sulfite A4" }, { texto: "Sulfite e papel" }] });
  assert.deepEqual(comFrase.frases, [0]);
});

test("achado de termo de OUTRO cliente não entra (achados é um só para todo o boletim)", () => {
  const entrada = { termos: ["pneu"], achados: { caldeira: ["X-1"] }, editais: [{ texto: "servico qualquer", numero: "X-1" }] };
  const saida = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "casar-termos.js")], { input: JSON.stringify(entrada) }));
  assert.deepEqual(saida.indices, []);
  // termo curto do próprio cliente também não confia no PNCP
  assert.deepEqual(C.executar({ termos: ["ti"], achados: { ti: ["X-1"] }, editais: [{ texto: "servico qualquer", numero: "X-1" }] }).indices, []);
  assert.deepEqual(C.executar({ termos: ["Pneus"], achados: { pneus: ["X-1"] }, editais: [{ texto: "x", numero: "X-1" }] }).indices, [0]);
});

// Etiquetas do card (painel, "Encontrar Licitações"): 41 objetos reais do PNCP (busca pública, 02/12) de vários mercados,
// cada um com as etiquetas aceitas. Precisão: nenhuma etiqueta fora das aceitas. A regra antiga acertava 37 de 71.
test("etiquetas: nenhuma etiqueta errada nos objetos reais e quase todos ganham pelo menos uma", () => {
  const casos = require("./scripts/fixtures/etiquetas_objeto.json");
  assert.ok(casos.length >= 25);
  let comEtiqueta = 0;
  for (const c of casos) {
    const obtidas = C.etiquetas(c.objeto);
    assert.ok(obtidas.length <= 2, c.pncp);
    assert.deepEqual(obtidas.filter((e) => !c.aceitas.includes(e)), [], `${c.pncp}: ${obtidas}`);
    if (obtidas.length) comEtiqueta++;
  }
  assert.ok(comEtiqueta / casos.length >= 0.9, `só ${comEtiqueta} de ${casos.length} com etiqueta`);
});

test("etiquetas: credenciamento de sonorização de Urucurituba/AM é EVENTOS, não engenharia/transporte/mão de obra", () => {
  const objeto = "Credenciamento de pessoas jurídicas especializadas para eventual prestação de serviços de sonorização, "
    + "iluminação e locação de equipamentos para eventos diversos, incluindo transporte, montagem, instalação, operação "
    + "técnica, desmontagem e mão de obra especializada, para atendimento das atividades institucionais, culturais, educacionais";
  assert.deepEqual(C.etiquetas(objeto), ["EVENTOS"]);
});

test("etiquetas: mão de obra não vira obra; menção de passagem não etiqueta; vazio sem etiqueta", () => {
  assert.deepEqual(C.etiquetas("Prestação de serviços de vigilância com dedicação exclusiva de mão de obra"), ["VIGILÂNCIA E PORTARIA", "MÃO DE OBRA TERCEIRIZADA"]);
  assert.deepEqual(C.etiquetas("Aquisição de pneus, incluindo transporte e montagem"), ["PNEUS"]);
  assert.deepEqual(C.etiquetas("Aquisição de bens comuns"), []);
  assert.deepEqual(C.etiquetas(""), []);
});

test("etiquetas: locação vence compra; gatilho do tema etiqueta quando não há frase (casos do QA, 02/12)", () => {
  const casos = require("./scripts/fixtures/etiquetas_objeto.json").filter((c) => c.pncp === "qa");
  assert.equal(casos.length, 5);
  for (const c of casos) assert.deepEqual(C.etiquetas(c.objeto), c.aceitas, c.objeto);
  // Gatilho vago não etiqueta sozinho: "sistema" de abastecimento de água não é software.
  assert.deepEqual(C.etiquetas("Manutenção do sistema de bombeamento da estação"), []);
});

test("termo só de passagem não casa: finalidade de outra compra e cota de patrocínio (09/12)", () => {
  const C = require("./casar-termos.js");
  const termos = ["eventos", "sonorização", "tendas"];
  assert.equal(C.casa("REGISTRO DE PREÇOS PARA AQUISIÇÃO DE CAMISETAS, BLUSAS MODELO POLO E COLETES PERSONALIZADOS, DESTINADOS AO ATENDIMENTO DOS PROJETOS, EVENTOS E AÇÕES INSTITUCIONAIS", termos), false);
  assert.equal(C.casa("CREDENCIAMENTO PARA A CAPTAÇÃO DE COTAS DE PATROCÍNIO PARA APOIO NO CUSTEIO DOS EVENTOS PREVISTOS NO CALENDÁRIO DE EVENTOS DO MUNICÍPIO", termos), false);
  assert.equal(C.casa("Captação de cotas de patrocínio para eventos", ["patrocínio"]), true);
  // O que é do mercado continua entrando, com a finalidade depois ou sem mercado claro no objeto principal.
  assert.equal(C.casa("Contratação de serviços de locação de estrutura para eventos, sonorização e iluminação, para atender as necessidades da Câmara", termos), true);
  assert.equal(C.casa("Contratação de empresa especializada para atender os eventos do município", termos), true);
});
