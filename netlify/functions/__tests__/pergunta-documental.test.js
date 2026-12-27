const test = require('node:test');
const assert = require('node:assert/strict');
const { prepararFontesPergunta, formatarRespostaDocumental, avisarCobertura } = require('../_pergunta_documental');
const fonte = '--- Edital.pdf ---\n[Página 3]\nPrazo para propostas: 06/11/2026 às 08:00.\n--- TR.pdf ---\n[Página 14]\nEntrega em 10 dias após ordem de fornecimento.';
test('seleção conserva documento e página mesmo quando prioriza o fim da fonte', () => {
  const { fontes, selecaoParcial } = prepararFontesPergunta(fonte, 'Entrega e fornecimento', 200);
  const tr = fontes.find((f) => f.documento === 'TR.pdf');
  assert.equal(tr.pagina, '14'); assert.equal(selecaoParcial, true);
  const r = formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id: tr.id, trecho: tr.texto }] }), fontes);
  assert.match(r, /Entrega em 10 dias.*\n\[TR.pdf, página 14\]/);
});
test('recusa trocar fonte de trecho existente e não exibe narrativa adicional da IA', () => {
  const { fontes } = prepararFontesPergunta(fonte, 'Entrega');
  const entrada = { naoLocalizado: false, evidencias: [{ id: 'F1', trecho: fontes[1].texto }], resposta: 'Texto inventado' };
  assert.equal(formatarRespostaDocumental(JSON.stringify(entrada), fontes), null);
  entrada.evidencias[0].id = 'F2';
  assert.doesNotMatch(formatarRespostaDocumental(JSON.stringify(entrada), fontes), /inventado/);
});
test('ausência de informação é delimitada e resposta inválida não é sucesso', () => {
  const { fontes } = prepararFontesPergunta(fonte, 'Banco');
  assert.match(formatarRespostaDocumental('{"naoLocalizado":true,"evidencias":[]}', fontes), /não comprova que ela inexista/);
  for (const valor of ['', 'null', '{}', '{"naoLocalizado":false,"evidencias":[]}', '{"naoLocalizado":true,"evidencias":[{}]}']) assert.equal(formatarRespostaDocumental(valor, fontes), null);
});
test('aviso de seleção e de leitura parcial não depende do modelo', () => {
  assert.match(avisarCobertura('Trecho validado', true, true), /leitura.*parcial[\s\S]*seleção[\s\S]*Trecho validado/i);
});
test('documento sem paginação nem cláusulas continua verificável, sem página inventada', () => {
  const { fontes } = prepararFontesPergunta('--- Aviso.txt ---\nEntrega em dez dias após ordem de compra.', 'Entrega');
  assert.equal(fontes.length, 1); assert.equal(fontes[0].documento, 'Aviso.txt');
  const r = formatarRespostaDocumental(JSON.stringify({ naoLocalizado: false, evidencias: [{ id: fontes[0].id, trecho: fontes[0].texto }] }), fontes);
  assert.match(r, /\[Aviso.txt\]/); assert.doesNotMatch(r, /página/);
});

// Regressão 27/12/2026 (Tabatinga 026/2026): "Comparar com o termo de referência" manda ~35 termos e o
// Cloudflare grátis (10 ms de CPU) devolvia 502. Agora todos os termos contam numa passada só por página.
test('pergunta longa da comparação com o TR (nomes dos itens na 1ª linha): limita os termos e acha a página do item', () => {
  const comum = 'Quantidade unidade especificação descrição complementar marca indicada item termo referência sistema. ';
  const paginas = Array.from({ length: 80 }, (_, i) => `[Página ${i + 1}]\n${comum.repeat(30)}${i === 57 ? 'ABACATE Formato esferóide, casca verde. ' : ''}`);
  const texto = `--- TR.pdf ---\n${paginas.join('\n')}`;
  const pergunta = 'Itens: ABACATE\nCompare cada item abaixo com o Termo de Referência e o edital (não com o sistema). Para cada item, cite o trecho do TR e informe: quantidade, unidade, especificação ou descrição complementar e marca exigida ou indicada. Aponte toda divergência com a descrição abaixo. Se o item não estiver no TR, responda "não encontrado no TR". Não invente dados.\nItens (como aparecem no sistema):\n- item 1: ABACATE | quantidade 300 KG';
  const { fontes } = prepararFontesPergunta(texto, pergunta, 3500);
  assert.ok(fontes.some((f) => f.pagina === '58' && f.texto.includes('ABACATE')), fontes.map((f) => f.pagina).join());
});


test('palavras de instrução não tomam o lugar do assunto: acha a garantia e a visita (revisão 27/12)', () => {
  const enche = 'O contratado observará as normas vigentes e as disposições deste instrumento para cada empresa participar. ';
  const temas = { 20: 'A garantia contratual será de 5% do valor do contrato.', 41: 'A visita técnica é facultativa.' };
  const texto = `--- Edital.pdf ---\n${Array.from({ length: 60 }, (_, i) => `[Página ${i + 1}]\n${enche.repeat(20)} ${temas[i + 1] || ''}`).join('\n')}`;
  const pags = (q) => prepararFontesPergunta(texto, q, 5000).fontes.map((f) => f.pagina);
  assert.ok(pags('Para participar deste pregão a empresa precisa apresentar alguma coisa a mais, e qual o valor da garantia contratual?').includes('20'));
  assert.ok(pags('O edital fala alguma coisa sobre pagamento, garantia, multa por atraso e visita técnica?').includes('41'));
});

test('nomes de item com 3 letras (SAL, OVO) da linha "Itens:" buscam como palavra inteira', () => {
  const texto = '--- TR.pdf ---\n[Página 1]\n' + 'Salário e universal. '.repeat(30) + '\n[Página 2]\n' + 'Texto comum. '.repeat(30) + 'Item 14: SAL refinado iodado. Item 15: OVO branco.';
  const { fontes } = prepararFontesPergunta(texto, 'Itens: SAL; OVO\nCompare cada item abaixo com o Termo de Referência.', 400);
  assert.equal(fontes[0].pagina, '2');
});

test('página no formato do robô vai inteira: item fora de cláusula numerada não some (TR de Tabatinga, 27/12)', () => {
  const pagina = (n, corpo) => `--- anexo.zip/tr.pdf, página ${n} ---\nPREFEITURA MUNICIPAL\n${corpo}`;
  const texto = [pagina(1, '1. DO OBJETO\n1.1. Aquisição de gêneros. '.repeat(5)),
    pagina(2, 'enfermidades e sujidades.\n\n    ACHOCOLATADO                   EM       PÓ\n    Composição Básica: açúcar, cacau\n3. DAS OBRIGAÇÕES\n3.1. Entregar.')].join('\n');
  const { fontes } = prepararFontesPergunta(texto, 'Itens: ACHOCOLATADO\nCompare cada item.', 2000);
  const achou = fontes.find((f) => /ACHOCOLATADO/.test(f.texto));
  assert.ok(achou, 'a linha do item sumiu da busca');
  assert.equal(achou.documento, 'anexo.zip/tr.pdf');
  assert.equal(achou.pagina, '2');
});

test('pergunta com mais de 40 termos: nome do item e tema forte entram mesmo no fim da pergunta (revisão 27/12)', () => {
  const enche = Array.from({ length: 60 }, (_, i) => `palavra${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}x`).join(' ');
  const texto = `--- Edital.pdf ---\n[Página 1]\n${'Texto comum do edital. '.repeat(40)}\n[Página 2]\n${'Texto comum do edital. '.repeat(40)} A garantia contratual será de 5%.\n[Página 3]\n${'Texto comum do edital. '.repeat(40)} Item 9: ACHOCOLATADO em pó.`;
  const pags = (q) => prepararFontesPergunta(texto, q, 1500).fontes.map((f) => f.pagina);
  assert.ok(pags(`${enche} e qual a garantia?`).includes('2'));
  assert.ok(pags(`Itens: ACHOCOLATADO\n${enche}`).includes('3'));
});

test('termo contido em outro mais longo também conta (garantia dentro de seguro-garantia)', () => {
  const texto = `--- Edital.pdf ---\n[Página 1]\n${'Texto comum do edital. '.repeat(40)}\n[Página 2]\n${'Texto comum do edital. '.repeat(40)} Aceita-se seguro-garantia ou garantias bancárias.`;
  assert.equal(prepararFontesPergunta(texto, 'Qual garantia?', 800).fontes[0].pagina, '2');
});

test('avisos de cobertura nomeiam o anexo não lido (até 5)', () => {
  const { avisosDeCobertura } = require('../_pergunta_documental');
  const avisos = avisosDeCobertura(true, false, ['A (#1): x', 'B (#2): y', 'C', 'D', 'E', 'F', 'G']);
  assert.match(avisos.join(' '), /Não lido automaticamente: A \(#1\): x; B \(#2\): y; C; D; E; e mais 2\./);
  assert.equal(avisosDeCobertura(false, false).length, 0);
  assert.match(avisosDeCobertura(false, false, [], ['anexos.zip (#1): só de apoio: planilha.xlsx']).join(' '), /Também havia \(planilha\/desenho, não lido\): anexos\.zip \(#1\): só de apoio: planilha\.xlsx\./);
});

test("trechosDosItens: sem citação da IA, mostra a página do TR onde cada item aparece (Tabatinga 27/12)", () => {
  const { trechosDosItens } = require('../_pergunta_documental');
  const fontes = [
    { id: 'F1', documento: 'anexo.zip/edital.pdf', pagina: '3', texto: 'Cláusula geral sem itens. Chave de acesso do sistema.' },
    { id: 'F2', documento: 'anexo.zip/tr.pdf', pagina: '8', texto: 'Produto Nacional. CEBOLA BRANCA In natura, fresca 290 Kg. CHÁ nos sabores camomila 90 Cx.' },
  ];
  const r = trechosDosItens('Itens: CEBOLA BRANCA; CHÁ nos; PEPINO\nCompare…', fontes, '04011805000191-1-000067/2026');
  assert.equal(r.length, 2);
  assert.match(r[0].trecho, /CEBOLA BRANCA In natura/);
  assert.deepEqual([r[0].documento, r[0].pagina], ['anexo.zip/tr.pdf', '8']);
  // "cha" é palavra inteira: não casa com "Chave" da F1.
  assert.match(r[1].trecho, /CHÁ nos sabores/);
  assert.equal(r[1].pagina, '8');
  assert.deepEqual(trechosDosItens('Qual o prazo de entrega?', fontes, null), []);
});
