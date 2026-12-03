// "Acompanhar chat" nas OUTRAS plataformas (BLL, BNC, Licitações-e, Licitanet, Licitar Digital, BBMNET, Compras RJ/MG,
// BEC SP, e-Compras AM, Petronect). Mesmo contrato do vigiarChat do Compras.gov (acompanhar-chat.mjs): injetado por
// clique do usuário na aba que ELE já abriu (logado ou na página pública), só observa o DOM que a própria página
// atualiza, não faz requisição, não navega, não clica, não lê nem reaproveita token de captcha. Avisa o service worker
// (acompanhar-worker.mjs) com as mesmas mensagens ('iniciou', 'mensagens', 'parou').
// Leitura por TEXTO (document.body.innerText), não por seletor: não temos sessão real dessas plataformas, então o
// leitor procura o padrão que todas mostram ("dd/mm/aaaa hh:mm[:ss]" + papel do órgão + texto). Papel de licitante
// nunca casa, logo mensagem de licitante nunca alerta. Status de cada plataforma: STATUS abaixo e
// _historico/chat-outras-plataformas-20261203.md. As funções exportadas que vão para a aba são autocontidas.

// Plataforma -> hosts oficiais (exatos, sem curinga). Fonte única: popup, worker, manifest (teste) e servidor conferem.
export const PLATAFORMAS = {
  bll: { nome: 'BLL Compras', hosts: ['bllcompras.com', 'www.bllcompras.com'] },
  bnc: { nome: 'BNC', hosts: ['bnccompras.com', 'www.bnccompras.com'] },
  'licitacoes-e': { nome: 'Licitações-e (BB)', hosts: ['licitacoes-e2.bb.com.br', 'www.licitacoes-e.com.br'] },
  licitanet: { nome: 'Licitanet', hosts: ['licitanet.com.br', 'www.licitanet.com.br'] },
  'licitar-digital': { nome: 'Licitar Digital / AMM Licita', hosts: ['app2.licitardigital.com.br', 'app2.ammlicita.org.br'] },
  bbmnet: { nome: 'BBMNET', hosts: ['bbmnet.com.br', 'www.bbmnet.com.br'] },
  'compras-rj': { nome: 'Compras RJ (SIGA)', hosts: ['www.compras.rj.gov.br'] },
  'compras-mg': { nome: 'Compras MG', hosts: ['compras.mg.gov.br', 'www.compras.mg.gov.br'] },
  'bec-sp': { nome: 'BEC SP', hosts: ['www.bec.sp.gov.br'] },
  'e-compras-am': { nome: 'e-Compras AM', hosts: ['e-compras.am.gov.br', 'www.e-compras.am.gov.br'] },
  petronect: { nome: 'Petronect', hosts: ['www.petronect.com.br'] },
};
// "testado em sessão real" só depois que o dono (ou cliente) confirmar numa sessão de verdade. Compras RJ: o formato
// de texto foi conferido na página pública real (fixture); a sala logada não.
export const STATUS = Object.fromEntries(Object.keys(PLATAFORMAS).map(p => [p, 'a homologar']));

export const plataformaDe = href => {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  return Object.keys(PLATAFORMAS).find(p => PLATAFORMAS[p].hosts.includes(u.hostname)) || null;
};
export const origensPlataforma = p => (PLATAFORMAS[p]?.hosts || []).map(h => `https://${h}/*`);

export function vigiarChatPlataforma(entrada) {
  const g = globalThis;
  // Cópia da tabela de hosts: executeScript serializa só o corpo da função (teste garante que é igual a PLATAFORMAS).
  const HOSTS = { bll: ['bllcompras.com', 'www.bllcompras.com'], bnc: ['bnccompras.com', 'www.bnccompras.com'],
    'licitacoes-e': ['licitacoes-e2.bb.com.br', 'www.licitacoes-e.com.br'], licitanet: ['licitanet.com.br', 'www.licitanet.com.br'],
    'licitar-digital': ['app2.licitardigital.com.br', 'app2.ammlicita.org.br'], bbmnet: ['bbmnet.com.br', 'www.bbmnet.com.br'],
    'compras-rj': ['www.compras.rj.gov.br'], 'compras-mg': ['compras.mg.gov.br', 'www.compras.mg.gov.br'], 'bec-sp': ['www.bec.sp.gov.br'],
    'e-compras-am': ['e-compras.am.gov.br', 'www.e-compras.am.gov.br'], petronect: ['www.petronect.com.br'] };
  const JANELA_MS = 30 * 60e3;
  const MAX_TEXTO = 600000;
  const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const semCpf = s => s.replace(/\b\d{3}[.\s]?\d{3}[.\s]?\d{3}[-\s/]?\d{2}\b/g, '***.***.***-**');
  const TERMOS = [['convocação', /convoca/], ['anexo', /anex/], ['prazo', /prazo/], ['recusa', /recus/], ['desclassificação', /desclassific/],
    ['inabilitação', /inabilit/], ['diligência', /diligenc/], ['habilitação', /(?<!in)habilita/], ['suspensão', /suspen[sd]/], ['aceite', /aceit/],
    ['negociação', /negocia/], ['recurso', /recurso/]];
  // Papéis do órgão (o que vem depois disso é a mensagem). Licitante não tem papel fixo: nunca casa.
  const PAPEL = /^(pregoeir[oa]|agente de contrata[cç][aã]o|presidente da comiss[aã]o|comiss[aã]o( de contrata[cç][aã]o| de licita[cç][aã]o)?|equipe de apoio|leiloeir[oa]|autoridade competente|comprador|sistema)\b/i;
  const DATA = /(\d{2})\/(\d{2})\/(\d{4})(?:\s*(?:às|as|-)?\s*)(\d{2}):(\d{2})(?::(\d{2}))?/g;

  // Texto da página -> mensagens do órgão. Formatos aceitos (com ":", "-", "–" ou tabulação entre as partes):
  //   "16/10/2026 10:01:46 - Pregoeiro : texto"  |  "16/10/2026 10:01 Pregoeiro texto"  |  "Pregoeiro - 16/10/2026 10:01 - texto"
  const lerTexto = texto => {
    const t = String(texto || '').slice(0, MAX_TEXTO);
    const datas = [...t.matchAll(DATA)];
    const lidas = [];
    datas.forEach((d, i) => {
      const fim = i + 1 < datas.length ? datas[i + 1].index : t.length;
      const depois = t.slice(d.index + d[0].length, fim).replace(/^[\s:–—\-|]+/, '');
      const antes = t.slice(Math.max(i ? datas[i - 1].index + datas[i - 1][0].length : 0, d.index - 80), d.index);
      const linhaAntes = antes.split(/\n/).at(-1).replace(/[\s:–—\-|]+$/, '').trim();
      let autor = null, corpo = depois;
      const m = PAPEL.exec(depois);
      if (m) { autor = m[0]; corpo = depois.slice(m[0].length); }
      else {
        const a = /(?:^|\t|\s{2,})([^\t\n]{3,60})$/.exec(linhaAntes);
        const pa = a && PAPEL.exec(a[1].trim());
        if (pa && pa[0].length === a[1].trim().length) autor = pa[0];
      }
      if (!autor) return;
      // Corta o papel do licitante seguinte que vier colado antes da próxima data ("... texto\nEMPRESA X LTDA - ").
      // Compras RJ mostra entidade e tag como texto ("Est&#225;", "<span class=lance>"): limpa os dois.
      corpo = corpo.replace(/^[\s:–—\-|]+/, '').split(/\n\s*\n/)[0].replace(/&#(\d{2,5});/g, (_, n) => String.fromCharCode(Number(n)))
        .replace(/<[^>]{0,200}>/g, '').replace(/\s+/g, ' ').trim();
      if (!corpo) return;
      const iso = `${d[3]}-${d[2]}-${d[1]}T${d[4]}:${d[5]}:${d[6] || '00'}`;
      lidas.push({ autor: autor.replace(/\s+/g, ' '), data_hora: iso, hora: `${d[4]}:${d[5]}`, texto: semCpf(corpo.slice(0, 4000)) });
    });
    return lidas;
  };
  if (entrada?.somenteLer) return { status: 'lido', mensagens: lerTexto(entrada.texto) };

  let u;
  try { u = new URL(g.location.href); } catch { return { status: 'pagina_nao_suportada' }; }
  const plataforma = Object.keys(HOSTS).find(p => HOSTS[p].includes(u.hostname));
  if (u.protocol !== 'https:' || u.username || !plataforma) return { status: 'pagina_nao_suportada' };
  // Chave = plataforma + página (sem fragmento). Reconexão só na MESMA página.
  const link = `${u.origin}${u.pathname}${u.search}`.slice(0, 500);
  const chave = `${plataforma}:${link}`;
  if (entrada?.chave && entrada.chave !== chave) return { status: 'pagina_nao_suportada' };
  const anterior = g.__lpAcompanhar;
  const vistas = anterior?.chave === chave ? anterior.vistas : new Set();
  anterior?.parar('voce', false);

  const cnpj = String(entrada?.empresaCnpj || '').replace(/\D/g, '');
  const nome = semAcento(entrada?.empresaNome).replace(/[^\p{L}\p{N} ]/gu, '');
  const desde = Number.isFinite(entrada?.desde) ? entrada.desde - 60e3 : null;
  let parou = false, pronto = false, naoLidas = 0, timer = null, tick = null;
  const enviar = msg => {
    try { g.chrome.runtime.sendMessage({ ...msg, compra: chave, plataforma, link, som: !!entrada?.som, gravar: !!entrada?.gravar })?.catch?.(() => {}); return true; } catch { return false; }
  };
  const classificar = (autor, texto) => {
    const s = semAcento(texto);
    const motivos = TERMOS.filter(([, re]) => re.test(s)).map(([n]) => n);
    const cita = (cnpj.length === 14 && new RegExp(`(?<!\\d)${cnpj}(?!\\d)`).test(texto.replace(/[.\-/]/g, '')))
      || (nome.length >= 5 && s.replace(/[^\p{L}\p{N} ]/gu, '').includes(nome));
    // Mensagem do "Sistema" só importa quando muda o rumo (mesma regra do robô da nuvem); a do pregoeiro sempre avisa.
    const sistema = /^sistema$/i.test(autor);
    return { motivos, cita, avisa: !sistema || cita || motivos.length > 0 };
  };

  const varrer = () => {
    if (parou) return;
    const novas = [];
    for (const m of lerTexto(g.document.body?.innerText)) {
      const k = `${m.data_hora}|${semAcento(m.autor)}|${semAcento(m.texto)}`;
      if (vistas.has(k)) continue;
      vistas.add(k);
      const horario = g.Date.parse(`${m.data_hora}-03:00`);
      if (!pronto && !(desde !== null && horario >= desde)) continue; // leitura inicial: o que já estava na tela não alerta
      if (g.Date.now() - horario > JANELA_MS) continue;
      const c = classificar(m.autor, m.texto);
      if (!c.avisa) continue;
      novas.push({ trecho: `${m.autor}: ${m.texto}`.slice(0, 200), hora: m.hora, motivos: c.motivos, citaEmpresa: c.cita,
        importante: c.cita || c.motivos.length > 0, mensagem: { autor: m.autor.slice(0, 40), data_hora: m.data_hora, texto: m.texto } });
    }
    if (!novas.length) return;
    if (g.document.hidden) naoLidas += novas.length;
    if (!enviar({ tipo: 'mensagens', itens: novas, naoLidas })) parar('extensao', false);
  };
  const agendar = () => { if (!timer) timer = g.setTimeout(() => { timer = null; varrer(); }, 500); };
  const observer = new g.MutationObserver(agendar);
  const aoVoltar = () => { if (!g.document.hidden && naoLidas) { naoLidas = 0; enviar({ tipo: 'visto' }); } };
  const aoSair = () => parar('recarregou');
  function parar(motivo, avisar = true) {
    if (parou) return;
    parou = true;
    observer.disconnect();
    g.clearInterval(tick);
    g.clearTimeout(timer);
    g.removeEventListener('pagehide', aoSair);
    g.document.removeEventListener('visibilitychange', aoVoltar);
    if (g.__lpAcompanhar?.parar === parar) delete g.__lpAcompanhar;
    if (avisar) enviar({ tipo: 'parou', motivo });
  }
  // Sala que troca de rota sem recarregar (SPA): se a página mudou, para; sessão encerrada também.
  const conferir = () => {
    if (`${g.location.href}`.split('#')[0] !== `${u.origin}${u.pathname}${u.search}`) return parar('saiu');
    if (/sess[aã]o\s+(expirou|expirada|encerrada)/i.test(String(g.document.body?.innerText || '').slice(0, 20000))) return parar('sessao');
  };

  g.__lpAcompanhar = { chave, vistas, parar };
  varrer();
  pronto = true;
  observer.observe(g.document.body, { childList: true, subtree: true, characterData: true });
  tick = g.setInterval(conferir, 3000);
  g.addEventListener('pagehide', aoSair);
  g.document.addEventListener('visibilitychange', aoVoltar);
  enviar({ tipo: 'iniciou', empresaCnpj: cnpj, empresaNome: String(entrada?.empresaNome || '').slice(0, 120), jaNaTela: vistas.size });
  return { status: 'iniciado', jaNaTela: vistas.size, plataforma };
}
