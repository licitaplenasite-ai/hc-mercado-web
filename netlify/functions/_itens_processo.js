// Cadastro e edição de itens persistidos do processo (operacao_itens_resultado), com o token do próprio usuário.
// - Escopo (empresa, organização, processo) é validado por quem chama (kit-documentos: carregarEscopo). Aqui o
//   organizacao_id e o processo_id vêm SEMPRE do servidor, nunca do corpo. Sem service role.
// - A RLS de operacao_itens_resultado é a barreira final de escrita (pode_escrever_processo_operacao).
// - Valores seguem o mesmo contrato do kit (decimal() de _kit_documentos): texto canônico, positivo, sem notação,
//   sem negativos, NaN ou excesso. Quantidade com até 3 casas (numeric(15,3)), valor com até 2 (numeric(15,2)).
// - Idempotência na criação: o id da tentativa é a PK. Repetição reconcilia por GET exato (id+processo+organização)
//   e compara os campos normalizados. Id alheio ou identificador repetido nunca sobrescreve outro item.
// - Edição: PATCH restrito por id+processo+organização. Zero linhas = indisponível (inclui ID cruzado).
// Editar um item muda o conteúdo da prévia: o hash de revisão do kit deixa de conferir (contrato já existente).
const {falhar}=require('./_empresa_identificacao');
const {uuid,decimal,totalItem,dinheiro}=require('./_kit_documentos');
const {selectLista,colunaInexistente,origemPncp,ordemItem}=require('./_kit_proposta_itens');
const {randomUUID}=require('node:crypto');
const {normalizarLote}=require('./_kit_extra');
const planilha=require('../../planilha-itens.js');
const URL='https://lsqjamqvmrcyrvowndiu.supabase.co';
const ANON='sb_publishable_yH695cc52QUKYfFEgV5RwQ_0a8GLIeb';
const CAMPOS=['id','tipo','identificador','descricao','quantidade','valorUnitario','marca','modelo'];
const MODOS=['criar','editar'];
const SELECT='id,organizacao_id,processo_id,tipo,identificador,descricao,quantidade:quantidade::text,valor_unitario_proposta:valor_unitario_proposta::text,marca,modelo,atualizado_em';
// eslint-disable-next-line no-control-regex -- sanitizador: rejeitar caracteres de controle é o objetivo da regex
const CONTROLE=/[\u0000-\u001f\u007f]/;

function objeto(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function texto(v,rotulo,max,obrigatorio){
 if(v===undefined||v===null||v===''){if(obrigatorio)falhar(`Informe ${rotulo}.`,400);return null;}
 if(typeof v!=='string'||v.length>max||CONTROLE.test(v))falhar(`Confira ${rotulo}.`,400);
 const t=v.trim();if(!t){if(obrigatorio)falhar(`Informe ${rotulo}.`,400);return null;}
 return t;
}
// Mesmo contrato numérico do kit: string canônica, positiva, dentro do limite; BigInt escalado para comparação exata.
function valorDecimal(v,escala,rotulo){
 if(typeof v!=='string')falhar(`${rotulo} deve ser informado como texto decimal.`,400);
 try{return {texto:v,n:decimal(v,escala)};}
 catch{falhar(`${rotulo} inválido. Use número positivo com até ${escala} casas decimais e dentro do limite.`,400);}
}
function validarItem(item){
 if(!objeto(item)||Object.keys(item).some(k=>!CAMPOS.includes(k)))falhar('Campos do item inválidos.',400);
 if(!uuid(item.id))falhar('Identificador de item inválido.',400);
 if(item.tipo!==undefined&&item.tipo!=='item')falhar('Somente itens individuais podem ser cadastrados aqui.',400);
 const identificador=texto(item.identificador,'o identificador do item',180,true);
 const descricao=texto(item.descricao,'a descrição do item',10000,true);
 const quantidade=valorDecimal(item.quantidade,3,'Quantidade');
 const valor=valorDecimal(item.valorUnitario,2,'Valor unitário');
 // Total derivado com a mesma função do kit (totalItem): produto fora do limite é recusado antes de qualquer escrita.
 try{totalItem(quantidade.texto,valor.texto);}catch{falhar('Total do item excede o limite. Confira quantidade e valor unitário.',400);}
 const marca=texto(item.marca,'a marca',500,false);
 const modelo=texto(item.modelo,'o modelo',500,false);
 const dados={identificador,descricao,quantidade:quantidade.texto,valor_unitario_proposta:valor.texto,marca,modelo};
 const chave=JSON.stringify([identificador,descricao,quantidade.n.toString(),valor.n.toString(),marca??'',modelo??'']);
 return {id:item.id,dados,chave};
}
// Linha legada fora do contrato (valor nulo/zero) nunca é igual a uma tentativa válida: retorna null.
function chaveDeLinha(l){
 try{return JSON.stringify([l.identificador,l.descricao,decimal(l.quantidade,3).toString(),decimal(l.valor_unitario_proposta,2).toString(),l.marca??'',l.modelo??'']);}
 catch{return null;}
}
function publico(l){return {id:l.id,tipo:l.tipo,identificador:l.identificador,descricao:l.descricao,quantidade:l.quantidade,valorUnitario:l.valor_unitario_proposta,marca:l.marca??null,modelo:l.modelo??null,atualizadoEm:l.atualizado_em};}
function conferirLinha(l,organizacaoId,processoId){
 if(!l||!uuid(l.id)||l.organizacao_id!==organizacaoId||l.processo_id!==processoId)falhar('Item indisponível.',404);
}
async function rest(token,path,op={}){
 return fetch(URL+path,{...op,headers:{apikey:ANON,Authorization:token,'Content-Type':'application/json',...(op.headers||{})}});
}
const escopoLinha=(id,organizacaoId,processoId)=>`operacao_itens_resultado?id=eq.${id}&processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&select=${SELECT}`;

async function criar({token,organizacaoId,processoId,item}){
 const {id,dados,chave}=item;
 // Falha de rede/resposta perdida (fetch lança) também cai na reconciliação: a linha pode ter sido gravada.
 let r=null;
 try{r=await rest(token,'/rest/v1/operacao_itens_resultado?select='+SELECT,{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({id,organizacao_id:organizacaoId,processo_id:processoId,tipo:'item',...dados})});}
 catch{r=null;}
 if(r&&r.ok){
  const linhas=await r.json();const l=Array.isArray(linhas)?linhas[0]:null;
  if(!l||l.id!==id)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
  conferirLinha(l,organizacaoId,processoId);
  return {status:201,body:{item:publico(l),reaproveitado:false}};
 }
 if(r&&(r.status===401||r.status===403))falhar('Acesso não autorizado.',403);
 // Resposta perdida, conflito de PK ou de identificador, ou erro transitório: reconcilia pelo id antes de decidir.
 let g=null;
 try{g=await rest(token,'/rest/v1/'+escopoLinha(id,organizacaoId,processoId));}catch{g=null;}
 const linhas=g&&g.ok?await g.json():null;
 if(Array.isArray(linhas)&&linhas.length===1){
  const l=linhas[0];conferirLinha(l,organizacaoId,processoId);
  if(chaveDeLinha(l)===chave)return {status:200,body:{item:publico(l),reaproveitado:true}};
  falhar('Esta tentativa já foi usada com outros dados.',409);
 }
 if(r&&r.status===409)falhar('Já existe item com este identificador neste processo, ou o identificador informado já está em uso.',409);
 falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
}

const abaixoDoMinimo=(valor,minimo)=>`O valor ofertado R$ ${dinheiro(escalado(valor,2))} está abaixo do seu preço mínimo R$ ${dinheiro(escalado(minimo,2))}. Ajuste o valor ou o mínimo.`;
// Valor ofertado abaixo do preço mínimo gravado é recusado aqui; antes passava e travava toda gravação de custo depois.
// Banco sem a coluna do mínimo (operacao_itens_proposta.sql não aplicado) segue sem a conferência.
async function minimoAtual(token,organizacaoId,processoId,id){
 const r=await rest(token,caminhoItem(id,organizacaoId,processoId)+'&select='+selectLista);
 if(!r.ok&&await colunaInexistente(r))return null;
 const linhas=await exigirOk(r);
 if(!Array.isArray(linhas)||linhas.length!==1)falhar('Item indisponível.',404);
 conferirLinha(linhas[0],organizacaoId,processoId);
 return linhas[0].valor_unitario_minimo??null;
}
async function editar({token,organizacaoId,processoId,item}){
 const {id,dados}=item;
 const minimo=await minimoAtual(token,organizacaoId,processoId,id);
 if(minimo!==null&&escalado(minimo,2)>escalado(dados.valor_unitario_proposta,2))falhar(abaixoDoMinimo(dados.valor_unitario_proposta,minimo),422);
 // O filtro repete a regra no PATCH: mínimo alterado entre a leitura e a gravação não passa.
 const guarda=minimo!==null?`&or=(valor_unitario_minimo.is.null,valor_unitario_minimo.lte.${dados.valor_unitario_proposta})`:'';
 const r=await rest(token,'/rest/v1/'+escopoLinha(id,organizacaoId,processoId)+guarda,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({...dados,atualizado_em:new Date().toISOString()})});
 if(r.status===409)falhar('Já existe item com este identificador neste processo.',409);
 if(r.status===401||r.status===403)falhar('Acesso não autorizado.',403);
 if(!r.ok)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 const linhas=await r.json();
 if(Array.isArray(linhas)&&!linhas.length&&minimo!==null)falhar('O item mudou enquanto você editava. Atualize e tente de novo.',409);
 if(!Array.isArray(linhas)||linhas.length!==1)falhar('Item indisponível.',404);
 conferirLinha(linhas[0],organizacaoId,processoId);
 return {status:200,body:{item:publico(linhas[0]),reaproveitado:false,editado:true}};
}

async function salvarItemProcesso({token,organizacaoId,processoId,body}){
 if(!MODOS.includes(body.modo))falhar('Modo de gravação inválido.',400);
 if(!uuid(organizacaoId)||!uuid(processoId))falhar('Escopo inválido.',400);
 const item=validarItem(body.item);
 return body.modo==='criar'
  ? criar({token,organizacaoId,processoId,item})
  : editar({token,organizacaoId,processoId,item});
}

// ---------- Preços por item, premissas, referência e planilha (espec. dezembro, seções 3 e 4) ----------
// Regra 1 da espec.: custo, mínimo, referência e premissas NUNCA tocam atualizado_em (nem do item, nem do processo):
// os dois entram no revisaoHash do kit, e a proposta revisada precisa continuar válida.
const INDISPONIVEL='Não foi possível concluir agora. Tente de novo em instantes.';
const PROPOSTA=['descricao','quantidade','valorUnitario','marca','modelo'];
const PREMISSAS={tributos:'tributos_percentual',garantia:'garantia_percentual',margem:'margem_percentual',margemMinima:'margem_minima_percentual',frete:'frete'};
const escalado=(t,c)=>{const [i,f='']=String(t).split('.');return BigInt(i+f.padEnd(c,'0'));};
function publicoPreco(l){return {...publico(l),unidade:l.unidade??null,fabricante:l.fabricante??null,custoUnitario:l.custo_unitario??null,valorUnitarioMinimo:l.valor_unitario_minimo??null,codigoCatalogo:l.codigo_catalogo??null,precoReferencia:l.preco_referencia??null,precoReferenciaEm:l.preco_referencia_em??null};}
async function exigirOk(r){
 if(r.ok)return r.json();
 if(await colunaInexistente(r))falhar(INDISPONIVEL,503);
 if(r.status===401||r.status===403)falhar('Acesso não autorizado.',403);
 if(r.status===409)falhar('Já existe item com este identificador neste processo.',409);
 falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
}
function escopo(organizacaoId,processoId,itemId){
 if(!uuid(organizacaoId)||!uuid(processoId))falhar('Escopo inválido.',400);
 if(itemId!==undefined&&!uuid(itemId))falhar('Identificador de item inválido.',400);
}
function exigirChaves(body,chaves){if(chaves.some(k=>!Object.hasOwn(body,k)))falhar(`Informe ${chaves.join(', ')} (null para limpar).`,400);}
const opcional=(v,escala,rotulo)=>v===null?null:valorDecimal(v,escala,rotulo);
const caminhoItem=(itemId,organizacaoId,processoId)=>`/rest/v1/operacao_itens_resultado?id=eq.${itemId}&processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}`;
async function patchItem(token,organizacaoId,processoId,itemId,dados,filtro=''){
 const linhas=await exigirOk(await rest(token,caminhoItem(itemId,organizacaoId,processoId)+filtro+'&select='+selectLista,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(dados)}));
 if(!Array.isArray(linhas)||linhas.length>1)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 if(linhas.length)conferirLinha(linhas[0],organizacaoId,processoId);
 return linhas[0]||null;
}

async function salvarPrecoItem({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId,body.itemId);exigirChaves(body,['custoUnitario','valorUnitarioMinimo']);
 const custo=opcional(body.custoUnitario,2,'Custo unitário'),minimo=opcional(body.valorUnitarioMinimo,2,'Preço mínimo');
 const atuais=await exigirOk(await rest(token,caminhoItem(body.itemId,organizacaoId,processoId)+'&select='+selectLista));
 if(!Array.isArray(atuais)||atuais.length!==1)falhar('Item indisponível.',404);
 conferirLinha(atuais[0],organizacaoId,processoId);
 const valor=atuais[0].valor_unitario_proposta,gravado=atuais[0].valor_unitario_minimo;
 const invalido=minimo&&valor!=null&&minimo.n>escalado(valor,2);
 // Mínimo que já estava gravado acima do valor (estado antigo) não trava o custo: grava e avisa. Mínimo novo acima do valor é recusado.
 const legado=invalido&&gravado!=null&&escalado(gravado,2)===minimo.n;
 if(invalido&&!legado)falhar('O preço mínimo não pode ser maior que o valor unitário da proposta.',422);
 // O filtro repete a regra no PATCH: valor (ou, no caso legado, o próprio valor lido) alterado entre a leitura e a gravação não passa.
 const guarda=legado?`&valor_unitario_proposta=eq.${valor}`:minimo?`&or=(valor_unitario_proposta.is.null,valor_unitario_proposta.gte.${minimo.texto})`:'';
 const l=await patchItem(token,organizacaoId,processoId,body.itemId,{custo_unitario:custo?.texto??null,valor_unitario_minimo:minimo?.texto??null},guarda);
 if(!l)falhar('O item mudou enquanto você editava. Atualize e tente de novo.',409);
 return {status:200,body:{item:publicoPreco(l),...(legado?{aviso:`Custo salvo. Atenção: ${abaixoDoMinimo(valor,minimo.texto)}`}:{})}};
}

async function salvarReferencia({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId,body.itemId);exigirChaves(body,['preco','em']);
 if((body.preco===null)!==(body.em===null))falhar('Informe preço e data da referência juntos (ou os dois null para limpar).',400);
 const preco=opcional(body.preco,4,'Preço de referência');
 const em=body.em===null?null:Date.parse(body.em);
 if(em!==null&&(typeof body.em!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(body.em)||!Number.isFinite(em)||em>Date.now()+300000))falhar('Data da referência inválida.',400);
 const l=await patchItem(token,organizacaoId,processoId,body.itemId,{preco_referencia:preco?.texto??null,preco_referencia_em:body.em});
 if(!l)falhar('Item indisponível.',404);
 return {status:200,body:{item:publicoPreco(l)}};
}

// Resumo do agente Contador no item (contador.sql): custos, tributos e preço final para a proposta usar depois.
// Coluna própria e select próprio: não toca atualizado_em nem o select da proposta (o hash do kit fica igual).
const CHAVES_CONTADOR=['versao','salvoEm','ano','regime','tipo','codigo','cClassTrib','classificacao','baseLegal','fonteOficial','custoUnidade','precoMinimo','precoAlvo','precoFinal','cbs','ibs','lucroUnidade','margem','tributos','custos','valeAPena','aviso'];
function resumoContador(v,nivel=0){
 if(v===null||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))return true;
 if(typeof v==='string')return v.length<=600&&!CONTROLE.test(v);
 if(nivel>=3)return false;
 if(Array.isArray(v))return v.length<=30&&v.every(x=>resumoContador(x,nivel+1));
 return objeto(v)&&Object.keys(v).length<=30&&Object.entries(v).every(([k,x])=>/^[a-zA-Z]{1,30}$/.test(k)&&resumoContador(x,nivel+1));
}
async function salvarContador({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId,body.itemId);exigirChaves(body,['resumo']);
 const r=body.resumo;
 if(r!==null&&(!objeto(r)||Object.keys(r).some(k=>!CHAVES_CONTADOR.includes(k))||!resumoContador(r)||JSON.stringify(r).length>8000))falhar('Resumo do Contador inválido.',400);
 const linhas=await exigirOk(await rest(token,caminhoItem(body.itemId,organizacaoId,processoId)+'&select='+selectLista+',contador_resumo',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({contador_resumo:r})}));
 if(!Array.isArray(linhas)||linhas.length!==1)falhar('Item indisponível.',404);
 conferirLinha(linhas[0],organizacaoId,processoId);
 return {status:200,body:{itemId:linhas[0].id,resumo:linhas[0].contador_resumo}};
}
async function lerContador({token,organizacaoId,processoId}){
 escopo(organizacaoId,processoId);
 const linhas=await exigirOk(await rest(token,`/rest/v1/operacao_itens_resultado?processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&tipo=eq.item&contador_resumo=not.is.null&select=${selectLista},contador_resumo&limit=500`));
 if(!Array.isArray(linhas))falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 for(const l of linhas)conferirLinha(l,organizacaoId,processoId);
 return {status:200,body:{resumos:Object.fromEntries(linhas.map(l=>[l.id,l.contador_resumo]))}};
}

// Percentual de 0 a 99,999 (numeric(7,3)); frete >= 0 (numeric(15,2)). null limpa.
function premissa(v,chave){
 if(v===null)return null;
 const ok=chave==='frete'?/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/:/^(?:0|[1-9]\d?)(?:\.\d{1,3})?$/;
 if(typeof v!=='string'||!ok.test(v))falhar(chave==='frete'?'Frete inválido. Use número de 0 em diante, com até 2 casas.':`Percentual inválido (${chave}). Use de 0 a 99.999, com até 3 casas.`,400);
 return v;
}
const SELECT_PREMISSAS=Object.values(PREMISSAS).map(c=>`${c}:${c}::text`).join(',');
const caminhoProcesso=(organizacaoId,processoId,empresaId)=>`/rest/v1/operacao_processos?id=eq.${processoId}&empresa_id=eq.${empresaId}&organizacao_id=eq.${organizacaoId}&select=${SELECT_PREMISSAS}`;
function premissasPublicas(linhas){
 if(!Array.isArray(linhas)||linhas.length!==1)falhar('Processo indisponível.',404);
 return {status:200,body:{premissas:Object.fromEntries(Object.entries(PREMISSAS).map(([k,c])=>[k,linhas[0][c]??null]))}};
}
async function salvarPremissas({token,organizacaoId,processoId,empresaId,body}){
 escopo(organizacaoId,processoId);if(!uuid(empresaId))falhar('Escopo inválido.',400);exigirChaves(body,Object.keys(PREMISSAS));
 const v=Object.fromEntries(Object.keys(PREMISSAS).map(k=>[k,premissa(body[k],k)]));
 if(v.margemMinima!==null&&(v.margem===null||escalado(v.margemMinima,3)>escalado(v.margem,3)))falhar('A margem mínima não pode ser maior que a margem desejada.',422);
 const dados=Object.fromEntries(Object.entries(PREMISSAS).map(([k,c])=>[c,v[k]]));
 return premissasPublicas(await exigirOk(await rest(token,caminhoProcesso(organizacaoId,processoId,empresaId),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(dados)})));
}
// GET próprio: o select do carregarEscopo entra no hash do kit (atualizado_em do processo) e não ganha colunas.
async function lerPremissas({token,organizacaoId,processoId,empresaId}){
 escopo(organizacaoId,processoId);if(!uuid(empresaId))falhar('Escopo inválido.',400);
 return premissasPublicas(await exigirOk(await rest(token,caminhoProcesso(organizacaoId,processoId,empresaId))));
}

// Planilha: 1 GET (itens + origem PNCP embutida) + 1 POST em lote. Tudo ou nada.
// shortcut: edição concorrente entre o GET e o POST é sobrescrita pela planilha; trocar por RPC com versão se virar problema.
async function lerItensAtuais(token,organizacaoId,processoId){
 const r=await rest(token,`/rest/v1/operacao_itens_resultado?processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&tipo=eq.item&select=${selectLista},operacao_origens_pncp(item_id)&order=id.asc`,{headers:{Prefer:'count=exact'}});
 const rows=await exigirOk(r);
 const total=/\/(\d+)$/.exec(r.headers.get('content-range')||'');
 if(!Array.isArray(rows)||!total||Number(total[1])!==rows.length)falhar('Não foi possível conferir todos os itens do processo.',503);
 for(const l of rows)conferirLinha(l,organizacaoId,processoId);
 return rows.sort(ordemItem);
}
function linhaGravacao(l,atual,organizacaoId,processoId,agora){
 const d=l.dados,id=atual?.id||randomUUID();
 // Revalida no contrato do servidor, mas grava os valores da planilha/banco sem normalizar: campo intocado fica igual.
 validarItem({id,identificador:d.identificador,descricao:d.descricao,quantidade:d.quantidade,valorUnitario:d.valorUnitario,marca:d.marca||null,modelo:d.modelo||null});
 const minimo=d.valorUnitarioMinimo?valorDecimal(d.valorUnitarioMinimo,2,'Preço mínimo'):null;
 if(minimo&&minimo.n>escalado(d.valorUnitario,2))falhar('O preço mínimo não pode ser maior que o valor unitário da proposta.',422);
 const renovar=!atual||PROPOSTA.some(k=>Object.hasOwn(l.mudancas,k));
 return {id,organizacao_id:organizacaoId,processo_id:processoId,tipo:'item',identificador:d.identificador,descricao:d.descricao,quantidade:d.quantidade,valor_unitario_proposta:d.valorUnitario,marca:d.marca||null,modelo:d.modelo||null,unidade:d.unidade||null,fabricante:d.fabricante||null,valor_unitario_minimo:d.valorUnitarioMinimo||null,atualizado_em:renovar?agora:atual.atualizado_em};
}
async function importarPlanilha({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId);
 if(typeof body.texto!=='string')falhar('Envie o conteúdo da planilha.',400);
 const lida=planilha.lerCsv(body.texto);
 if(!lida.ok)return {status:422,body:{erro:'Confira a planilha. Nada foi gravado.',erros:lida.erros}};
 const rows=await lerItensAtuais(token,organizacaoId,processoId);
 const porIdentificador=new Map(rows.map(l=>[l.identificador,l]));
 const v=planilha.validarLinhas(lida.linhas,rows.map(l=>({...publicoPreco(l),origemPncp:origemPncp(l)})));
 const erros=[...v.erros],gravar=[],agora=new Date().toISOString();
 for(const l of v.linhas){
  if(l.estado!=='novo'&&l.estado!=='alterado')continue;
  try{gravar.push(linhaGravacao(l,porIdentificador.get(l.item),organizacaoId,processoId,agora));}
  catch(e){erros.push(`Linha ${l.linha} (item ${l.item}): ${e.message}`);}
 }
 const linhas=v.linhas.map(({linha,item,estado,mensagens})=>({linha,item,estado,mensagens}));
 if(!v.linhas.length)erros.push('A planilha não tem linhas de itens.');
 if(erros.length)return {status:422,body:{erro:'A planilha tem erros. Nada foi gravado.',erros,resumo:v.resumo,linhas}};
 if(!gravar.length)return {status:200,body:{gravados:0,resumo:v.resumo,linhas,itens:[]}};
 const salvos=await exigirOk(await rest(token,'/rest/v1/operacao_itens_resultado?on_conflict=processo_id,tipo,identificador&select='+selectLista,{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=representation'},body:JSON.stringify(gravar)}));
 if(!Array.isArray(salvos)||salvos.length!==gravar.length)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 for(const l of salvos)conferirLinha(l,organizacaoId,processoId);
 return {status:200,body:{gravados:salvos.length,resumo:v.resumo,linhas,itens:salvos.map(publicoPreco)}};
}
// ---------- Escolha dos itens (operacao_itens_participar.sql) ----------
// Edital com centenas de itens: a empresa marca em quais vai participar. participar=false fica guardado e fora da proposta.
// Leitura própria (não muda o select do kit nem o hash da revisão). Escolha não toca atualizado_em; oferta, sim (igual a salvarItem).
const INDISPONIVEL_ESCOLHA='Não foi possível concluir agora. Tente de novo em instantes.';
const MAX_ESCOLHA=1000;
const SELECT_ESCOLHA=selectLista+',participar,tipo_beneficio';
async function exigirOkEscolha(r){if(!r.ok&&await colunaInexistente(r))falhar(INDISPONIVEL_ESCOLHA,503);return exigirOk(r);}
function publicoEscolha(l){return {...publicoPreco(l),participar:l.participar!==false,tipoBeneficio:Number.isInteger(l.tipo_beneficio)?l.tipo_beneficio:null,lote:normalizarLote(l.lote)};}
async function lerEscolha({token,organizacaoId,processoId,empresaId}){
 escopo(organizacaoId,processoId);if(!uuid(empresaId))falhar('Escopo inválido.',400);
 // Lote (operacao_itens_lote.sql): banco sem a coluna lê sem ela e a tela não oferece agrupar (loteDisponivel false).
 const ler=campos=>rest(token,`/rest/v1/operacao_itens_resultado?processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&tipo=eq.item&select=${campos}&order=id.asc&limit=${MAX_ESCOLHA}`,{headers:{Prefer:'count=exact'}});
 let r=await ler(SELECT_ESCOLHA+',lote'),loteDisponivel=true;
 if(!r.ok&&await colunaInexistente(r)){r=await ler(SELECT_ESCOLHA);loteDisponivel=false;}
 const rows=await exigirOkEscolha(r);
 const total=/\/(\d+)$/.exec(r.headers.get('content-range')||'');
 if(!Array.isArray(rows)||!total||Number(total[1])!==rows.length)falhar(`O processo tem mais de ${MAX_ESCOLHA} itens. A escolha de itens não cobre todos.`,503);
 for(const l of rows)conferirLinha(l,organizacaoId,processoId);
 // Porte do Perfil da empresa: sem tabela, sem linha ou sem permissão = não informado (a tela pede para preencher).
 let porte=null;
 try{const p=await rest(token,`/rest/v1/operacao_perfil_empresa?empresa_id=eq.${empresaId}&organizacao_id=eq.${organizacaoId}&select=porte`);if(p.ok){const [l]=await p.json();porte=['mei','me','epp','demais'].includes(l?.porte)?l.porte:null;}}catch{porte=null;}
 return {status:200,body:{itens:rows.sort(ordemItem).map(publicoEscolha),porte,loteDisponivel}};
}
async function salvarEscolha({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId);exigirChaves(body,['itemIds','participar']);
 const ids=body.itemIds;
 if(typeof body.participar!=='boolean'||!Array.isArray(ids)||!ids.length||ids.length>MAX_ESCOLHA||ids.some(id=>!uuid(id))||new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)falhar('Itens inválidos para a escolha.',400);
 // shortcut: lotes de 100 não são atômicos entre si; falha no meio deixa os primeiros gravados (a tela recarrega e mostra o real).
 let gravados=0;
 for(let n=0;n<ids.length;n+=100){
  const lote=ids.slice(n,n+100).map(id=>id.toLowerCase());
  const linhas=await exigirOkEscolha(await rest(token,`/rest/v1/operacao_itens_resultado?id=in.(${lote.join(',')})&processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&tipo=eq.item&select=id,organizacao_id,processo_id,participar`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({participar:body.participar})}));
  if(!Array.isArray(linhas))falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
  for(const l of linhas)conferirLinha(l,organizacaoId,processoId);
  gravados+=linhas.length;
  if(linhas.length!==lote.length)falhar(`Item indisponível. ${gravados} de ${ids.length} foram gravados; atualize a lista.`,404);
 }
 return {status:200,body:{gravados,participar:body.participar}};
}
// Licitação por lote: grava o nome do lote ("1", "Grupo A") nos itens; lote null tira do lote (item solto).
// Não toca atualizado_em, como a escolha. Banco sem operacao_itens_lote.sql: 503 com a mensagem padrão.
async function salvarLote({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId);exigirChaves(body,['itemIds','lote']);
 // lote null tira do lote; texto só com espaços é erro (não solta o item sem querer).
 if(body.lote!==null&&(typeof body.lote!=='string'||!normalizarLote(body.lote)))falhar('Digite o nome do lote como está no edital (ex.: 1).',400);
 const ids=body.itemIds,lote=body.lote===null?null:normalizarLote(texto(body.lote,'o nome do lote (até 40 letras)',40,true));
 if(!Array.isArray(ids)||!ids.length||ids.length>MAX_ESCOLHA||ids.some(id=>!uuid(id))||new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)falhar('Itens inválidos para o lote.',400);
 let gravados=0;
 for(let n=0;n<ids.length;n+=100){
  const parte=ids.slice(n,n+100).map(id=>id.toLowerCase());
  const linhas=await exigirOkEscolha(await rest(token,`/rest/v1/operacao_itens_resultado?id=in.(${parte.join(',')})&processo_id=eq.${processoId}&organizacao_id=eq.${organizacaoId}&tipo=eq.item&select=id,organizacao_id,processo_id,lote`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({lote})}));
  if(!Array.isArray(linhas))falhar(INDISPONIVEL_ESCOLHA,503);
  for(const l of linhas)conferirLinha(l,organizacaoId,processoId);
  gravados+=linhas.length;
  if(linhas.length!==parte.length)falhar(`Item indisponível. ${gravados} de ${ids.length} foram gravados; atualize a lista.`,404);
 }
 return {status:200,body:{gravados,lote}};
}
// Oferta direto da lista (preço, marca, modelo): valor null limpa. Mesmas regras de salvarItem (limite do total e preço mínimo).
async function salvarOferta({token,organizacaoId,processoId,body}){
 escopo(organizacaoId,processoId,body.itemId);exigirChaves(body,['valorUnitario','marca','modelo']);
 if(Object.keys(body).some(k=>!['acao','empresaId','processoId','itemId','valorUnitario','marca','modelo'].includes(k)))falhar('Campos da oferta inválidos.',400);
 const valor=opcional(body.valorUnitario,2,'Valor unitário'),marca=texto(body.marca,'a marca',500,false),modelo=texto(body.modelo,'o modelo',500,false);
 const atuais=await exigirOk(await rest(token,caminhoItem(body.itemId,organizacaoId,processoId)+'&select='+selectLista));
 if(!Array.isArray(atuais)||atuais.length!==1)falhar('Item indisponível.',404);
 conferirLinha(atuais[0],organizacaoId,processoId);
 const minimo=atuais[0].valor_unitario_minimo??null;
 if(valor){
  if(atuais[0].quantidade!=null)try{totalItem(atuais[0].quantidade,valor.texto);}catch{falhar('Total do item excede o limite. Confira o valor unitário.',400);}
  if(minimo!==null&&escalado(minimo,2)>valor.n)falhar(abaixoDoMinimo(valor.texto,minimo),422);
 }
 const guarda=valor&&minimo!==null?`&or=(valor_unitario_minimo.is.null,valor_unitario_minimo.lte.${valor.texto})`:'';
 const l=await patchItem(token,organizacaoId,processoId,body.itemId,{valor_unitario_proposta:valor?.texto??null,marca,modelo,atualizado_em:new Date().toISOString()},guarda);
 if(!l)falhar('O item mudou enquanto você editava. Atualize e tente de novo.',409);
 return {status:200,body:{item:publicoPreco(l)}};
}
module.exports={rest,salvarItemProcesso,validarItem,chaveDeLinha,publico,publicoPreco,salvarPrecoItem,salvarReferencia,salvarPremissas,lerPremissas,importarPlanilha,salvarContador,lerContador,lerEscolha,salvarEscolha,salvarLote,salvarOferta,normalizarLote};
