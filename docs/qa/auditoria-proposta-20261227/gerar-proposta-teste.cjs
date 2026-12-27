// Proposta real de teste da auditoria 27/12: 5 itens em 2 lotes, descrição de ~4.000 caracteres com ≥ e CRLF,
// total R$ 1.016.333,40. Gera o Word pelo servidor (_kit_documentos) e o PDF pelo documento-pdf.js com a pdf-lib real
// (mesma do cdnjs, com SRI) num navegador do Playwright; renderiza as páginas do PDF em PNG com pdf.js para conferir.
// Uso: node docs/qa/auditoria-proposta-20261227/gerar-proposta-teste.cjs
const fs=require('node:fs'),path=require('node:path');
const raiz=path.resolve(__dirname,'../../..');
const {preparar,docx}=require(path.join(raiz,'netlify/functions/_kit_documentos'));
const saida=__dirname;
const org='11111111-1111-1111-1111-111111111111',proc='22222222-2222-2222-2222-222222222222';
const id=n=>`33333333-3333-3333-3333-${String(n).padStart(12,'0')}`;
let longa='Gerador de energia a diesel, potência contínua ≥ 100 kVA, tensão 220/380 V trifásico, frequência 60 Hz.\r\n';
for(let k=1;longa.length<3900;k++)longa+=`Requisito ${k}: resistência de isolamento ≥ ${k*10} MΩ, temperatura de operação entre -10 °C e 50 °C ± 2 °C, nível de ruído ≤ 75 dB(A) a 7 m; painel com proteção IP54 e manual em português.\r\n`;
longa=longa.slice(0,4000);
const it=(n,descricao,quantidade,valor)=>({id:id(n),organizacao_id:org,processo_id:proc,tipo:'item',identificador:String(n),descricao,quantidade,valor_unitario_proposta:valor,marca:'Marca QA',modelo:`M-${n}`});
const itens=[it(1,longa,'10.000','100000.00'),it(2,'Quadro de transferência automática 400 A','2.000','5000.00'),it(3,'Óleo lubrificante 15W40, galão 20 L','1500.000','3.50'),it(4,'Filtro de combustível','12.000','80.00'),it(5,'Bateria 12 V 150 Ah','1.000','123.40')];
const ctx={userId:'qa',empresa:{razao_social:'Empresa QA Alfanumérica LTDA',cnpj:'12ABC34501DE35'},processo:{numero:'90012/2026',orgao:'PREFEITURA MUNICIPAL DE TESTE',modalidade:'Pregão - Eletrônico',uasg:'158142'},
 perfil:{dados_confirmados:{endereco:'Rua Itambé, 77, Centro, Belém/PA, CEP 66000-000',representante:'Representante QA',cargo:'Sócio Diretor'}},itens,
 extra:{lotes:{[id(1)]:'1',[id(2)]:'1',[id(3)]:'2',[id(4)]:'2',[id(5)]:'2'},perfilEmpresa:{porte:'epp',uf_sede:'PA',telefone:'+559133334444',email:'contato@example.invalid'}}};
const r=preparar(ctx,{tipo:'proposta',proposta:{itemIds:itens.map(i=>i.id),unidades:Object.fromEntries(itens.map(i=>[i.id,'UNIDADE'])),validade:'60 dias',prazoEntrega:'10 dias',pagamento:'30 dias'}});
const sens={cpf:'529.982.247-25',data:'27 de dezembro de 2026',banco:null};
fs.writeFileSync(path.join(saida,'proposta-teste.docx'),docx(r,{formato:2,sens}));
const documento=r.documento(sens);
if(!JSON.stringify(documento).includes('1.016.333,40'))throw new Error('Total esperado R$ 1.016.333,40 não apareceu.');
(async()=>{
 const {webkit}=require('playwright');
 const b=await webkit.launch();const p=await b.newPage({viewport:{width:900,height:1200}});
 await p.setContent('<html><body></body></html>');
 await p.addScriptTag({content:fs.readFileSync(path.join(raiz,'documento-pdf.js'),'utf8')});
 const b64=await p.evaluate(async d=>{const lib=await window.LicitaDocumentoPdf.carregarPdfLib();const bytes=await window.LicitaDocumentoPdf.gerarPdf(lib,d,null);let s='';for(const x of bytes)s+=String.fromCharCode(x);return btoa(s);},documento);
 fs.writeFileSync(path.join(saida,'proposta-teste.pdf'),Buffer.from(b64,'base64'));
 await p.addScriptTag({url:'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'});
 const n=await p.evaluate(async b64=>{pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const pdf=await pdfjsLib.getDocument({data:Uint8Array.from(atob(b64),c=>c.charCodeAt(0))}).promise;document.body.style.margin=0;
  for(let i=1;i<=pdf.numPages;i++){const pg=await pdf.getPage(i),vp=pg.getViewport({scale:1.5}),c=document.createElement('canvas');c.width=vp.width;c.height=vp.height;c.id='p'+i;c.style.display='block';document.body.append(c);await pg.render({canvasContext:c.getContext('2d'),viewport:vp}).promise;}
  return pdf.numPages;},b64);
 for(let i=1;i<=n;i++)await (await p.$('#p'+i)).screenshot({path:path.join(saida,`proposta-teste-pdf-p${i}.png`)});
 await b.close();console.log(`ok: docx + pdf (${n} páginas) em ${saida}`);
})().catch(e=>{console.error(e);process.exit(1);});
