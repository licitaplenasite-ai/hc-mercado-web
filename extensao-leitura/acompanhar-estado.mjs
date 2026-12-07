// Estado do vigia do chat em palavras de leigo, para o popup. Puro: recebe o registro da aba que o service worker
// guarda em chrome.storage.session (acompanhar-worker.mjs) e a hora; não toca em nada do navegador.
export const PREFIXO_ABA = 'lp-acompanhar:';
// O vigia dá sinal de vida a cada 3 s; aba em segundo plano há mais de 5 min só consegue 1 por minuto (o Chrome
// atrasa os temporizadores). Mais que isto sem sinal = aba suspensa, descartada ou computador dormindo.
export const SEM_PULSO_MS = 90e3;

const ha = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };

export function estadoVigia(a, agora = Date.now()) {
  if (!a) return { tipo: 'parado', texto: 'Abra a sala do pregão para vigiar e clique em "Acompanhar este pregão".' };
  const nome = a.titulo || 'este pregão';
  if (a.esperando === 'sessao') return { tipo: 'sessao', texto: `Sessão do portal caiu, entre de novo. Quando a sala de ${nome} abrir nesta aba, volto a vigiar sozinho.` };
  if (a.esperando === 'sem_resposta') return { tipo: 'sem_resposta', texto: `A aba de ${nome} parou de responder. Clique nela para acordar; volto a vigiar sozinho.` };
  if (a.esperando) return { tipo: 'esperando', texto: `Parei de vigiar ${nome}: a aba saiu da sala. Abra a sala do pregão de novo nesta aba que eu volto sozinho.` };
  if (a.recarregando) return { tipo: 'voltando', texto: `A página de ${nome} está recarregando. Volto a vigiar assim que ela abrir.` };
  const fila = a.fila?.length ? `\n${a.fila.length} mensagem(ns) esperando envio: deixe o LicitaPlena aberto e logado em outra aba.` : '';
  const local = a.gravar ? '' : '\nAviso só neste computador (celular e e-mail desligados).';
  const idade = agora - (a.ultimaLeitura || 0);
  if (idade > SEM_PULSO_MS) return { tipo: 'sem_resposta', texto: `Sem leitura do chat de ${nome} há ${ha(idade)}. Deixe a aba do pregão aberta e à vista (não minimize a janela).${fila}` };
  return { tipo: 'vigiando', texto: `Vigiando o chat de ${nome} — última leitura há ${ha(idade)}.${fila}${local}` };
}
