const {LIMITES}=require('./_kit_proposta_limites');
const {listarPaginaItens,carregarItensSelecionados,verificarOrigemSelecionada,origemPncp}=require('./_kit_proposta_itens');
const {rest:restItens,salvarItemProcesso,salvarPrecoItem,salvarPremissas,lerPremissas,salvarReferencia,importarPlanilha,salvarContador,lerContador,lerEscolha,salvarEscolha,salvarLote,salvarOferta}=require('./_itens_processo');
const {MAX_BYTES:PLANILHA_BYTES}=require('../../planilha-itens.js');
// Ações de cadastro do item: só token do usuário (RLS), escopo já validado por carregarEscopo. Não tocam em documentos.
// Listagem com Response crua: o fallback do banco antigo precisa ler o código do erro.
const requestBruto=event=>(path,op)=>restItens(event.headers?.authorization||event.headers?.Authorization||'',path,op);
const ACOES_ITENS={salvarItem:salvarItemProcesso,salvarPrecoItem,salvarPremissas,lerPremissas,salvarReferencia,importarPlanilha,salvarContador,lerContador,lerEscolha,salvarEscolha,salvarLote,salvarOferta};
const {cabecalhosPadrao,exigirUsuarioLogado,verificarLimiteDiario}=require('./_auth');
const {createHash}=require('node:crypto');
const {falhar,validarConfirmacao}=require('./_empresa_identificacao');
const {carregarContextoIdentificacao}=require('./_empresa_identificacao_contexto');
const {uuid,preparar,docx,pendente}=require('./_kit_documentos');
const {docxDosBlocos,dataPorExtenso}=require('./_kit_proposta_doc');
const {carregarExtra,lerBanco,condicoesPublicas}=require('./_kit_extra');
const {validarRascunho,documentoPublico,persistencia}=require('./_kit_documentos_persistencia');
const {LOTE_MAX,MARCADOR,gerarLote,lerLogo,lerCpf,lerPropostaPadrao}=require('./_kit_declaracoes');
const SEM_CPF='Preencha o CPF do representante no Perfil da empresa antes de exportar.';
async function carregarEscopo(event,userId,body){
 const c=await carregarContextoIdentificacao(event,userId,body.empresaId);const {empresa,rest}=c;
 if(empresa.id!==body.empresaId||!uuid(empresa.organizacao_id))falhar('Empresa indisponível.',404);
 const membros=await rest(`operacao_membros?usuario_id=eq.${userId}&organizacao_id=eq.${empresa.organizacao_id}&select=usuario_id,organizacao_id,empresa_id,papel`);
 if(!membros.some(m=>m.usuario_id===userId&&m.organizacao_id===empresa.organizacao_id&&['gestor','operador'].includes(m.papel)&&(m.empresa_id===null||m.empresa_id===empresa.id)))falhar('Acesso não autorizado.',403);
 const processos=await rest(`operacao_processos?id=eq.${body.processoId}&empresa_id=eq.${empresa.id}&organizacao_id=eq.${empresa.organizacao_id}&select=id,empresa_id,organizacao_id,numero,orgao,sistema,uasg,url_origem,documentos_exigidos,atualizado_em,objeto,modalidade,origem_externa_id`);
 const processo=processos[0];if(!processo||processo.id!==body.processoId||processo.empresa_id!==empresa.id||processo.organizacao_id!==empresa.organizacao_id)falhar('Processo indisponível.',404);
 return {c,empresa,processo};
}
async function identificacaoKit(c){
 const {empresa}=c;
 let perfil=await c.validarPerfil();const pendencias=[];
 if(!perfil||perfil.invalidado_em)pendencias.push('Confirme a identificação empresarial no cadastro.');
 else{
 if(perfil.empresa_id!==empresa.id||perfil.organizacao_id!==empresa.organizacao_id)falhar('Identificação indisponível.',404);
 try{
 validarConfirmacao({revisado:true,razaoSocial:empresa.razao_social,cnpj:empresa.cnpj,dados:perfil.dados_confirmados,proveniencia:perfil.proveniencia},empresa);
 if(!perfil.confirmado_em||!perfil.versao)throw new Error('incompleto');
 for(const p of perfil.proveniencia){const d=c.documento(p.documentoId);if(d.empresa_id!==empresa.id||d.organizacao_id!==empresa.organizacao_id)throw new Error('referência divergente');}
 }catch{pendencias.push('Identificação incompleta ou com referências divergentes. Confira o cadastro.');perfil=null;}
 }
 return {perfil,pendencias};
}
function consulta(empresa,processo,perfil,itens,pendencias){return {empresa:{id:empresa.id,razaoSocial:empresa.razao_social,cnpj:empresa.cnpj},processo:{id:processo.id,numero:processo.numero,orgao:processo.orgao,sistema:processo.sistema||null,urlOrigem:processo.url_origem||null,numeroControlePncp:/^\d{14}-\d+-\d+\/\d{4}$/.test(processo.origem_externa_id||'')?processo.origem_externa_id:null},identificacao:{status:perfil&&!perfil.invalidado_em?'confirmado':'pendente'},itens:itens.map(i=>({id:i.id,tipo:i.tipo,identificador:i.identificador,descricao:i.descricao,quantidade:i.quantidade,valorUnitario:i.valor_unitario_proposta,marca:i.marca,modelo:i.modelo,unidade:i.unidade,fabricante:i.fabricante,custoUnitario:i.custo_unitario,valorUnitarioMinimo:i.valor_unitario_minimo,codigoCatalogo:i.codigo_catalogo,precoReferencia:i.preco_referencia,precoReferenciaEm:i.preco_referencia_em,origemPncp:origemPncp(i)})),requisitos:Array.isArray(processo.documentos_exigidos)?processo.documentos_exigidos.filter(v=>typeof v==='string'):[],pendencias};}
function prepararPeca(ctx,payload,documento){
 const resultado=preparar(ctx,payload);
 // O hash legado conserva o usuário/fontes; a peça salva acrescenta sua identidade e versão.
 if(documento)resultado.revisaoHash=createHash('sha256').update(JSON.stringify({documentoId:documento.id,versao:documento.versao,revisaoHashLegado:resultado.revisaoHash})).digest('hex');
 return resultado;
}
// Um DOCX só com as declarações revisadas por quem exporta e ainda vigentes; não revisada nunca sai, só é listada.
async function exportarDeclaracoes({c,store,ctx,body,pendencias}){
 if(pendencias.length)pendente(pendencias.join(' '));
 const ids=body.documentoIds;
 if(ids!==undefined&&(!Array.isArray(ids)||!ids.length||ids.length>LOTE_MAX||ids.some(id=>!uuid(id))||new Set(ids).size!==ids.length))falhar(`Selecione de 1 a ${LOTE_MAX} declarações.`,400);
 const todas=(await store.listar()).filter(d=>d.tipo==='declaracao');
 if(ids&&ids.some(id=>!todas.some(d=>d.id===id)))falhar('Documento indisponível.',404);
 const alvo=ids?todas.filter(d=>ids.includes(d.id)):todas;if(alvo.length>LOTE_MAX)falhar(`Selecione até ${LOTE_MAX} declarações.`,400);
 const blocos=[],incluidas=[],ignoradas=[];let cpf,base=null;const data=dataPorExtenso();
 for(const d of alvo){
  let r=null;
  if(d.revisado_por===ctx.userId&&d.revisao_versao===d.versao){try{r=prepararPeca(ctx,{tipo:d.tipo,...d.dados},d);}catch(e){if(e.status!==422)throw e;}}
  if(!r||d.revisao_hash!==r.revisaoHash)ignoradas.push({documentoId:d.id,motivo:'nao_revisada'});
  else if(r.previa.texto.includes(MARCADOR))ignoradas.push({documentoId:d.id,motivo:'campos_pendentes'});
  else{
   // CPF lido uma vez, só se alguma peça revisada pede; sem CPF no perfil a peça fica de fora.
   if(r.precisaCpf&&cpf===undefined)cpf=await lerCpf(c,ctx.empresa);
   const final=r.documento({cpf,data});
   if(!final)ignoradas.push({documentoId:d.id,motivo:r.precisaCpf&&!cpf?'sem_cpf':'campos_pendentes'});
   else{if(blocos.length)blocos.push({t:'quebra'});blocos.push(...final.blocos);base||={...final,nome:r.nome};incluidas.push(d.id);}
  }
 }
 // Revisada mas sem CPF no Perfil não é "não revisada": dizer o que falta, senão o usuário revisa de novo sem sair do lugar.
 if(!incluidas.length){const e=new Error(ignoradas.some(i=>i.motivo==='sem_cpf')?SEM_CPF:'Nenhuma declaração revisada para exportar. Prepare e confirme a revisão antes.');e.status=422;e.ignoradas=ignoradas;throw e;}
 // Uma só: o arquivo leva o título dela; várias: "Declarações - HCM LTDA - Pregão 012-2026 - <órgão>".
 const titulo=incluidas.length>1?'Declarações':base.titulo;
 return {...await saidaArquivo(c,ctx.empresa,body,{titulo,emitente:base.emitente,rodape:base.rodape,blocos},ext=>base.nome(titulo.slice(0,70),ext)),incluidas,ignoradas};
}
const MIME_DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// Word sai pronto daqui; o PDF sai como documento estruturado + logo e é desenhado no navegador (documento-pdf.js):
// gerar PDF no servidor estouraria o limite de CPU do Cloudflare e exigiria embutir fonte.
async function saidaArquivo(c,empresa,body,documento,nome,docxAntigo=null){
 if(!documento)falhar(SEM_CPF,409);
 const logo=await lerLogo(c,empresa);
 if(body.saida==='pdf')return {documento,logo:logo?{base64:Buffer.from(logo.bytes).toString('base64'),tipo:logo.tipo,largura:logo.largura,altura:logo.altura}:null,nome:nome('pdf'),mime:'application/pdf',logoAplicada:Boolean(logo)};
 const arquivo=docxAntigo?docxAntigo(logo):docxDosBlocos(documento,logo);
 return {arquivoBase64:arquivo.toString('base64'),nome:nome('docx'),mime:MIME_DOCX,logoAplicada:Boolean(logo)};
}
function erroKit(e,body){
 if(e.status===422&&body?.acao==='exportar'&&(body.documentoId||body.revisado===true&&/^[a-f0-9]{64}$/.test(body.revisaoHash||'')))return [409,{erro:'Dados alterados ou indisponíveis. Prepare e confira uma nova prévia.',...(e.pendencias?{pendencias:e.pendencias}:{})}];
 return [e.status||503,{erro:e.status?e.message:'Serviço temporariamente indisponível.',...(e.pendencias?{pendencias:e.pendencias}:{}),...(e.ignoradas?{ignoradas:e.ignoradas}:{})}];
}
function criarHandler({carregarEvidenciaPortal=async()=>null,ponteLeitura=null}={}){
 return async event=>{
 const responder=(statusCode,body)=>({statusCode,headers:{...cabecalhosPadrao(event),'Cache-Control':'no-store'},body:JSON.stringify(body)});
 if(event.httpMethod==='OPTIONS')return responder(204,{});
 if(event.httpMethod!=='POST')return responder(405,{erro:'Método não permitido.'});
 if(process.env.IDENTIFICACAO_EMPRESA_LOCAL!=='1')return responder(503,{erro:'Não foi possível concluir agora. Tente de novo em instantes.'});
 let body;
 try{
 const auth=await exigirUsuarioLogado(event);if(!auth.ok)return responder(auth.status,{erro:auth.erro});
 // Plano: recurso "proposta" (supabase/planos_e_recursos.sql). Teto alto: o objetivo é o plano, não a cota.
 const plano=await verificarLimiteDiario(auth.userId,'kit-documentos',3000);if(!plano.ok)return responder(plano.status,{erro:plano.erro});
 // Planilha de até 2 MB chega como texto JSON; as demais ações seguem o envelope do kit.
 const bytes=typeof event.body==='string'?Buffer.byteLength(event.body,'utf8'):Infinity;
 if(bytes>PLANILHA_BYTES*2)falhar('Solicitação inválida.');
 try{body=JSON.parse(event.body);}catch{falhar('Solicitação inválida.');}
 if(body?.acao!=='importarPlanilha'&&bytes>LIMITES.envelopeBytes)falhar('Solicitação inválida.');
 const acaoLeitura=['iniciarLeitura','registrarLeitura','cancelarLeitura','consultarLeituras','confirmarCorrespondencias'].includes(body?.acao);
 if(acaoLeitura){
  if(!require('./_ponte_leitura').validarPedido(body))falhar('Contrato de leitura inválido.',400);
  if(typeof ponteLeitura!=='function')return responder(503,{erro:'Não foi possível concluir agora. Tente de novo em instantes.'});
  if(body.acao==='cancelarLeitura'){
   const atual=await exigirUsuarioLogado(event);if(!atual.ok||atual.userId!==auth.userId)return responder(403,{erro:'Sessão alterada.'});
   const cancelada=await ponteLeitura({event,body});return responder(cancelada.status||200,cancelada);
  }
 }
 // Lote com textos de edital passa de 50 KB; o envelope geral (LIMITES.envelopeBytes) continua valendo.
 if(body?.tipo!=='proposta'&&!['importarPlanilha','gerarDeclaracoesLote'].includes(body?.acao)&&event.body.length>50000)falhar('Solicitação inválida.');
 if(!body||!uuid(body.empresaId)||!uuid(body.processoId)||!['consultar','listarItens','listar','abrir','salvar','preparar','confirmarRevisao','exportar','prepararOperacao','iniciarLeitura','registrarLeitura','consultarLeituras','confirmarCorrespondencias','gerarDeclaracoesLote','exportarDeclaracoes',...Object.keys(ACOES_ITENS)].includes(body.acao))falhar('Solicitação inválida.');
 if(body.acao==='prepararOperacao'&&(Object.keys(body).some(k=>!['acao','empresaId','processoId','documentoId','versaoEsperada'].includes(k))||!uuid(body.documentoId)))falhar('Seletores operacionais inválidos.',400);
 const {c,empresa,processo}=await carregarEscopo(event,auth.userId,body);
 const store=persistencia(c,empresa,processo,auth.userId);
 if(Object.hasOwn(ACOES_ITENS,body.acao)){const r=await ACOES_ITENS[body.acao]({token:event.headers?.authorization||event.headers?.Authorization||'',organizacaoId:empresa.organizacao_id,processoId:processo.id,empresaId:empresa.id,body});return responder(r.status,r.body);}
 if(body.acao==='listar')return responder(200,{documentos:(await store.listar()).map(d=>documentoPublico(d,false))});
 if(body.acao==='salvar'){
 const itens=await carregarItensSelecionados({rest:c.rest,organizacaoId:empresa.organizacao_id,processoId:processo.id,itemIds:body.tipo==='proposta'?body.proposta?.itemIds:[]});
 const dados=validarRascunho(body,itens);
 return responder(200,{documento:documentoPublico(await store.gravar(body,dados))});
 }
 if(body.acao==='gerarDeclaracoesLote'){const {perfil}=await identificacaoKit(c);return responder(200,await gerarLote({c,empresa,processo,perfil,store,body}));}
 if(body.acao==='exportarDeclaracoes'){const {perfil,pendencias}=await identificacaoKit(c);return responder(200,await exportarDeclaracoes({c,store,body,pendencias,ctx:{userId:auth.userId,empresa,processo,perfil,itens:[],extra:await carregarExtra(c,empresa,processo)}}));}
 let documento;
 if(body.documentoId!==undefined||['abrir','confirmarRevisao'].includes(body.acao)){
 documento=await store.abrir(body);
 if(body.acao!=='abrir')store.exigirVersao(documento,body);
 }
 const {perfil,pendencias}=await identificacaoKit(c);
 if(['consultar','listarItens'].includes(body.acao)){
 const pagina=await listarPaginaItens({request:requestBruto(event),organizacaoId:empresa.organizacao_id,processoId:processo.id,afterId:body.afterId,soParticipar:body.soParticipar===true,limit:body.itensPaginados===true||body.acao==='listarItens'?100:50});
 if(body.acao==='consultar'&&body.itensPaginados!==true&&pagina.hasMore)falhar('Atualize a interface para selecionar todos os itens por página.',409);
 return responder(200,{...consulta(empresa,processo,perfil,pagina.itens,pendencias),...(body.acao==='consultar'?{propostaPadrao:await lerPropostaPadrao(c,empresa),...condicoesPublicas(await carregarExtra(c,empresa,processo))}:{}),paginacaoItens:{hasMore:pagina.hasMore,nextCursor:pagina.nextCursor},precoDisponivel:pagina.precoDisponivel,limitesProposta:LIMITES});
 }
 const payload=documento?{tipo:documento.tipo,...documento.dados}:body;
 let itens=[],itensNaoVerificados=false;
 try{itens=await carregarItensSelecionados({rest:c.rest,organizacaoId:empresa.organizacao_id,processoId:processo.id,itemIds:payload.tipo==='proposta'?payload.proposta?.itemIds:[]});}catch(e){if(body.acao!=='abrir'||e.status!==404)throw e;itensNaoVerificados=true;}
 const ctx={userId:auth.userId,empresa,processo,perfil,itens,extra:await carregarExtra(c,empresa,processo,payload.tipo==='proposta')};
 if(body.acao==='abrir'){
 let revisaoVigente=false;
 if(documento.revisado_por===auth.userId&&documento.revisao_versao===documento.versao&&!pendencias.length){
 try{if(payload.tipo==='proposta')await verificarOrigemSelecionada({request:c.request,organizacaoId:empresa.organizacao_id,processoId:processo.id,itemIds:payload.proposta.itemIds});revisaoVigente=documento.revisao_hash===prepararPeca(ctx,payload,documento).revisaoHash;}catch(e){itensNaoVerificados=true;if(![404,409,422,503].includes(e.status))throw e;}
 }
 return responder(200,{documento:documentoPublico(documento),revisaoVigente,itensNaoVerificados});
 }
 if(pendencias.length)pendente(pendencias.join(' '));
 if(payload.tipo==='proposta')await verificarOrigemSelecionada({request:c.request,organizacaoId:empresa.organizacao_id,processoId:processo.id,itemIds:payload.proposta.itemIds});
 const resultado=prepararPeca(ctx,payload,documento);
 if(body.acao==='prepararOperacao'||acaoLeitura){
 if(documento.tipo!=='proposta'||documento.revisado_por!==auth.userId||documento.revisao_versao!==documento.versao||documento.revisao_hash!==resultado.revisaoHash)falhar('Revisão vigente da proposta necessária.',409);
 const evidencia=acaoLeitura?null:await carregarEvidenciaPortal({userId:auth.userId,organizacaoId:empresa.organizacao_id,empresaId:empresa.id,processoId:processo.id,documentoId:documento.id,versao:documento.versao});
 if(!acaoLeitura&&(!evidencia||evidencia.tipo!=='portal'||evidencia.vigente!==true))return responder(409,{valido:false,motivo:'vinculo_portal_indisponivel',lote:null,writeAuthorized:false,portalAuthorizationRequired:true});
 const {prepararOperacao}=await import('../../operacao-assistida/preparar-operacao.mjs');
 // O leitor pode aguardar I/O; revalidar sessão, permissão e conteúdo antes de devolver dados.
 const authAtual=await exigirUsuarioLogado(event);if(!authAtual.ok)return responder(authAtual.status,{erro:authAtual.erro});
 if(authAtual.userId!==auth.userId)falhar('Sessão alterada.',403);
 const atual=await carregarEscopo(event,authAtual.userId,body),storeAtual=persistencia(atual.c,atual.empresa,atual.processo,authAtual.userId);
 const docAtual=await storeAtual.abrir(body);storeAtual.exigirVersao(docAtual,body);
 const perfilAtual=await identificacaoKit(atual.c);if(perfilAtual.pendencias.length)pendente(perfilAtual.pendencias.join(' '));
 const itensAtuais=await carregarItensSelecionados({rest:atual.c.rest,organizacaoId:atual.empresa.organizacao_id,processoId:atual.processo.id,itemIds:docAtual.dados.proposta?.itemIds||[]});
 await verificarOrigemSelecionada({request:atual.c.request,organizacaoId:atual.empresa.organizacao_id,processoId:atual.processo.id,itemIds:docAtual.dados.proposta?.itemIds||[]});
 const ctxAtual={userId:authAtual.userId,empresa:atual.empresa,processo:atual.processo,perfil:perfilAtual.perfil,itens:itensAtuais,extra:await carregarExtra(atual.c,atual.empresa,atual.processo,true)};
 if(docAtual.tipo!=='proposta'||docAtual.revisado_por!==authAtual.userId||docAtual.revisao_versao!==docAtual.versao||docAtual.revisao_hash!==resultado.revisaoHash||prepararPeca(ctxAtual,{tipo:docAtual.tipo,...docAtual.dados},docAtual).revisaoHash!==resultado.revisaoHash)falhar('Proposta alterada durante a preparação.',409);
 if(acaoLeitura){const leitura=await ponteLeitura({event,body,c:atual.c,documento:docAtual,resultado});return responder(leitura.status||200,leitura);}
 const operacao=await prepararOperacao({documento:documentoPublico(docAtual),revisaoVigente:true},ctxAtual,evidencia);
 return responder(operacao.valido?200:409,operacao);
 }
 // estrutura: proposta em dados (certame, itens, condições, declarações, avisos) para o conferidor comparar com o edital; sem CPF nem banco.
 if(body.acao==='preparar')return responder(200,{previa:resultado.previa,revisaoHash:resultado.revisaoHash,...(resultado.estrutura?{estrutura:resultado.estrutura}:{})});
 // Marcador [PREENCHER: campo] aparece na prévia, mas bloqueia revisão e exportação.
 if(resultado.previa.texto.includes(MARCADOR))pendente('Preencha os campos marcados [PREENCHER] antes de revisar ou exportar.');
 if(body.revisado!==true)pendente('Confirme a revisão dos dados e do conteúdo para este edital.');
 if(typeof body.revisaoHash!=='string'||body.revisaoHash!==resultado.revisaoHash)falhar('Dados alterados. Prepare e confira uma nova prévia.',409);
 if(body.acao==='confirmarRevisao')return responder(200,{documento:documentoPublico(await store.gravar({...body,tipo:documento.tipo},documento.dados,resultado))});
 if(documento&&(documento.revisado_por!==auth.userId||documento.revisao_versao!==documento.versao||documento.revisao_hash!==resultado.revisaoHash))falhar('Prepare e confirme sua revisão desta peça antes de exportar.',409);
 // Proposta: CPF e banco entram sempre (sem CPF no perfil, a linha sai em branco para preencher). Declaração: só se pedir CPF.
 const proposta=payload.tipo==='proposta',qual=proposta&&body.peca==='ficha'?'ficha':'principal';
 if(body.peca!==undefined&&!(proposta&&['proposta','ficha'].includes(body.peca)))falhar('Solicitação inválida.',400);
 const sens={cpf:proposta||resultado.precisaCpf?await lerCpf(c,empresa):null,data:dataPorExtenso(),banco:proposta&&qual==='principal'?await lerBanco(c,empresa):null};
 const formato=documento?.formato===2?2:1;
 return responder(200,await saidaArquivo(c,empresa,body,resultado.documento(sens,qual),ext=>resultado.nome(qual==='ficha'?'Ficha técnica':proposta?'Proposta':resultado.titulo.slice(0,70),ext),
  proposta&&formato!==2&&qual==='principal'?logo=>docx(resultado,{formato,logo,sens}):null));
 }catch(e){return responder(...erroKit(e,body));}
};
}
module.exports={handler:criarHandler(),criarHandler};
