// Auditoria 27/12 da proposta e das declarações: regressões de PDF, Word, CNPJ alfanumérico, exigências, UASG e ME/EPP.
const test=require('node:test');
const assert=require('node:assert/strict');
const AdmZip=require('adm-zip');
const PDF=require('../../../documento-pdf.js');
const doc=require('../_kit_proposta_doc');
const {preparar,exigenciasDoItem}=require('../_kit_documentos');
const {cnpjValido,cnpjFormatado,validarConfirmacao}=require('../_empresa_identificacao');
const {obterModelo}=require('../../../declaracoes-modelos.js');

// pdf-lib de mentira: registra cada texto desenhado com página, posição e tamanho (largura = 0,5 em por caractere).
function pdfLibFalso(){
 const paginas=[];
 const fonte={widthOfTextAtSize:(t,s)=>String(t).length*s*0.5};
 const PDFLib={rgb:()=>({}),StandardFonts:{},PDFDocument:{create:async()=>({setTitle(){},setAuthor(){},setCreator(){},setLanguage(){},embedFont:async()=>fonte,
  addPage(){const p={textos:[],drawText(t,o){p.textos.push({t,...o});},drawRectangle(){},drawLine(){},drawImage(){}};paginas.push(p);return p;},getPages:()=>paginas,save:async()=>paginas})}};
 return {PDFLib,paginas};
}
const DESCRICAO=Array.from({length:450},(_,k)=>`palavra${k}`).join(' ').slice(0,3990)+' ≥ 10\r\nfim';
const documento=(linhas,total='1.016.333,40')=>({titulo:'Proposta',emitente:{nome:'Empresa QA',linhas:['CNPJ 12.ABC.345/01DE-35']},rodape:'Empresa QA',
 blocos:[{t:'itens',linhas,extensos:linhas.map(()=>'um real'),total,extenso:'um milhão',lotes:[]}]});

test('PDF: descrição de ~4.000 caracteres quebra entre páginas, sem texto abaixo da margem, e repete o cabeçalho da tabela',async()=>{
 const {PDFLib,paginas}=pdfLibFalso();
 await PDF.gerarPdf(PDFLib,documento([['1',DESCRICAO,'10','UN','Marca X','1.000,00','10.000,00']]),null);
 assert.ok(paginas.length>=2,'a linha continua na página seguinte');
 const corpo=paginas.flatMap(p=>p.textos).filter(t=>t.y>44);// rodapé fica em y=32
 assert.ok(corpo.every(t=>t.y>=62-2),'nada desenhado abaixo da margem inferior');
 const desenhado=corpo.map(t=>t.t).join(' ');
 for(const w of ['palavra0','palavra200',DESCRICAO.split(' ').at(-3),'fim'])assert.ok(desenhado.includes(w),w);
 assert.ok(paginas.filter(p=>p.textos.some(t=>t.t==='Descrição')).length>=2,'cabeçalho repetido');
 assert.ok(desenhado.includes('>= 10')&&!/\?/.test(desenhado),'≥ vira >= e CRLF não vira "?"');
});

test('PDF: valor a partir de R$ 1.000.000,00 nunca quebra; fonte diminui só quando não cabe',async()=>{
 const {PDFLib,paginas}=pdfLibFalso();
 await PDF.gerarPdf(PDFLib,documento([['1','Item','1','UN','M','1.016.333,40','1.016.333,40'],['2','Item','1','UN','M','1','123.456.789.012,40']],'123.457.805.345,80'),null);
 const textos=paginas.flatMap(p=>p.textos).map(t=>t.t);
 for(const v of ['1.016.333,40','123.456.789.012,40','123.457.805.345,80'])assert.ok(textos.includes(v),`${v} inteiro numa linha só`);
 const grande=paginas.flatMap(p=>p.textos).find(t=>t.t==='123.456.789.012,40');
 assert.ok(grande.size<8.5,'número que não cabe ganha fonte menor');
});

test('PDF: texto normalizado antes do filtro da fonte (≥ ≤ Ω, CRLF, acento decomposto)',()=>{
 assert.equal(PDF.seguro('≥ 5 ≤ 9 10 Ω ± µ ² ³'),'>= 5 <= 9 10 ohm ± µ ² ³');
 assert.equal(PDF.seguro('e\u0301'),'é');
 const fonte={widthOfTextAtSize:(t,s)=>t.length*s*0.5};
 assert.deepEqual(PDF.quebrar('linha 1\r\nlinha 2\rlinha 3',fonte,10,500),['linha 1','linha 2','linha 3']);
});

test('Word: colunas de valor cabem R$ 1.016.333,40 sem quebrar; linha longa pode quebrar entre páginas',()=>{
 assert.equal(doc.COLUNAS.reduce((a,c)=>a+c[1],0),9468);
 assert.ok(doc.COLUNAS[6][1]>=1400);
 assert.equal(doc.tamanhoNumero('1.016.333,40',1400,18),18);
 assert.ok(doc.tamanhoNumero('123.456.789.012,40',1400,18)<18);
 const d=documento([['1',DESCRICAO,'10','UN','Marca X','1.000,00','10.000,00'],['2','Curta','1','UN','M','1,00','1,00']]);
 const xml=new AdmZip(doc.docxDosBlocos(d)).readAsText('word/document.xml');
 const linhas=xml.split('<w:tr>');
 const longa=linhas.find(l=>l.includes('palavra10 ')),curta=linhas.find(l=>l.includes('Curta'));
 assert.doesNotMatch(longa,/^<w:trPr><w:cantSplit\/>/);
 assert.match(curta,/^<w:trPr><w:cantSplit\/>/);
 assert.match(xml,/1\.016\.333,40/);
});

test('CNPJ alfanumérico: DV pelo algoritmo da Receita, formato 12.ABC.345/01DE-35, letras não somem',()=>{
 assert.equal(cnpjValido('12ABC34501DE35'),true);
 assert.equal(cnpjValido('12.abc.345/01de-35'),true);
 assert.equal(cnpjValido('12ABC34501DE36'),false);
 assert.equal(cnpjValido('12345678000195'),true);
 assert.equal(cnpjValido('11111111111111'),false);
 assert.equal(cnpjFormatado('12abc34501de35'),'12.ABC.345/01DE-35');
 const ctx={userId:'u',empresa:{id:'e',razao_social:'Empresa QA',cnpj:'12ABC34501DE35'},processo:{numero:'1/2026',orgao:'Órgão',uasg:'158142'},perfil:{dados_confirmados:{endereco:'Rua A',representante:'Ana',cargo:'Sócia'}},itens:[]};
 const r=preparar(ctx,{tipo:'declaracao',declaracao:{titulo:'Declaração',texto:'A {{razao_social}}, CNPJ {{cnpj}}, declara.'}});
 assert.match(r.previa.texto,/CNPJ 12\.ABC\.345\/01DE-35, declara/);
 assert.match(r.previa.texto,/UASG 158142/,'UASG no destinatário quando existir');
 assert.throws(()=>validarConfirmacao({revisado:true,razaoSocial:'Empresa QA',cnpj:'12XYZ34501DE35',dados:{}},{razao_social:'Empresa QA',cnpj:'12ABC34501DE35'}),/divergem/);
 const sem=preparar({...ctx,processo:{numero:'1/2026',orgao:'Órgão'}},{tipo:'declaracao',declaracao:{titulo:'Declaração',texto:'Texto.'}});
 assert.doesNotMatch(sem.previa.texto,/UASG/);
});

test('exigências do item: sem corte em 30',()=>{
 assert.equal(exigenciasDoItem(Array.from({length:45},(_,k)=>`Exigência ${k}`).join('; ')).length,45);
});

test('ME/EPP: declaração de enquadramento traz o limite do art. 4º, § 2º, da Lei 14.133/2021',()=>{
 const m=obterModelo('ME_EPP_ENQUADRAMENTO');
 assert.match(JSON.stringify(m),/ano-calendário[^"]*extrapolem a receita bruta máxima[^"]*art\. 4º, § 2º, da Lei nº 14\.133\/2021/);
});
