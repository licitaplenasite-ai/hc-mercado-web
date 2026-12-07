// Catálogo do sistema CRM: empresas e processos que o usuário logado pode abrir.
// Versão de produção da descoberta QA (docs/qa/qa-real-isolado/descoberta-contextos.cjs), sem allowlist:
// - Só usuário logado (exigirUsuarioLogado) e com cadastro aprovado (clientes.status), igual ao login.html.
// - Lê tudo com o token do PRÓPRIO usuário: a RLS é a barreira final. Sem chave de serviço, então nunca
//   enxerga dado de outra organização mesmo que a regra abaixo tenha falha.
// - Mesma regra de vínculo da descoberta e de criar-processo: membro gestor/operador da organização,
//   com empresa_id nulo (toda a organização) ou igual à empresa.
// - Falha fechado se a fonte devolver o máximo de linhas, em vez de entregar lista truncada.
// - Processo arquivado não entra (status 'arquivado', mesmo valor do painel.html).
// - Devolve os campos de exibição (número, objeto, status, prazo) para o Hoje montar a lista com uma requisição só;
//   o controlador confirma o processo no kit-documentos (acao consultar) só quando o usuário o abre.
// - Certidões vencidas ou vencendo em até 30 dias e prazos/agenda dos próximos 7 dias, contados pelo dia de Brasília,
//   com o mesmo token e o mesmo vínculo. Falha (ou limite de linhas) num desses blocos devolve o bloco como null,
//   nunca lista truncada, e não derruba o catálogo.
// - Sanções vigentes (CEIS/CNEP, tabela sancoes_empresas) das empresas autorizadas, pelo CNPJ: mesma regra de bloco.
//   Tabela ausente (SQL ainda não aplicado) omite o bloco em vez de mostrar erro.
// - Contratos (operacao_contratos_publicos, etapa 8 da esteira): vencimento a até 90 dias e pagamento atrasado (liquidado
//   sem pagamento há mais de 30 dias). Mesma regra de bloco; a conta de dias é a de contrato-publico.js.
// - Meu dia (meu-dia.js): prazos e agenda abertos vencidos há até 30 dias também vêm (dias negativos = atrasado), e as
//   tarefas com data do cartão do Funil (operacao_processos.tarefas_card, funil_v3.sql) na mesma janela. Coluna ausente
//   (SQL ainda não aplicado) omite o bloco de tarefas.
// - Cartões do Funil parados além do limite da etapa (funil_crm.sql + funil-crm-ui.js, a mesma conta do selo do Funil).
// - Velocidade (07/12: levava 5 s no ar, eram 13 leituras ao Supabase uma atrás da outra): agora são duas idas. Na primeira
//   saem juntas a validação da sessão, o cadastro, os vínculos e as empresas; na segunda, todo o resto. As regras de
//   acesso são as mesmas: nada é devolvido antes de a sessão validar e todo filtro por organização/empresa continua aqui.
const {cabecalhosPadrao,exigirUsuarioLogado}=require('./_auth');
const {sancoesDoCnpj,textoSancao}=require('../../sancoes-ui.js');
const {alertasDoContrato,DIAS_PAGAMENTO_ATRASADO}=require('../../contrato-publico.js');
const FunilTarefas=require('../../funil-tarefas-ui.js');
const FunilCrm=require('../../funil-crm-ui.js');
const URL='https://lsqjamqvmrcyrvowndiu.supabase.co';
const ANON='sb_publishable_yH695cc52QUKYfFEgV5RwQ_0a8GLIeb';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PAPEIS_ACESSO=['gestor','operador'];
const MAX_LINHAS=1000;
const emLista=ids=>'('+ids.join(',')+')';
const uuid=v=>typeof v==='string'&&UUID.test(v);
// Exibição: sempre string, com teto (mesmos limites do cadastro de processo para número e objeto).
const texto=(v,max)=>typeof v==='string'?v.slice(0,max):'';
// Brasília é UTC-3 fixo (sem horário de verão desde 2019), mesma conta do painel.html (diaBrasilia).
const MS_DIA=864e5,FUSO_BR=-3*36e5,DIAS_CERTIDAO=30,DIAS_PRAZO=7,DIAS_ATRASO=30;
const diaBrasilia=ms=>Math.floor((ms+FUSO_BR)/MS_DIA);
// vencimento de documento é coluna date (AAAA-MM-DD). Vencido (<0), até 30 dias ou fora (null).
function situacaoCertidao(vencimento,hoje){
 if(typeof vencimento!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(vencimento))return null;
 const dias=Math.floor(Date.parse(vencimento+'T00:00:00Z')/MS_DIA)-hoje;
 if(!Number.isFinite(dias)||dias>DIAS_CERTIDAO)return null;
 return {dias,situacao:dias<0?'vencido':'vencendo'};
}
// vencimento de prazo/agenda é timestamptz. Dias de -30 (vencido há 30 dias) a 7 no calendário de Brasília; fora disso, null.
function diasDoPrazo(vencimento,hoje){
 const ms=typeof vencimento==='string'?Date.parse(vencimento):NaN;
 if(!Number.isFinite(ms))return null;
 const dias=diaBrasilia(ms)-hoje;
 return dias>=-DIAS_ATRASO&&dias<=DIAS_PRAZO?dias:null;
}

// Tarefas abertas com data do cartão do Funil (mesma conta de funil-tarefas-ui.js, inclusive os prazos automáticos).
// Esclarecimento, impugnação e disputa automáticos ficam de fora: o Meu dia já os mostra pela tabela de prazos
// (prazos_legais.sql) e pela data da sessão. Processo perdido ou contratado não entra (mesma regra de processos.html).
const AUTO_REPETIDO=['esclarecimento','impugnacao','disputa'];
// Uma leitura só dos cartões ativos serve as tarefas e os parados (eram duas, em fila, depois da lista de processos).
// Sai junto com a lista de processos: filtra pela empresa, e cada bloco só aproveita o processo que está no catálogo.
const FORA_DO_FUNIL=['perdido','contratado'];
const lerCartoes=(ids,ler)=>{
 const base=`operacao_processos?empresa_id=in.${emLista(ids)}&status=not.in.${emLista(['arquivado',...FORA_DO_FUNIL])}&select=id,status,atualizado_em,checklist_funil,tarefas_card,data_sessao,data_resultado`;
 return lerComRecuo(ler,[base+',etapa_id,etapa_desde',base+',etapa_id',base]);
};
// Leitura adiantada que não derruba ninguém: quem usa recebe {v} (linhas) ou {e} (erro) e decide.
const assentar=p=>p.then(v=>({v}),e=>({e}));
const semFonte=e=>e.status===400||e.status===404?undefined:null;
async function blocoTarefas(aguardarContextos,cartoes,hoje){
 const ativos=new Map((await aguardarContextos).filter(c=>!FORA_DO_FUNIL.includes(c.status)).map(c=>[c.processoId,c]));
 if(!ativos.size)return [];
 const {v:linhas,e}=await cartoes;
 if(e)return semFonte(e);
 const semRepetidas=card=>({...(card||{}),secoes:(Array.isArray(card?.secoes)?card.secoes:FunilTarefas.MODELO_PADRAO)
  .map(s=>({...s,tarefas:(Array.isArray(s?.tarefas)?s.tarefas:[]).filter(t=>!AUTO_REPETIDO.includes(t?.auto))}))});
 const processos=linhas.filter(l=>l&&ativos.has(l.id)).map(l=>({id:l.id,objeto:'',empresaId:ativos.get(l.id).empresaId,
  tarefas_card:semRepetidas(l.tarefas_card),abertura:l.data_sessao,ata:l.data_resultado}));
 return FunilTarefas.eventosAgenda(processos).flatMap(ev=>{
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(ev.inicio)))return [];
  const dias=Math.floor(Date.parse(ev.inicio.slice(0,10)+'T00:00:00Z')/MS_DIA)-hoje;
  return dias>=-DIAS_ATRASO&&dias<=DIAS_PRAZO?[{id:texto(ev.id,90),empresaId:ev.empresaId,processoId:ev.processoId,titulo:texto(ev.titulo,160),inicio:ev.inicio,dias,responsavel:texto(ev.responsavel,80)}]:[];
 });
}

// Cartões parados: [{empresaId,processoId,dias,limite,aproximada}], null em falha, undefined sem as colunas do Funil.
// Sem funil_crm.sql (etapa_desde/limite_parado_dias): conta da última atualização (aproximado) e usa o limite padrão do estágio.
async function lerComRecuo(ler,caminhos){
 for(const [i,c] of caminhos.entries()){
  try{return await ler(c);}catch(e){if(e.status!==400||i===caminhos.length-1)throw e;}
 }
}
// As etapas vêm da organização inteira (são poucas) para sair junto com o resto; falha nelas só pesa se algum cartão tem etapa.
async function blocoParados(aguardarContextos,cartoes,etapasDaOrg,agora){
 const ativos=new Map((await aguardarContextos).filter(c=>!FORA_DO_FUNIL.includes(c.status)).map(c=>[c.processoId,c]));
 if(!ativos.size)return [];
 const {v:linhas,e}=await cartoes;
 if(e)return semFonte(e);
 const etapas=await etapasDaOrg;
 if(etapas.e&&linhas.some(l=>uuid(l?.etapa_id)))return semFonte(etapas.e);
 const porEtapa=new Map((etapas.v||[]).map(x=>[x.id,x]));
 return linhas.filter(l=>l&&ativos.has(l.id)).flatMap(l=>{
  const etapa=porEtapa.get(l.etapa_id)||null;
  const estado=FunilCrm.estadoParado({etapaDesde:l.etapa_desde,atualizadoEm:l.atualizado_em,checklistFunil:l.checklist_funil,tarefasCard:l.tarefas_card},
   FunilCrm.limiteDaEtapa(etapa,etapa?.status_sistema||l.status),agora);
  return estado?.parado?[{empresaId:ativos.get(l.id).empresaId,processoId:l.id,dias:estado.dias,limite:estado.limite,aproximada:estado.aproximada===true}]:[];
 }).sort((a,b)=>b.dias-a.dias);
}

// Sanções vigentes por empresa: [{empresaId,cadastro,tipo,dataFim,texto}], null em falha, undefined se a tabela não existe.
async function blocoSancoes(empresas,ler,hojeIso){
 const cnpjs=[...new Set(empresas.map(e=>String(e.cnpj||'').replace(/\D/g,'')).filter(c=>c.length===14))];
 if(!cnpjs.length)return [];
 let linhas;
 try{linhas=await ler(`sancoes_empresas?cnpj=in.${emLista(cnpjs)}&fora_da_lista=eq.false&select=cadastro,cnpj,tipo_sancao,data_inicio,data_fim,fora_da_lista&order=data_fim.desc.nullsfirst`);}
 catch(e){return e.status===404?undefined:null;}
 return empresas.flatMap(e=>sancoesDoCnpj(linhas,e.cnpj,hojeIso).vigentes.map(s=>({empresaId:e.id,cadastro:s.cadastro,tipo:texto(s.tipo_sancao,300),dataFim:s.data_fim||null,texto:textoSancao(s,hojeIso)})))
  .sort((a,b)=>a.cadastro.localeCompare(b.cadastro)); // CEIS (impede contratar) antes de CNEP
}

// Contratos com alerta: [{empresaId,processoId,numero,tipo:'vencimento'|'pagamento',...}], null em falha, undefined se a tabela não existe.
async function blocoContratos(ids,ler,hoje,aguardarContextos){
 const dia=d=>new Date(d*MS_DIA).toISOString().slice(0,10);
 const hojeIso=dia(hoje),ate=dia(hoje+90),antes=dia(hoje-DIAS_PAGAMENTO_ATRASADO);
 let linhas;
 try{linhas=await ler(`operacao_contratos_publicos?empresa_id=in.${emLista(ids)}&or=(and(vigencia_fim.gte.${hojeIso},vigencia_fim.lte.${ate}),liquidado_sem_pagamento_desde.lt.${antes})&select=empresa_id,organizacao_id,processo_id,tipo,numero,vigencia_fim,valor_global,valor_empenhado,a_pagar,liquidado_sem_pagamento_desde`);}
 catch(e){return e.status===404?undefined:null;}
 const abertos=new Map((await aguardarContextos).map(c=>[c.processoId,c.empresaId]));
 return linhas.filter(c=>c&&uuid(c.processo_id)&&abertos.get(c.processo_id)===c.empresa_id)
  .flatMap(c=>alertasDoContrato(c,hojeIso).map(a=>({empresaId:c.empresa_id,processoId:c.processo_id,numero:texto(c.numero,60),tipoContrato:c.tipo,...a})))
  .sort((a,b)=>(a.tipo==='pagamento'?0:1)-(b.tipo==='pagamento'?0:1)||(a.dias??0)-(b.dias??0));
}

// Id do usuário lido do próprio token, só para as primeiras leituras saírem junto com a validação da sessão. Não vale como
// prova: as leituras usam o token (o banco confere a assinatura e aplica a RLS) e o handler só segue se exigirUsuarioLogado
// devolver o mesmo id. Token que não é JWT devolve null e tudo espera a validação, como antes.
function idDoToken(cabecalho){
 try{return JSON.parse(globalThis.atob(cabecalho.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).sub;}catch{return null;}
}

exports.handler=async event=>{
 // no-store: a resposta é o catálogo privado do usuário e não pode ficar em cache intermediário.
 const headers={...cabecalhosPadrao(event),'Cache-Control':'no-store'};
 const resposta=(status,body)=>({statusCode:status,headers,body:JSON.stringify(body)});
 if(event.httpMethod==='OPTIONS')return resposta(204,{});
 if(event.httpMethod!=='GET')return resposta(405,{erro:'Método não permitido.'});
 try{
const token=event.headers?.authorization||event.headers?.Authorization||'';
  const ler=async caminho=>{
   const r=await fetch(URL+'/rest/v1/'+caminho,{headers:{apikey:ANON,Authorization:token,Accept:'application/json'},signal:globalThis.AbortSignal.timeout(10000)});
   if(!r.ok)throw Object.assign(Error('leitura'),{status:r.status});
   const dados=await r.json();
   if(!Array.isArray(dados)||dados.length>=MAX_LINHAS)throw Error('Resposta de descoberta inválida ou incompleta');
   return dados;
  };
  // 1ª ida: cadastro, vínculos e empresas saem juntos. As empresas vêm sem filtro de organização na URL (a RLS já
  // limita ao que o usuário enxerga) e o filtro pelo vínculo gestor/operador continua abaixo, linha a linha.
  const iniciais=id=>{
   const leituras=[ler(`clientes?id=eq.${id}&select=status`),
    ler(`operacao_membros?usuario_id=eq.${id}&papel=in.${emLista(PAPEIS_ACESSO)}&select=usuario_id,organizacao_id,empresa_id,papel`),
    ler('operacao_empresas?ativo=eq.true&select=id,organizacao_id,razao_social,cnpj&order=razao_social')];
   for(const p of leituras)p.catch(()=>{}); // quem falhar é tratado no await de cada uma, abaixo
   return leituras;
  };
  const sub=idDoToken(token);
  const adiantadas=uuid(sub)?iniciais(sub):null;
  const auth=await exigirUsuarioLogado(event);if(!auth.ok)return resposta(auth.status,{erro:auth.erro});
  const userId=auth.userId;
  if(!uuid(userId))return resposta(401,{erro:'Sessão inválida.'});
  const [lerClientes,lerMembros,lerEmpresas]=adiantadas&&sub===userId?adiantadas:iniciais(userId);

  const clientes=await lerClientes;
  if(clientes[0]?.status!=='aprovado')return resposta(403,{erro:'Acesso não autorizado.'});

  const membros=(await lerMembros)
   .filter(m=>m&&m.usuario_id===userId&&PAPEIS_ACESSO.includes(m.papel)&&uuid(m.organizacao_id));
  const vazio={userId,empresas:[],contextos:[],certidoes:[],prazos:[]};
  const organizacoes=[...new Set(membros.map(m=>m.organizacao_id))];
  if(!organizacoes.length)return resposta(200,vazio);

  const empresas=(await lerEmpresas)
   .filter(e=>e&&uuid(e.id)&&membros.some(m=>m.organizacao_id===e.organizacao_id&&(m.empresa_id===null||m.empresa_id===e.id)));
  if(!empresas.length)return resposta(200,vazio);
  const porId=new Map(empresas.map(e=>[e.id,e]));
  const ids=[...porId.keys()];

  // 2ª ida: tudo o que depende só das empresas sai junto. Os blocos que cruzam com a lista de processos esperam por ela
  // (aguardarContextos) só na hora de filtrar, não para ler.
  // Processo só entra se a empresa autorizada e a organização baterem; linha extra da fonte nunca entra.
  const aguardarContextos=ler(`operacao_processos?empresa_id=in.${emLista(ids)}&status=neq.arquivado&select=id,empresa_id,organizacao_id,numero,objeto,status,data_sessao,orgao,origem_externa_id&order=criado_em.desc`)
   .then(processos=>processos.filter(p=>p&&uuid(p.id)&&p.status!=='arquivado'&&porId.get(p.empresa_id)?.organizacao_id===p.organizacao_id)
    .map(p=>({empresaId:p.empresa_id,processoId:p.id,numero:texto(p.numero,60),objeto:texto(p.objeto,500),status:texto(p.status,40),prazo:texto(p.data_sessao,40),orgao:texto(p.orgao,300),controle:texto(p.origem_externa_id,80)})));
  const hoje=diaBrasilia(Date.now());
  const inicio=new Date((hoje-DIAS_ATRASO)*MS_DIA-FUSO_BR).toISOString(),fim=new Date((hoje+DIAS_PRAZO+1)*MS_DIA-FUSO_BR).toISOString();
  const limiteCertidao=new Date((hoje+DIAS_CERTIDAO)*MS_DIA).toISOString().slice(0,10);
  const bloco=async fn=>{try{return await fn();}catch{return null;}};
  const empresaOk=(empresaId,org)=>porId.get(empresaId)?.organizacao_id===org;
  const janela=`vencimento=gte.${inicio}&vencimento=lt.${fim}&concluido_em=is.null&order=vencimento`;
  const cartoes=assentar(lerCartoes(ids,ler));
  const deEtapas=`operacao_funil_etapas?organizacao_id=in.${emLista(organizacoes)}&select=id,status_sistema`;
  const etapasDaOrg=assentar(lerComRecuo(ler,[deEtapas+',limite_parado_dias',deEtapas]));
  const [contextos,certidoes,prazos,contratos,tarefas,parados,sancoes]=await Promise.all([
   aguardarContextos,
   bloco(async()=>(await ler(`operacao_documentos?empresa_id=in.${emLista(ids)}&vencimento=lte.${limiteCertidao}&select=id,empresa_id,organizacao_id,tipo,titulo,vencimento&order=vencimento`))
    .filter(d=>d&&uuid(d.id)&&empresaOk(d.empresa_id,d.organizacao_id))
    .flatMap(d=>{const s=situacaoCertidao(d.vencimento,hoje);return s?[{empresaId:d.empresa_id,tipo:texto(d.tipo,120),titulo:texto(d.titulo,200),vencimento:d.vencimento,...s}]:[];})),
   bloco(async()=>{
    const [linhasProcesso,linhasAgenda,contextos]=await Promise.all([
     ler(`operacao_prazos_processo?organizacao_id=in.${emLista(organizacoes)}&${janela}&select=id,organizacao_id,processo_id,categoria,titulo,vencimento,concluido_em`),
     ler(`operacao_agenda?organizacao_id=in.${emLista(organizacoes)}&${janela}&select=id,organizacao_id,empresa_id,categoria,titulo,vencimento,concluido_em`),
     aguardarContextos]);
    const porProcesso=new Map(contextos.map(c=>[c.processoId,c]));
    const doProcesso=linhasProcesso
     .filter(p=>p&&uuid(p.id)&&!p.concluido_em&&porProcesso.has(p.processo_id)&&empresaOk(porProcesso.get(p.processo_id).empresaId,p.organizacao_id))
     .map(p=>({id:p.id,origem:'processo',empresaId:porProcesso.get(p.processo_id).empresaId,processoId:p.processo_id,categoria:texto(p.categoria,40),titulo:texto(p.titulo,200),vencimento:p.vencimento,dias:diasDoPrazo(p.vencimento,hoje)}));
    // Agenda sem empresa vale para a organização inteira: só aparece para quem é membro da organização toda.
    const daAgenda=linhasAgenda
     .filter(a=>a&&uuid(a.id)&&!a.concluido_em&&(a.empresa_id===null?membros.some(m=>m.organizacao_id===a.organizacao_id&&m.empresa_id===null):empresaOk(a.empresa_id,a.organizacao_id)))
     .map(a=>({id:a.id,origem:'agenda',empresaId:a.empresa_id,processoId:null,categoria:texto(a.categoria,40),titulo:texto(a.titulo,200),vencimento:a.vencimento,dias:diasDoPrazo(a.vencimento,hoje)}));
    return [...doProcesso,...daAgenda].filter(p=>p.dias!==null).sort((a,b)=>Date.parse(a.vencimento)-Date.parse(b.vencimento));
   }),
   blocoContratos(ids,ler,hoje,aguardarContextos),
   blocoTarefas(aguardarContextos,cartoes,hoje),
   blocoParados(aguardarContextos,cartoes,etapasDaOrg,Date.now()),
   blocoSancoes(empresas,ler,new Date(hoje*MS_DIA).toISOString().slice(0,10)),
  ]);
  return resposta(200,{userId,...(sancoes===undefined?{}:{sancoes}),...(contratos===undefined?{}:{contratos}),...(tarefas===undefined?{}:{tarefas}),...(parados===undefined?{}:{parados}),empresas:empresas.map(e=>({empresaId:e.id,razaoSocial:typeof e.razao_social==='string'?e.razao_social:''})),contextos,certidoes,prazos});
 }catch{
  return resposta(503,{erro:'Não foi possível carregar suas empresas agora. Tente de novo em instantes.'});
 }
};
exports.situacaoCertidao=situacaoCertidao;
exports.diasDoPrazo=diasDoPrazo;
exports.diaBrasilia=diaBrasilia;
exports.idDoToken=idDoToken;
