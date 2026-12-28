/* global window, module -- script de navegador (admin.html) e funções puras testadas no Node */
// Regras do painel do dono que dá para errar: quando um robô está atrasado, a cobertura dos estados e o motivo de
// uma falha do boletim em português simples. O resto do admin é tela (admin.html).
(function () {
  'use strict';

  // prazoHoras = de quanto em quanto tempo o robô roda (o boletim não roda no fim de semana; as bases e o vigia, 1 vez por semana).
  const ROBOS = [
    { codigo: 'pncp', nome: 'Editais do governo', faz: 'Busca os editais novos no portal nacional de compras do governo (PNCP).', prazoHoras: 24 },
    { codigo: 'ufs', nome: 'Editais por estado', faz: 'A cada 3 horas, busca de novo os estados que o portal do governo não entregou.', prazoHoras: 3 },
    { codigo: 'mercado', nome: 'Contratos e atas (Mercado)', faz: 'Traz os contratos assinados e as atas que alimentam o Mercado e o Analisar concorrente.', prazoHoras: 24 },
    { codigo: 'prospeccao', nome: 'Prospecção', faz: 'Junta os planos de compra dos órgãos, as atas com saldo e os contratos perto do fim.', prazoHoras: 24 },
    { codigo: 'sancoes', nome: 'Empresas punidas (Sanções)', faz: 'Baixa a lista do governo de empresas proibidas de contratar (CGU).', prazoHoras: 24 },
    { codigo: 'boletim', nome: 'Boletim por e-mail', faz: 'Manda os editais novos para cada cliente, de segunda a sexta.', prazoHoras: 72 },
    { codigo: 'lembretes', nome: 'Lembretes de prazo', faz: 'Avisa o cliente por e-mail e no celular quando o prazo da proposta está perto.', prazoHoras: 2 },
    { codigo: 'cobranca', nome: 'Cobrança', faz: 'Toda manhã, bloqueia quem passou da carência e manda os lembretes de vencimento.', prazoHoras: 24 },
    { codigo: 'bases_obra', nome: 'Tabelas de preço de obra', faz: 'Confere se saiu tabela nova do SINAPI, SICRO e outras bases oficiais.', prazoHoras: 168 },
    { codigo: 'vigia_normas', nome: 'Vigia de normas de obra', faz: 'Toda terça, procura decisões do TCU e normas novas sobre orçamento de obra.', prazoHoras: 168 },
    { codigo: 'precos', nome: 'Pesquisa de Preços pronta', faz: 'De madrugada, deixa prontas no Compras.gov as buscas mais comuns (geladeira, notebook, papel A4...), para a tela responder na hora.', prazoHoras: 24 },
    { codigo: 'fontes_extras', nome: 'Editais fora do PNCP', faz: 'A cada 6 horas, lê os portais de órgãos que não publicam no PNCP (ex.: AADC) e junta os editais ao Boletim.', prazoHoras: 6 },
  ];
  const TOTAL_UFS = 27;

  function haQuanto(iso, agora) {
    const horas = (agora - new Date(iso).getTime()) / 3600000;
    if (!(horas >= 0)) return 'agora';
    if (horas < 1) return 'há menos de 1 hora';
    if (horas < 48) return `há ${Math.round(horas)} hora${Math.round(horas) === 1 ? '' : 's'}`;
    return `há ${Math.round(horas / 24)} dias`;
  }

  // Em dia até o prazo + 6 h (fila do GitHub atrasa); atenção até 2 × o prazo (no mínimo + 24 h); depois, parado.
  // Robô diário: em dia até 30 h, atenção de 30 a 48 h, parado depois de 48 h.
  function classificarRobo(ultimoSucesso, prazoHoras, agora) {
    if (!ultimoSucesso || Number.isNaN(new Date(ultimoSucesso).getTime())) {
      return { nivel: 'sem_registro', texto: 'Ainda sem registro: aparece depois da primeira rodada com a versão nova' };
    }
    const horas = (agora - new Date(ultimoSucesso).getTime()) / 3600000;
    const quando = haQuanto(ultimoSucesso, agora);
    if (horas <= prazoHoras + 6) return { nivel: 'ok', texto: `Em dia: último sucesso ${quando}` };
    if (horas <= Math.max(prazoHoras * 2, prazoHoras + 24)) return { nivel: 'atencao', texto: `Atenção: último sucesso ${quando}` };
    return { nivel: 'parado', texto: `Parado: último sucesso ${quando}. Veja o robô no GitHub (aba Actions)` };
  }

  // null = o robô dos editais ainda não deixou registro: não dá para dizer que está tudo em dia.
  function coberturaEstados(ufsComFalha) {
    if (ufsComFalha === null) return { emDia: null, total: TOTAL_UFS, pendentes: [], texto: 'Estados com editais em dia: ainda sem registro da busca de editais.' };
    const pendentes = Array.isArray(ufsComFalha) ? ufsComFalha.filter((u) => /^[A-Z]{2}$/.test(u)) : [];
    const emDia = Math.max(TOTAL_UFS - pendentes.length, 0);
    const texto = pendentes.length
      ? `Editais em dia de ${emDia} dos ${TOTAL_UFS} estados. Faltam: ${pendentes.join(', ')} (o robô "Editais por estado" tenta de novo sozinho).`
      : `Editais em dia dos ${TOTAL_UFS} estados.`;
    return { emDia, total: TOTAL_UFS, pendentes, texto };
  }

  // A mensagem crua vem do servidor de e-mail (inglês, código SMTP). A ordem importa: o mais específico primeiro.
  const MOTIVOS = [
    [/remetente recusado|SM_11[13]/i, 'O endereço que envia o e-mail não está confirmado no ZeptoMail. Confirme o remetente lá.'],
    [/\b535\b|authenticat|username and password|application-specific password/i, 'A senha do e-mail que envia foi recusada. Confira a senha de app do Gmail.'],
    [/\b55[03]\b|5\.1\.1|user unknown|does not exist|mailbox (unavailable|not found)|no such user|invalid (recipient|address)/i, 'O e-mail do cliente não existe ou recusou a mensagem. Confira o e-mail no cadastro dele.'],
    [/quota|rate limit|daily (user )?sending limit|too many|\b421\b|\b452\b/i, 'O limite diário de envios foi atingido. O que faltou sai na próxima rodada.'],
    [/timed? ?out|timeout/i, 'O servidor de e-mail demorou demais para responder. O robô tenta de novo na próxima rodada.'],
    [/getaddrinfo|connection|network|ECONN|refused|reset by peer|name or service/i, 'Falhou a conexão com o servidor de e-mail. O robô tenta de novo na próxima rodada.'],
  ];
  function motivoFalhaBoletim(mensagem) {
    const t = String(mensagem || '').trim();
    if (!t) return 'Erro sem detalhe.';
    for (const [padrao, texto] of MOTIVOS) if (padrao.test(t)) return texto;
    return `Erro no envio: ${t.slice(0, 160)}`;
  }

  // Alarmes do incidente 23/11 (processo do cliente horas em "Na fila…"): pedido de processo sem dossiê há mais
  // de 1 h e coleta do PNCP com cobertura atrasada (que antes derrubava o robô e travava a fila sem ninguém ver).
  // dados = retorno de admin_saude_robos (dossies_interesse_atrasados, coleta_alarme); campos ausentes = banco antigo.
  const FASES_COLETA = { oportunidades: 'Busca de editais', contratos: 'Contratos assinados' };
  function alarmesSaude(dados, agora) {
    const alarmes = [];
    const fila = dados && dados.dossies_interesse_atrasados;
    const n = Number(fila && fila.esperando) || 0;
    if (n > 0) {
      alarmes.push(`${n === 1 ? '1 processo de cliente espera' : `${n} processos de clientes esperam`} a leitura do edital há mais de 1 hora` +
        `${fila.mais_antigo ? ` (o mais antigo chegou ${haQuanto(fila.mais_antigo, agora)})` : ''}. Veja o robô "Gerar dossiês" no GitHub (aba Actions).`);
    }
    const coleta = dados && dados.coleta_alarme;
    for (const [fase, nome] of Object.entries(FASES_COLETA)) {
      const lista = coleta && Array.isArray(coleta[fase]) ? coleta[fase] : [];
      for (const item of lista) if (typeof item === 'string' && item) alarmes.push(`${nome} atrasada: ${item}. O robô continua rodando e tenta recuperar sozinho.`);
    }
    return alarmes;
  }

  // Resumo da última pré-consulta (dados_robo.pre_consulta_status, gravado por scripts/pre_consultar_precos.js) em português.
  // Parar por 429 é a fonte pedindo calma, não falha: o que ficou de fora volta primeiro na noite seguinte.
  function resumoPreConsulta(s, agora) {
    if (!s || !s.em) return 'Pesquisa de Preços pronta: ainda sem registro da versão nova do robô.';
    const n = (v) => Number(v) || 0;
    const cobertura = n(s.consultas) ? Math.round((n(s.completos) / n(s.consultas)) * 100) : 0;
    const parou = s.parouCedo === '429' ? ' Parou antes do fim porque o Compras.gov pediu calma (respostas 429).' : s.parouCedo === 'tempo' ? ' Parou antes do fim por tempo.' : '';
    const proxima = s.proxima ? ` Próxima rodada a partir de ${new Date(s.proxima).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}.` : '';
    return `Pesquisa de Preços pronta: última rodada ${haQuanto(s.em, agora)}, ${n(s.completos)} de ${n(s.consultas)} buscas prontas (${cobertura}%)`
      + `${Array.isArray(s.ufs) && s.ufs.length ? `, incluindo as de ${s.ufs.join(', ')}` : ''}; ${n(s.bloqueios429)} pedido(s) de calma (429), ${n(s.falhas)} falha(s), `
      + `${n(s.paraProxima)} para a próxima rodada.${parou}${proxima}`;
  }

  // Portais fora do PNCP (dados_robo.fontes_extras_status): quais responderam na última rodada e quantos editais abertos.
  function resumoFontesExtras(s, agora) {
    const fontes = s && s.fontes && typeof s.fontes === 'object' ? Object.entries(s.fontes) : [];
    if (!s || !s.em || !fontes.length) return 'Editais fora do PNCP: ainda sem registro do robô.';
    // Pulada por falta de tempo não foi chamada nesta rodada: nem "respondeu" nem "sem resposta".
    const puladas = fontes.filter(([, f]) => f && f.pulada).map(([id]) => id);
    const chamadas = fontes.filter(([, f]) => !(f && f.pulada));
    const falhas = chamadas.filter(([, f]) => !f || !f.ok).map(([id]) => id);
    const abertas = fontes.reduce((t, [, f]) => t + (Number(f && f.abertas) || 0), 0);
    return `Editais fora do PNCP: última rodada ${haQuanto(s.em, agora)}, ${chamadas.length - falhas.length} de ${chamadas.length} portais responderam, ${abertas} edital(is) aberto(s).`
      + (falhas.length ? ` Sem resposta: ${falhas.join(', ')}.` : '')
      + (puladas.length ? ` Puladas por tempo (vão primeiro na próxima): ${puladas.join(', ')}.` : '');
  }

  // Auditoria automática (dados_robo.auditoria_robos, gravado por scripts/auditar_robos.js a cada 30 min): todos os
  // workflows com farol, vermelhos e laranjas primeiro. A auditoria roda a cada 30 min: mais de 1 h sem rodar é laranja,
  // mais de 3 h é vermelho (aí os faróis abaixo podem estar velhos).
  const FAROL = { ok: 'verde', atrasado: 'laranja' }; // falhando, desativado, erro e o que vier = vermelho
  const SITUACAO = { verde: 'Em dia', laranja: 'Atrasado', vermelho: 'Com falha' };
  const MOTIVO_ESTADO = { falhando: 'A última rodada falhou', desativado: 'Desligado no GitHub', erro: 'O auditor não conseguiu consultar o GitHub' };
  const RESULTADO = { success: 'Deu certo', failure: 'Falhou', timed_out: 'Passou do tempo', startup_failure: 'Não conseguiu começar' };
  const ORDEM_FAROL = { vermelho: 0, laranja: 1, verde: 2 };
  function quadroAuditoria(s, agora) {
    const ws = s && Array.isArray(s.workflows) ? s.workflows.filter((w) => w && w.arquivo) : [];
    if (!s || !s.em || !ws.length) {
      return { auditoria: { nivel: 'sem_registro', texto: 'Auditoria automática: ainda sem registro.' }, contagem: { total: 0, verde: 0, laranja: 0, vermelho: 0 }, resumo: '', itens: [], reiniciados: [] };
    }
    const horas = (agora - new Date(s.em).getTime()) / 3600000;
    const nivel = !(horas <= 3) ? 'parado' : horas > 1 ? 'atencao' : 'ok';
    const auditoria = { nivel, texto: `Auditoria automática ${haQuanto(s.em, agora)}`
      + (nivel === 'ok' ? '.' : nivel === 'atencao' ? '. Atrasou: ela roda a cada 30 minutos.' : '. Parada: os faróis abaixo podem estar velhos. Veja "Auditoria dos robôs" no GitHub (aba Actions).') };
    const itens = ws.map((w) => {
      const farol = FAROL[w.estado] || 'vermelho';
      const motivo = MOTIVO_ESTADO[w.estado] ? `${MOTIVO_ESTADO[w.estado]}${w.estado === 'erro' && w.motivo ? ` (${w.motivo})` : ''}`
        : w.estado === 'atrasado' ? (w.motivo === 'nunca rodou' ? 'Nunca rodou' : 'Perdeu os 2 últimos horários') : farol === 'vermelho' ? `Situação desconhecida: ${w.estado || 'sem dado'}` : '';
      const resultado = (w.conclusao ? RESULTADO[w.conclusao] || w.conclusao : 'Sem rodada concluída') + (w.emAndamento ? ' · rodando agora' : '');
      return {
        arquivo: w.arquivo, nome: w.nome || w.arquivo, farol, situacao: SITUACAO[farol], motivo, resultado,
        quando: w.ultima ? `rodou ${haQuanto(w.ultima, agora)}` : 'sem rodada concluída',
        link: typeof w.link === 'string' && /^https:\/\/github\.com\//.test(w.link) ? w.link : '',
        reiniciado: w.redisparado_em ? `reiniciado sozinho ${haQuanto(w.redisparado_em, agora)}` : '',
      };
    }).sort((a, b) => ORDEM_FAROL[a.farol] - ORDEM_FAROL[b.farol] || a.nome.localeCompare(b.nome, 'pt-BR'));
    const contagem = { total: itens.length, verde: 0, laranja: 0, vermelho: 0 };
    for (const it of itens) contagem[it.farol] += 1;
    const resumo = `${contagem.total} robôs · ${contagem.verde} em dia · ${contagem.laranja} atrasado${contagem.laranja === 1 ? '' : 's'} · ${contagem.vermelho} com falha`;
    return { auditoria, contagem, resumo, itens, reiniciados: itens.filter((it) => it.reiniciado) };
  }

  // Vigia de cobertura (dados_robo.cobertura_fontes, gravado 1 vez por mês por scripts/vigiar_cobertura_fontes.js):
  // fontes que ainda não coletamos, por prioridade. Mais de 40 dias sem rodar = parado (perdeu o mês).
  const FAROL_PRIORIDADE = { alta: 'vermelho', media: 'laranja', baixa: 'verde' };
  const NOME_PRIORIDADE = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };
  function quadroCobertura(s, agora, maximo = 25) {
    const afazer = s && Array.isArray(s.afazer) ? s.afazer.filter((i) => i && i.nome) : [];
    if (!s || !s.em) return { texto: 'Vigia de cobertura: ainda sem registro. Roda no dia 2 de cada mês (ou pelo botão no GitHub).', itens: [], bloqueadas: [], resto: 0 };
    const parado = !((agora - new Date(s.em).getTime()) / 86400000 <= 40);
    const avisos = [s.effecti && s.effecti.ok === false ? `lista da Effecti não lida (${s.effecti.erro || 'erro'})` : '',
      s.pncp && s.pncp.ok === false ? `links do PNCP não lidos (${s.pncp.erro || 'erro'})` : '',
      s.pncp && s.pncp.reaproveitadoDe ? `links do PNCP falharam nesta rodada; volume mantido da rodada de ${String(s.pncp.reaproveitadoDe).slice(0, 10)}` : '',
      s.pncp && s.pncp.completo === false ? 'links do PNCP lidos só em parte' : ''].filter(Boolean);
    const avaliar = Array.isArray(s.avaliar) ? s.avaliar.length : 0;
    const municipais = Object.values(s.municipaisPorUf || {}).reduce((t, n) => t + (Number(n) || 0), 0);
    const texto = `Vigia de cobertura ${haQuanto(s.em, agora)}${parado ? ' (parado: devia rodar todo mês, veja "Vigia de cobertura de fontes" no GitHub)' : ''}: `
      + `${afazer.length} fonte(s) a fazer, ${(s.bloqueadas || []).length} bloqueada(s), ${(s.coletando || []).length} já coletando.`
      + (avaliar || municipais ? ` Na lista da Effecti ainda há ${avaliar} portal(is) federal/estadual e ${municipais} site(s) municipal(is) sem par aqui, para avaliar.` : '')
      + (avisos.length ? ` Atenção: ${avisos.join('; ')}.` : '');
    const itens = afazer.slice(0, maximo).map((i) => ({
      nome: i.nome, farol: FAROL_PRIORIDADE[i.prioridade] || 'verde', prioridade: NOME_PRIORIDADE[i.prioridade] || 'Baixa',
      volume: Number(i.volume) || 0, acao: i.acao || '', origem: Array.isArray(i.origem) ? i.origem.join(', ') : '',
    }));
    const bloqueadas = (Array.isArray(s.bloqueadas) ? s.bloqueadas : []).filter((b) => b && b.nome).map((b) => ({ nome: b.nome, motivo: b.motivo || '' }));
    return { texto, itens, bloqueadas, resto: Math.max(afazer.length - maximo, 0) };
  }

  // Contato com o cliente (vender e acompanhar o teste): o dono abre o WhatsApp com a mensagem pronta, nada sai sozinho.
  // Telefone do cadastro vem formatado "(92) 98193-7781"; sem DDD válido = sem botão.
  function numeroWhatsApp(telefone) {
    let n = String(telefone || '').replace(/\D/g, '');
    if (n.length === 10 || n.length === 11) n = '55' + n;
    return /^55\d{10,11}$/.test(n) ? n : null;
  }
  const diaMes = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
  // c: { nome, categoria (pendente|teste|ativo|gratis|suspenso), teste_ate, email_confirmado (true|false|null = sem dado) }.
  function mensagemContato(c, base) {
    const nome = String((c && c.nome) || '').trim().split(/\s+/)[0] || 'tudo bem';
    const site = (p) => new URL(p, base).href;
    if (c.email_confirmado === false) {
      return `Olá, ${nome}! Aqui é do LicitaPlena. Vi que você criou a sua conta, mas o e-mail ainda não foi confirmado. `
        + 'Procure a mensagem "Confirme seu e-mail" (olhe também o spam), clique no botão e entre com o seu e-mail e senha. Se precisar, eu te ajudo por aqui.';
    }
    if (c.categoria === 'teste') {
      return `Olá, ${nome}! Aqui é do LicitaPlena. Seu teste com tudo liberado vai${c.teste_ate ? ` até ${diaMes(c.teste_ate)}` : ' por 14 dias'}. `
        + 'Quer ajuda para deixar o boletim com as palavras certas do seu ramo? Posso te mostrar em 10 minutos.';
    }
    if (c.categoria === 'gratis') {
      return `Olá, ${nome}! Aqui é do LicitaPlena. Seu teste terminou e o boletim por e-mail continua chegando. `
        + `Para voltar a ter tudo (resumo de edital com IA, Encontrar licitações, chat do pregoeiro), os planos estão aqui: ${site('assinar.html')}. O pagamento é por Pix.`;
    }
    return `Olá, ${nome}! Aqui é do LicitaPlena. Passando para saber se está tudo certo com o sistema e se posso ajudar em algo.`;
  }
  function linkWhatsApp(telefone, texto) {
    const n = numeroWhatsApp(telefone);
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(texto)}` : null;
  }
  // Cadastros dos últimos N dias (o mais novo primeiro), só titulares: colaborador convidado não é venda nova.
  function cadastrosRecentes(contas, agora, dias = 7) {
    const limite = agora - dias * 86400000;
    return (Array.isArray(contas) ? contas : [])
      .filter((c) => c && c.criado_em && new Date(c.criado_em).getTime() >= limite && !(c.titular_id && c.titular_id !== c.id))
      .sort((a, b) => new Date(b.criado_em) - new Date(a.criado_em));
  }

  const api = { ROBOS, TOTAL_UFS, haQuanto, classificarRobo, coberturaEstados, motivoFalhaBoletim, alarmesSaude, resumoPreConsulta, resumoFontesExtras, quadroAuditoria, quadroCobertura,
    numeroWhatsApp, mensagemContato, linkWhatsApp, cadastrosRecentes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AdminPainel = api;
})();
