/* global module, require */
// Agente de peças do Jurídico (juridico-ui.js, aba "Montar peça"). Mesmo módulo no navegador e no Node (testes e
// netlify/functions/juridico-peca.js). Escolhe o modelo de juridico-base.js, calcula o prazo por juridico-prazos.js,
// junta o que já está guardado do processo (resultado dos itens, chat/avisos do monitor, resumo do edital) e devolve
// os campos do modelo pré-preenchidos. A IA (opcional) só redige fatos, fundamentos e pedido; o resto é determinístico.
// Nada aqui protocola: a peça vai para a aba "Modelos de peças", onde a pessoa revisa, marca "Revisei" e baixa.
(function (global) {
  'use strict';
  const base = global.JuridicoBase || (typeof require === 'function' ? require('./juridico-base.js') : null);
  const prazos = global.JuridicoPrazos || (typeof require === 'function' ? require('./juridico-prazos.js') : null);

  const AVISO = 'Peça pré-montada pelo agente com os dados guardados do processo. Revise fatos, fundamentos, destinatário e prazo '
    + 'antes de usar: o LicitaPlena não protocola nada, o envio é feito por você no portal do órgão.';
  const REVISAR = (o) => `[PREENCHER: ${o}]`;

  // tipo = código do modelo. evento/prazo: chave e linha de juridico-prazos.js; dataProcesso: data do processo que serve de
  // início (abertura = data da sessão; ata = data do resultado); rotuloData: o que a pessoa informa quando o processo não tem.
  const TIPOS = Object.freeze({
    esclarecimento: { evento: 'abertura', prazo: 'esclarecimento', dataProcesso: 'abertura', rotuloData: 'Data da abertura (sessão)',
      situacao: 'Use quando o edital está confuso ou contraditório e você precisa entender antes de cotar. Só pergunta, não pede mudança. Qualquer pessoa pode pedir, até 3 dias úteis antes da abertura (art. 164 da Lei 14.133).' },
    impugnacao: { evento: 'abertura', prazo: 'impugnacao', dataProcesso: 'abertura', rotuloData: 'Data da abertura (sessão)',
      situacao: 'Use quando uma regra do edital é ilegal ou restringe a disputa (marca sem justificativa, atestado acima do permitido, prazo curto). Prazo: até 3 dias úteis antes da abertura (art. 164). Depois disso, só recurso ou representação ao tribunal de contas.' },
    intencao_recurso: { situacao: 'Texto curto para o chat da sessão, logo depois da decisão (aceitação, recusa, habilitação ou inabilitação). Tem de ser imediato, senão o direito de recorrer se perde (art. 165, § 1º, I). As razões vêm depois, em 3 dias úteis.' },
    recurso: { evento: 'ata', prazo: 'recurso', dataProcesso: 'ata', rotuloData: 'Data da intimação ou da ata',
      situacao: 'Razões do recurso contra o julgamento das propostas ou contra a habilitação/inabilitação. Só é conhecido se a intenção foi manifestada na sessão. Prazo: 3 dias úteis da intimação ou da lavratura da ata (art. 165, I).' },
    contrarrazao: { evento: 'recurso', prazo: 'contrarrazao', rotuloData: 'Data da divulgação do recurso da outra empresa',
      situacao: 'Defesa da decisão que favoreceu sua empresa, contra o recurso de outro licitante. Prazo: 3 dias úteis da intimação pessoal ou da divulgação do recurso (art. 165, § 4º).' },
    recurso_sancao: { evento: 'sancao_decisao', prazo: 'recurso-sancao', rotuloData: 'Data da intimação da sanção',
      situacao: 'Contra advertência, multa ou impedimento de licitar e contratar já aplicados. Prazo: 15 dias úteis da intimação (art. 166). Se a sanção for inidoneidade, o caminho é o pedido de reconsideração (art. 167), no mesmo prazo.' },
    reequilibrio: { situacao: 'Depois de contratado (ou com ata assinada), quando um fato imprevisível ou de consequência incalculável aumentou o custo e rompeu o equilíbrio do contrato. Peça durante a vigência e antes de eventual prorrogação (art. 131, parágrafo único).' },
  });

  // Texto de partida dos fundamentos: só dispositivos conferidos na lei. O marcador [PREENCHER] obriga a pessoa a escrever o
  // argumento do caso (a tela não libera o download com marcador no texto).
  const FUNDAMENTOS = Object.freeze({
    impugnacao: 'É vedado ao agente público admitir, prever ou incluir no edital situações que comprometam, restrinjam ou frustrem o caráter competitivo do processo licitatório (art. 9º, I, "a", da Lei nº 14.133/2021), e a licitação deve observar, entre outros, os princípios da igualdade, da competitividade, da proporcionalidade e da motivação (art. 5º).',
    recurso: 'O desatendimento de exigências meramente formais que não comprometam a aferição da qualificação do licitante ou a compreensão do conteúdo de sua proposta não importa o seu afastamento da licitação (art. 12, III, da Lei nº 14.133/2021). Na análise dos documentos de habilitação, erros ou falhas que não alterem a substância dos documentos podem ser sanados, e a diligência permite complementar informações sobre documentos já apresentados (art. 64, I e § 1º).',
    contrarrazao: 'A decisão recorrida observou o edital e o julgamento objetivo (art. 5º da Lei nº 14.133/2021). Ainda que algum ponto do recurso fosse acolhido, só se invalida o ato insuscetível de aproveitamento (art. 165, § 3º).',
    recurso_sancao: 'Na aplicação da sanção devem ser considerados a natureza e a gravidade da infração, as peculiaridades do caso concreto, as circunstâncias agravantes ou atenuantes, os danos para a Administração e a implantação ou o aperfeiçoamento de programa de integridade (art. 156, § 1º, da Lei nº 14.133/2021), com defesa prévia no processo (arts. 157 e 158) e decisão motivada (art. 5º).',
  });
  const PEDIDOS = Object.freeze({
    impugnacao: `Requer a exclusão ou a alteração da cláusula impugnada. ${REVISAR('diga exatamente o que deve mudar')}`,
    recurso: `Requer a reforma da decisão recorrida, para ${REVISAR('aceitar a proposta / habilitar a recorrente / desclassificar ou inabilitar a empresa X')}.`,
    contrarrazao: 'Requer a manutenção integral da decisão recorrida.',
    recurso_sancao: 'Requer a anulação da sanção aplicada ou, subsidiariamente, a sua substituição por sanção mais branda ou a redução da multa, pelos critérios do art. 156, § 1º, da Lei nº 14.133/2021.',
  });

  const CAMPOS_IA = new Set(['fatos', 'fundamentos', 'pedido', 'decisao', 'motivo', 'clausula', 'duvida', 'evento', 'recorrente', 'sancao', 'item']);
  const SITUACOES_PERDA =new Set(['desclassificado', 'inabilitado', 'perdido']);
  const TIPOS_MUDANCA = new Set(['chat', 'resultado', 'esclarecimento', 'impugnacao', 'aviso', 'retificacao', 'item_alterado', 'item_cancelado']);
  // eslint-disable-next-line no-control-regex -- texto vindo do banco: tira controle, mantém quebra de linha
  const limpar = (v, max) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/[{}]/g, ' ').trim().slice(0, max);
  const DIA_ISO = /^(\d{4})-(\d{2})-(\d{2})/;
  const DIA_BR = /^(\d{2})\/(\d{2})\/(\d{4})/;
  function diaIso(v) {
    const s = String(v || '').trim();
    if (DIA_ISO.test(s)) return s.slice(0, 10);
    const m = s.match(DIA_BR);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
  }
  const diaBr = (v) => { const d = diaIso(v); return d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : ''; };
  const formatarCnpj = (v) => { const c = String(v || '').replace(/\D/g, ''); return c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : limpar(v, 30); };

  const escolherModelo = (tipo) => (Object.hasOwn(TIPOS, tipo) ? base.obterModelo(tipo) : null);

  // Último dia do prazo da peça a partir da data do evento (AAAA-MM-DD ou DD/MM/AAAA). null se a peça não tem prazo contável.
  function prazoDaPeca(tipo, dia) {
    const t = TIPOS[tipo];
    const iso = diaIso(dia);
    if (!t?.evento || !iso) return null;
    return prazos.calcular(t.evento, iso)?.find((l) => l.codigo === t.prazo) || null;
  }

  // Isolamento por empresa: só processos da empresa ativa (sem empresa escolhida, a lista do usuário inteira, que a RLS já filtra).
  const processosDaEmpresa = (lista, empresaId) => (Array.isArray(lista) ? lista : []).filter((p) => !empresaId || p?.empresa_id === empresaId);

  // O que o banco já guardou, resumido e com tamanho limitado (vai para a tela e, se a pessoa quiser, para a IA).
  function montarContexto({ processo, itens, mudancas, resumo } = {}) {
    const perdas = (Array.isArray(itens) ? itens : []).filter((i) => SITUACOES_PERDA.has(i?.situacao))
      .slice(0, 20).map((i) => ({ item: limpar(i.identificador, 40), situacao: i.situacao, motivo: limpar(i.motivo, 600) }));
    const motivoGeral = limpar(processo?.motivo_perda, 600);
    const registros = (Array.isArray(mudancas) ? mudancas : []).filter((m) => TIPOS_MUDANCA.has(m?.tipo) && m.resumo)
      .map((m) => ({ data: diaBr(m.ocorrido_em || m.detectado_em), tipo: m.tipo, texto: limpar(m.resumo, 600) }))
      .sort((a, b) => String(diaIso(a.data)).localeCompare(String(diaIso(b.data)))).slice(-20);
    return {
      processo: { numero: limpar(processo?.numero, 80), orgao: limpar(processo?.orgao, 200), objeto: limpar(processo?.objeto, 600), modalidade: limpar(processo?.modalidade, 80) },
      perdas, motivoGeral, registros, resumoEdital: limpar(resumo, 3000),
    };
  }

  // Fatos sem IA: só o que está registrado, com marcador para a pessoa completar.
  function fatosDoContexto(ctx) {
    const partes = [];
    if (ctx.perdas.length || ctx.motivoGeral) {
      partes.push(`Conforme registrado no processo:\n${[...ctx.perdas.map((p) => `- Item ${p.item || '?'}: ${p.situacao}${p.motivo ? ` – ${p.motivo}` : ''}`),
        ...(ctx.motivoGeral ? [`- ${ctx.motivoGeral}`] : [])].join('\n')}`);
    }
    if (ctx.registros.length) partes.push(`Registros da sessão e do portal:\n${ctx.registros.map((r) => `- ${r.data ? `${r.data}: ` : ''}${r.texto}`).join('\n')}`);
    return partes.length ? `${partes.join('\n\n')}\n${REVISAR('confira e conte os fatos com suas palavras')}` : '';
  }

  // tipo, processo {empresa_id, numero, orgao, objeto, abertura, ata}, empresa {id, razao_social, cnpj}, perfil {endereco,
  // representante, cargo}, contexto (montarContexto), rascunho (IA, opcional), dataEvento (início do prazo), hoje (DD/MM/AAAA).
  function montarPeca({ tipo, processo, empresa, perfil, contexto, rascunho, dataEvento, hoje } = {}) {
    const modelo = escolherModelo(tipo);
    if (!modelo) throw new Error('Tipo de peça desconhecido.');
    if (!processo) throw new Error('Escolha o processo.');
    if (empresa?.id && processo.empresa_id !== empresa.id) throw new Error('Este processo não é da empresa ativa.');
    const t = TIPOS[tipo];
    const ctx = contexto || montarContexto({ processo });
    const inicio = dataEvento || (t.dataProcesso ? processo[t.dataProcesso] : null);
    const prazo = prazoDaPeca(tipo, inicio);
    const primeiraPerda = ctx.perdas[0];
    const dados = {
      razao_social: empresa?.razao_social, cnpj: formatarCnpj(empresa?.cnpj), endereco: perfil?.endereco, representante: perfil?.representante,
      cargo: perfil?.cargo, data: hoje, orgao: processo.orgao, numero_edital: processo.numero, objeto: processo.objeto,
      data_abertura: diaBr(processo.abertura), data_intimacao: t.evento && t.evento !== 'abertura' ? diaBr(inicio) : '', prazo_final: prazo?.texto || '',
      fatos: fatosDoContexto(ctx), fundamentos: FUNDAMENTOS[tipo] ? `${FUNDAMENTOS[tipo]}\n${REVISAR('mostre por que isso se aplica ao seu caso')}` : '',
      pedido: PEDIDOS[tipo] || '',
      item: primeiraPerda?.item ? `item ${primeiraPerda.item}` : '',
      decisao: primeiraPerda ? `${primeiraPerda.situacao === 'inabilitado' ? 'a inabilitação' : 'a desclassificação'} da nossa proposta${primeiraPerda.motivo ? `, com o motivo: "${primeiraPerda.motivo}"` : ''}` : '',
    };
    // Rascunho da IA: só os campos de texto livre deste modelo (nunca empresa, CNPJ, datas ou prazo), texto puro e limitado;
    // vazio não apaga o que já foi montado.
    for (const [k, v] of Object.entries(rascunho || {})) {
      if (CAMPOS_IA.has(k) && modelo.campos.includes(k) && typeof v === 'string' && v.trim()) dados[k] = limpar(v, 6000);
    }
    const { texto, faltando } = base.preencherModelo(modelo, dados);
    return { tipo, modelo: modelo.codigo, titulo: modelo.titulo, situacao: t.situacao, prazo, dados, texto, faltando, aviso: AVISO };
  }

  const api = { TIPOS, FUNDAMENTOS, AVISO, CAMPOS_IA, escolherModelo, prazoDaPeca, processosDaEmpresa, montarContexto, montarPeca, diaIso, diaBr };
  global.JuridicoAgente = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
