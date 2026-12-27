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
// Cloudflare grátis (10 ms de CPU) devolvia 502. Só os 8 primeiros termos buscam; a tela põe os nomes dos itens no começo.
test('pergunta longa da comparação com o TR (nomes dos itens na 1ª linha): limita os termos e acha a página do item', () => {
  const comum = 'Quantidade unidade especificação descrição complementar marca indicada item termo referência sistema. ';
  const paginas = Array.from({ length: 80 }, (_, i) => `[Página ${i + 1}]\n${comum.repeat(30)}${i === 57 ? 'ABACATE Formato esferóide, casca verde. ' : ''}`);
  const texto = `--- TR.pdf ---\n${paginas.join('\n')}`;
  const pergunta = 'ABACATE\nCompare cada item abaixo com o Termo de Referência e o edital (não com o sistema). Para cada item, cite o trecho do TR e informe: quantidade, unidade, especificação ou descrição complementar e marca exigida ou indicada. Aponte toda divergência com a descrição abaixo. Se o item não estiver no TR, responda "não encontrado no TR". Não invente dados.\nItens (como aparecem no sistema):\n- item 1: ABACATE | quantidade 300 KG';
  const { fontes } = prepararFontesPergunta(texto, pergunta, 3500);
  assert.ok(fontes.some((f) => f.pagina === '58' && f.texto.includes('ABACATE')), fontes.map((f) => f.pagina).join());
});

test('termos além do teto (8) não buscam: palavra só no fim de uma pergunta longa não escolhe página', () => {
  const texto = `--- TR.pdf ---\n[Página 1]\nCapa do termo de referência. ${'Texto. '.repeat(40)}\n[Página 2]\nABACATE esferóide de primeira. ${'Texto. '.repeat(40)}`;
  const longa = 'compare cada trecho informe quantidade unidade especificacao descricao complementar marca abacate';
  const { fontes } = prepararFontesPergunta(texto, longa, 250);
  assert.equal(fontes[0].pagina, '1'); // empate em zero: ordem do documento
  assert.equal(prepararFontesPergunta(texto, 'abacate', 250).fontes[0].pagina, '2');
});
