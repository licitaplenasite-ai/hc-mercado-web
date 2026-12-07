// "Acompanhar chat" nas OUTRAS plataformas (BLL, BNC, Licitações-e, Licitanet, Licitar Digital, BBMNET, Compras RJ/MG,
// BEC SP, e-Compras AM, Petronect). Mesmo contrato do vigiarChat do Compras.gov (acompanhar-chat.mjs): injetado por
// clique do usuário na aba que ELE já abriu (logado ou na página pública), só observa o DOM que a própria página
// atualiza, não faz requisição, não navega, não clica, não lê nem reaproveita token de captcha. Avisa o service worker
// (acompanhar-worker.mjs) com as mesmas mensagens ('iniciou', 'mensagens', 'parou').
// Leitura pela ESTRUTURA da página primeiro: cada linha (tr/li/role=row) tem o cabeçalho (data + autor) separado do
// texto, e o autor sai do cabeçalho ou da célula, nunca do que o licitante digitou. Sem linhas datadas, cai no TEXTO
// (document.body.innerText), aceitando "data + papel" só no início de um bloco e nunca dentro de mensagem de licitante
// (QA 03/12/2026: licitante digitava "dd/mm/aaaa hh:mm Pregoeiro: ..." e gerava aviso falso). Papel de licitante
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

  const SEP = /^[\s:–—\-|]+|[\s:–—\-|]+$/g;
  const limpar = s => String(s || '').replace(/\s+/g, ' ').trim();
  const isoDe = d => `${d[3]}-${d[2]}-${d[1]}T${d[4]}:${d[5]}:${d[6] || '00'}`;
  // Compras RJ mostra entidade e tag como texto ("Est&#225;", "<span class=lance>"): limpa os dois.
  const limparCorpo = c => c.replace(/&#(\d{2,5});/g, (_, n) => String.fromCharCode(Number(n))).replace(/<[^>]{0,200}>/g, '').replace(/\s+/g, ' ').trim();
  const mensagem = (autor, d, corpo) => {
    const c = limparCorpo(corpo);
    return c ? { autor: autor.replace(/\s+/g, ' '), data_hora: isoDe(d), hora: `${d[4]}:${d[5]}`, texto: semCpf(c.slice(0, 4000)) } : null;
  };

  // Estrutura: cabeçalho "data - Autor :" (ou "Autor - data") com uma data só e autor curto. null = não é cabeçalho.
  const cabecalho = h => {
    const datas = [...h.matchAll(DATA)];
    if (datas.length !== 1) return null;
    const [d] = datas;
    const antes = h.slice(0, d.index).replace(SEP, '');
    const depois = h.slice(d.index + d[0].length).replace(SEP, '');
    const autor = antes && depois ? null : antes || depois;
    return autor && autor.length <= 60 ? { d, autor } : null;
  };
  // Linhas da página -> mensagens do órgão, ou null se não há linha datada (aí vale o texto). Tabela de 3+ células:
  // célula só com a data, a seguinte é o autor, o resto é o texto. 1-2 células (ou li): o cabeçalho é a 1ª célula ou o
  // 1º elemento da linha (ex.: <strong> do Compras RJ); o que o licitante digita é texto, não vira elemento.
  // shortcut: página com outra tabela datada (sem chat) faz o chat em texto solto ser ignorado; ajustar ao homologar.
  const lerDom = raiz => {
    const lidas = [];
    let datadas = 0;
    for (const linha of raiz.querySelectorAll('tr, li, [role="row"]')) {
      if (linha.querySelector('tr, li, [role="row"]')) continue; // só a linha mais interna
      const cels = [...linha.children].filter(c => /^(TD|TH)$/.test(c.tagName) || /cell/.test(c.getAttribute?.('role') || ''));
      let cab = null, corpo = '';
      if (cels.length >= 3) {
        const textos = cels.map(c => limpar(c.innerText));
        const iData = textos.findIndex(t => { const ds = [...t.matchAll(DATA)]; return ds.length === 1 && ds[0][0] === t; });
        if (iData < 0) continue;
        const resto = textos.filter((_, i) => i !== iData);
        cab = { d: [...textos[iData].matchAll(DATA)][0], autor: resto[0] };
        corpo = resto.slice(1).join(' ');
      } else {
        const caixa = cels.length === 2 ? null : cels[0] || linha;
        const h = limpar(caixa ? caixa.firstElementChild?.innerText : cels[0].innerText);
        const todo = caixa ? limpar(caixa.innerText) : `${h} ${limpar(cels[1].innerText)}`;
        if (!h || !todo.startsWith(h)) continue;
        cab = cabecalho(h);
        corpo = todo.slice(h.length);
      }
      if (!cab?.autor) continue;
      datadas++;
      const papel = PAPEL.exec(cab.autor);
      const m = papel && mensagem(papel[0], cab.d, corpo.replace(SEP, ''));
      if (m) lidas.push(m);
    }
    return datadas ? lidas : null;
  };

  // Texto da página -> mensagens do órgão. Formatos aceitos (com ":", "-", "–" ou tabulação entre as partes):
  //   "16/10/2026 10:01:46 - Pregoeiro : texto"  |  "16/10/2026 10:01 Pregoeiro texto"  |  "Pregoeiro - 16/10/2026 10:01 - texto"
  // Cabeçalho só no início da linha ("data ..." ou "Autor - data" ocupando o começo dela). Depois do cabeçalho de um
  // licitante, até a próxima linha em branco, só linha de tabela ("data<TAB>...") abre mensagem nova.
  // shortcut: formato sem tabulação nem linha em branco entre mensagens perde a do órgão logo após a de licitante;
  // a leitura pela estrutura (lerDom) cobre as páginas com linhas; ajustar quando homologar a plataforma.
  const lerTexto = texto => {
    const t = String(texto || '').slice(0, MAX_TEXTO);
    const aceitos = [];
    let licitanteAte = -1;
    for (const d of t.matchAll(DATA)) {
      const ini = t.lastIndexOf('\n', d.index - 1) + 1;
      const prefixo = t.slice(ini, d.index);
      let autor = null;
      if (/\S/.test(prefixo)) {
        const a = /^\s*([^\t\n]{3,60}?)[\s:–—\-|]+$/.exec(prefixo);
        if (!a || /\d{2}\/\d{2}\/\d{4}/.test(a[1])) continue; // data no meio da linha: é texto, não cabeçalho
        autor = a[1].trim();
      }
      const tabela = t[d.index + d[0].length] === '\t';
      if (ini < licitanteAte && !tabela) continue; // dentro da mensagem de um licitante
      const depois = t.slice(d.index + d[0].length).replace(/^[\s:–—\-|]+/, '');
      const papel = autor === null ? PAPEL.exec(depois) : PAPEL.exec(autor);
      const doOrgao = papel && (autor === null || papel[0].length === autor.length);
      if (!doOrgao) {
        const branco = /\n[^\S\n]*\n/g;
        branco.lastIndex = d.index;
        licitanteAte = branco.exec(t)?.index ?? t.length;
      }
      aceitos.push({ d, ini, autor: doOrgao ? papel[0] : null });
    }
    const lidas = [];
    aceitos.forEach(({ d, autor }, i) => {
      if (!autor) return;
      const fim = i + 1 < aceitos.length ? aceitos[i + 1].ini : t.length;
      let corpo = t.slice(d.index + d[0].length, fim).replace(/^[\s:–—\-|]+/, '');
      if (corpo.slice(0, autor.length).toLowerCase() === autor.toLowerCase()) corpo = corpo.slice(autor.length);
      const m = mensagem(autor, d, corpo.replace(/^[\s:–—\-|]+/, '').split(/\n\s*\n/)[0]);
      if (m) lidas.push(m);
    });
    return lidas;
  };
  const lerPagina = (raiz, texto) => (raiz?.querySelectorAll && lerDom(raiz)) || lerTexto(texto);
  if (entrada?.somenteLer) return { status: 'lido', mensagens: lerPagina(entrada.raiz, entrada.texto) };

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
    ultimaVarredura = g.Date.now();
    const novas = [];
    for (const m of lerPagina(g.document, g.document.body?.innerText)) {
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
  // Aba em segundo plano: o Chrome atrasa o setTimeout (1 s; 1 min depois de 5 min oculta), mas não o MutationObserver.
  // Então, oculta, lê na hora (no máximo 1 leitura por segundo); à vista, junta as mudanças por 500 ms.
  let ultimaVarredura = 0;
  const agendar = () => {
    if (g.document.hidden && g.Date.now() - ultimaVarredura >= 1000) return varrer();
    if (!timer) timer = g.setTimeout(() => { timer = null; varrer(); }, 500);
  };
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
    // "sessão encerrada" sozinho não vale: o pregoeiro escreve isso no chat e o vigia pararia no meio do pregão.
    if (/sess[aã]o\s+(expirou|expirada|inv[aá]lida)|sua\s+sess[aã]o\s+(foi\s+)?(encerrada|finalizada)|fa[cç]a\s+(o\s+)?login\s+novamente/i.test(String(g.document.body?.innerText || '').slice(0, 20000))) return parar('sessao');
  };

  g.__lpAcompanhar = { chave, vistas, parar };
  varrer();
  pronto = true;
  observer.observe(g.document.body, { childList: true, subtree: true, characterData: true });
  // A cada 3 s: confere a rota/sessão, relê o chat (rede de segurança se o observer perder uma mudança) e dá sinal de
  // vida ao worker, que mostra "última leitura há N s" no popup e reenvia o que ficou sem gravar.
  tick = g.setInterval(() => {
    conferir();
    if (parou) return;
    varrer();
    if (!enviar({ tipo: 'pulso' })) parar('extensao', false);
  }, 3000);
  g.addEventListener('pagehide', aoSair);
  g.document.addEventListener('visibilitychange', aoVoltar);
  enviar({ tipo: 'iniciou', empresaCnpj: cnpj, empresaNome: String(entrada?.empresaNome || '').slice(0, 120), jaNaTela: vistas.size,
    titulo: String(g.document.title || '').replace(/\s+/g, ' ').trim().slice(0, 60) || plataforma });
  return { status: 'iniciado', jaNaTela: vistas.size, plataforma };
}
