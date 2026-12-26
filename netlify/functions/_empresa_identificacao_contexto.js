const {falhar,LIMITES,caminhoPermitido}=require('./_empresa_identificacao');
const {createHash}=require('node:crypto');
const URL='https://lsqjamqvmrcyrvowndiu.supabase.co';
const ANON='sb_publishable_yH695cc52QUKYfFEgV5RwQ_0a8GLIeb';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function carregarContextoIdentificacao(event,userId,empresaId){
 const token=event.headers?.authorization||event.headers?.Authorization;
 const request=async(path,op={})=>{const r=await fetch(URL+path,{...op,headers:{apikey:ANON,Authorization:token,...op.headers}});if(!r.ok)falhar('Não foi possível concluir agora. Tente de novo em instantes.',r.status===403?403:503);return r;};
 const rest=async path=>(await request('/rest/v1/'+path)).json();
 // Leituras que não dependem uma da outra saem juntas (07/12: em fila eram 5 idas ao banco antes de qualquer resposta).
 // As conferências seguem na mesma ordem de antes; empresa e documentos só são lidos depois do cadastro e do gate.
 const juntas=promessas=>{for(const p of promessas)p.catch(()=>{});return promessas;};
 const [pClientes,pGate]=juntas([rest(`clientes?id=eq.${userId}&select=status`),request('/rest/v1/rpc/identificacao_empresa_habilitada',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})]);
 const clientes=await pClientes;if(clientes[0]?.status!=='aprovado')falhar('Acesso não autorizado.',403);
 const gate=await pGate;if(await gate.json()!==true)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 const empresas=await rest(`operacao_empresas?id=eq.${empresaId}&ativo=eq.true&select=id,organizacao_id,razao_social,cnpj`);const empresa=empresas[0];if(!empresa)falhar('Empresa indisponível.',404);
 // Uma leitura RLS real da tabela nova é obrigatória: sem migração, falha fechada.
 const [pPerfis,pDocumentos]=juntas([rest(`operacao_identificacao_empresa?empresa_id=eq.${empresa.id}&select=*`),rest(`operacao_documentos?empresa_id=eq.${empresa.id}&select=id,empresa_id,organizacao_id,tipo,titulo,arquivo_nome,arquivo_caminho,criado_em`)]);
 const perfis=await pPerfis;const documentos=await pDocumentos;
 const documento=id=>{const d=documentos.find(d=>d.id===id);if(!d||!caminhoPermitido(d.arquivo_caminho,empresa.organizacao_id,empresa.id))falhar('Documento indisponível.',404);return d;};
 const baixar=async d=>{const r=await request('/storage/v1/object/authenticated/operacao-documentos/'+d.arquivo_caminho.split('/').map(encodeURIComponent).join('/'));if(Number(r.headers.get('content-length'))>LIMITES.upload)falhar('Documento excede 4 MiB.',413);const reader=r.body.getReader();let total=0;const chunks=[];try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>LIMITES.upload)falhar('Documento excede 4 MiB.',413);chunks.push(Buffer.from(value));}}finally{await reader.cancel();}return Buffer.concat(chunks);};
 // dadosAnteriores: só para a tela pré-preencher depois da invalidação (ex.: CNPJ corrigido); nunca vale como confirmado.
 const perfilPublico=p=>p?{dados:p.invalidado_em?null:p.dados_confirmados,dadosAnteriores:p.invalidado_em&&p.dados_confirmados&&typeof p.dados_confirmados==='object'?p.dados_confirmados:null,proveniencia:p.proveniencia,confirmadoEm:p.confirmado_em,confirmadoPor:p.confirmado_por,versao:p.versao,status:p.invalidado_em?'invalidado':'confirmado',invalidadoEm:p.invalidado_em}:null;

 const validarPerfil=async()=>{
 let perfil=perfis[0];if(perfil&&!Array.isArray(perfil.proveniencia))perfil={...perfil,invalidado_em:new Date().toISOString()};if(perfil&&!perfil.invalidado_em){for(const p of perfil.proveniencia){try{const d=documento(p.documentoId);if(d.arquivo_caminho!==p.arquivoCaminho||hash(await baixar(d))!==p.hash){perfil={...perfil,invalidado_em:new Date().toISOString()};break;}}catch{perfil={...perfil,invalidado_em:new Date().toISOString()};break;}}}
 return perfil;
 };
 return {empresa,documentos,perfis,documento,baixar,perfilPublico,validarPerfil,request,rest};
}
// CPF do representante: o papel authenticated não tem SELECT na coluna (seguranca_aprovacao_20261119.sql, M3). Quem chama
// já conferiu com o token do usuário que ele é gestor/operador da empresa; aqui só a leitura da coluna, com a chave de serviço.
async function lerCpfRepresentante(empresa){
 const svc=process.env.SUPABASE_SERVICE_ROLE_KEY;if(!svc)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 const r=await fetch(`${URL}/rest/v1/operacao_perfil_empresa?empresa_id=eq.${encodeURIComponent(empresa.id)}&organizacao_id=eq.${encodeURIComponent(empresa.organizacao_id)}&select=cpf_representante`,{headers:{apikey:svc,Authorization:'Bearer '+svc},signal:globalThis.AbortSignal.timeout(8000)});
 if(!r.ok)falhar('Não foi possível concluir agora. Tente de novo em instantes.',503);
 return (await r.json())[0]?.cpf_representante??null;
}
module.exports={carregarContextoIdentificacao,lerCpfRepresentante};
