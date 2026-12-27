// Licitação por lote (ex.: pregão de Tabatinga/AM julgado por lote): a proposta sai agrupada, com total por lote,
// e recusa lote incompleto (em lote não se cota item solto). Lote vem de ctx.extra.lotes (_kit_extra.js).
const test=require('node:test');
const assert=require('node:assert/strict');
const Zip=require('adm-zip');
const {preparar,docx}=require('../_kit_documentos');
const doc=require('../_kit_proposta_doc');
const org='11111111-1111-1111-1111-111111111111',proc='22222222-2222-2222-2222-222222222222';
const id=n=>`33333333-3333-3333-3333-${String(n).padStart(12,'0')}`;
const item=(n,valor)=>({id:id(n),organizacao_id:org,processo_id:proc,tipo:'item',identificador:String(n),descricao:`Material ${n}`,quantidade:'2.000',valor_unitario_proposta:valor});
const ctxCom=(itens,lotes)=>({userId:'qa',empresa:{razao_social:'Empresa QA',cnpj:'11222333000181'},processo:{numero:'1',orgao:'QA'},perfil:{dados_confirmados:{endereco:'Rua',representante:'Ana',cargo:'Sócia'}},itens,extra:{lotes}});
const corpo=itens=>({tipo:'proposta',proposta:{itemIds:itens.map(i=>i.id),unidades:Object.fromEntries(itens.map(i=>[i.id,'un'])),validade:'30 dias',prazoEntrega:'10 dias',pagamento:'30 dias'}});

test('proposta por lote: itens agrupados por lote (2 antes de 10), item solto no fim e total de cada lote',()=>{
 const itens=[item(1,'1.00'),item(2,'2.00'),item(3,'3.00'),item(4,'4.00')];
 const r=preparar(ctxCom(itens,{[id(1)]:'10',[id(3)]:'10',[id(2)]:'2'}),corpo(itens));
 const xml=new Zip(docx(r,{formato:2})).readAsText('word/document.xml');
 const pos=t=>xml.indexOf(t);
 assert.ok(pos('Lote 2')>0&&pos('Lote 2')<pos('Lote 10'),'lote 2 antes do 10');
 assert.ok(pos('Total do Lote 2')<pos('Lote 10'));
 assert.ok(pos('Material 4')>pos('Total do Lote 10'),'item sem lote depois dos lotes');
 assert.match(xml,/Total do Lote 10 \(oito reais\)/); // item 1 (2,00) + item 3 (6,00)
});

test('lote incompleto na proposta é recusado com mensagem clara',()=>{
 const itens=[item(1,'1.00'),item(2,'2.00')];
 assert.throws(()=>preparar(ctxCom([itens[0]],{[id(1)]:'1',[id(2)]:'1'}),corpo([itens[0]])),e=>/Lote 1 incompleto.*faltam 1/.test(e.pendencias?.[0]));
});

test('sem lote, a proposta sai igual a antes (mesmo hash)',()=>{
 const itens=[item(1,'1.00'),item(2,'2.00')];
 const a=preparar(ctxCom(itens,{}),corpo(itens)),b=preparar({...ctxCom(itens,{}),extra:{}},corpo(itens));
 assert.equal(a.revisaoHash,b.revisaoHash);
 assert.doesNotMatch(new Zip(docx(a,{formato:2})).readAsText('word/document.xml'),/Total do Lote/);
});

test('texto da proposta traz o total de cada lote',()=>{
 assert.match(doc.textoDosBlocos([{t:'itens',textos:['Lote 1 · Item 1'],lotes:[{nome:'1',total:'4,00',extenso:'quatro reais'}],total:'4,00',extenso:'quatro reais'}]),/Total do Lote 1: R\$ 4,00 \(quatro reais\)/);
});

test('lotes "01", "1" e "01" saem num lote só, com o total certo (sem total partido)',()=>{
 const itens=[item(1,'1.00'),item(2,'2.00'),item(3,'3.00')];
 const r=preparar(ctxCom(itens,{[id(1)]:'01',[id(2)]:'1',[id(3)]:'Lote 01'}),corpo(itens));
 const xml=new Zip(docx(r,{formato:2})).readAsText('word/document.xml');
 assert.equal((xml.match(/>Lote 1</g)||[]).length,1);
 assert.equal((xml.match(/Total do Lote/g)||[]).length,1);
 assert.match(xml,/Total do Lote 1 \(doze reais\)/); // 2,00 + 4,00 + 6,00
});
