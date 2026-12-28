// Robô "chat do pregoeiro na nuvem" do Compras RJ (SIGA). Mesmo padrão e mesma gravação do chat_portais.js (PCP):
// lê a página PÚBLICA do processo, sem login, e grava cada mensagem nova do órgão em operacao_monitor_mudancas
// (tipo "chat", fonte "portal"); dali o aviso já existente leva ao celular (avisos_celular.js) e ao e-mail
// (lembretes_licitacoes.py). Estudo: _historico/chat-outras-plataformas-20261203.md.
//
// Por que pode: a página detalhar.action?idLic=N traz o "Histórico de Mensagens" inteiro no próprio HTML (modal
// #modalHistorico), sem captcha na página (o reCAPTCHA dela só protege o download do edital, que NÃO é usado) e o
// site não tem robots.txt (404, conferido em 03/12/2026; o robô confere de novo a cada execução).
// Arquivo separado do chat_portais.js de propósito (outro agente está refatorando aquele); reaproveita dele a regra
// de alerta (mudancasDoPortal), o leitor com pausa (criarLeitor), o robots (podeLerPeloRobots) e o vigia.
//
// Processo entra no robô quando tem o link público do Compras RJ em url_origem (colado no CRM ou vindo do PNCP, cujo
// linkSistemaOrigem já é esse link).
// Uso: node scripts/chat_portais_rj.js                 uma rodada (precisa de SUPABASE_SERVICE_ROLE_KEY)
//      node scripts/chat_portais_rj.js --vigia [min]   a cada 3 min até acabar o tempo (padrão 350), com avisos
//      node scripts/chat_portais_rj.js --parei "<motivo>"  só o aviso "parei" a quem acompanha pregão RJ e à equipe
//      node scripts/chat_portais_rj.js <link>          só lê e imprime (não grava nada)
// Pré-requisito no banco: supabase/chat_portais_esboco.sql (fonte "portal").
const { mudancasDoPortal, podeLerPeloRobots, criarLeitor, vigiar, avisarQueParou, executarAvisos } = require("./chat_portais");
// CPF nunca entra no banco (LGPD): mesma regra das funções (razão social de MEI e texto do chat podem trazer CPF).
const { semCpf } = require("../netlify/functions/_cpf");

const RJ = "https://www.compras.rj.gov.br";
const STATUS_FORA = "perdido,arquivado,contratado";
const DEPOIS_MS = 15 * 24 * 3600000; // mesma janela do chat_portais.js
const MAX_PROCESSOS = 60; // shortcut: lê todos os processos RJ ativos a cada rodada; com volume, filtrar pela janela da sessão como o PCP.

// Link -> forma única do link do processo (só idLic), ou null se não é a página pública do Compras RJ.
function linkRj(link) {
  let u;
  try { u = new URL(String(link || "").trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !/^(www\.)?compras\.rj\.gov\.br$/i.test(u.hostname)) return null;
  const id = u.searchParams.get("idLic");
  if (!/^\/EditaisLicitacoes\/detalhar\.action$/i.test(u.pathname) || !/^\d{1,9}$/.test(id || "")) return null;
  return `${RJ}/EditaisLicitacoes/detalhar.action?idLic=${id}`;
}

const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", ccedil: "ç", Ccedil: "Ç", atilde: "ã", Atilde: "Ã", otilde: "õ", Otilde: "Õ",
  aacute: "á", Aacute: "Á", eacute: "é", Eacute: "É", iacute: "í", Iacute: "Í", oacute: "ó", Oacute: "Ó", uacute: "ú", Uacute: "Ú",
  agrave: "à", Agrave: "À", acirc: "â", Acirc: "Â", ecirc: "ê", Ecirc: "Ê", ocirc: "ô", Ocirc: "Ô", ordm: "º", ordf: "ª" };
const decodificar = (t) => t.replace(/&(#\d{2,5}|[a-zA-Z]{2,8});/g, (m, n) => (n[0] === "#" ? String.fromCharCode(Number(n.slice(1))) : ENTIDADES[n] ?? m));
// O SIGA codifica duas vezes ("Est&amp;#225;") e põe tag como texto ("&lt;span class=lance&gt;"): decodifica 2x e tira tags.
const texto = (html) => decodificar(decodificar(String(html).replace(/<[^>]+>/g, " "))).replace(/<[^>]{0,200}>/g, " ").replace(/\s+/g, " ").trim();

// Página -> mensagens do histórico (da mais velha para a mais nova), ou null se o modal sumiu (estrutura mudou).
// "Equipe de Apoio" é da comissão do órgão: vira "Comissão (Equipe de Apoio)" para a regra de órgão do chat_portais.
// "Lance registrado" do Sistema é lance, não mensagem: fica de fora (seriam centenas de linhas por sessão).
function lerChatRj(html) {
  const s = String(html || "");
  const i = s.indexOf('id="modalHistorico"');
  if (i < 0) return null;
  const fim = s.indexOf("</table>", i);
  const bloco = s.slice(i, fim < 0 ? undefined : fim);
  const mensagens = [];
  for (const [, celula] of bloco.matchAll(/<td>([\s\S]*?)<\/td>/g)) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2}) - (.+?) :\s*([\s\S]*)$/.exec(texto(celula));
    if (!m || !m[8]) continue;
    const autor = /^equipe de apoio$/i.test(m[7]) ? "Comissão (Equipe de Apoio)" : semCpf(m[7]).slice(0, 40);
    if (/^sistema$/i.test(autor) && /^lance registrado/i.test(m[8])) continue;
    mensagens.push({ autor, data_hora: `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}`, texto: semCpf(m[8]).slice(0, 4000) });
  }
  return { mensagens };
}

async function conferirRobots(ler) {
  const t = await ler(`${RJ}/robots.txt`).catch((erro) => {
    if (/HTTP 4\d\d/.test(erro.message) && !/HTTP 429/.test(erro.message)) return ""; // sem robots.txt = liberado
    throw new Error(`não consegui ler o robots.txt do Compras RJ (${erro.message})`);
  });
  if (!podeLerPeloRobots(t, "/EditaisLicitacoes/detalhar.action")) throw new Error("o robots.txt do Compras RJ passou a proibir a página do processo");
}

// Rodada: processos ativos com link do Compras RJ -> 1 leitura por link (vários clientes no mesmo processo = 1 acesso).
// Processos ativos com link do Compras RJ. Sessão do CRM há mais de 15 dias (a mesma janela do PCP) sai da leitura: sem
// isso o pregão era lido para sempre.
async function processosRj(rest, agoraMs) {
  const desde = encodeURIComponent(new Date(agoraMs - DEPOIS_MS).toISOString());
  return (await rest(`operacao_processos?status=not.in.(${STATUS_FORA})&url_origem=ilike.${encodeURIComponent("*compras.rj.gov.br/EditaisLicitacoes/detalhar.action*")}` +
    `&or=(data_sessao.is.null,data_sessao.gte.${desde})` +
    `&select=id,organizacao_id,empresa_id,url_origem,criado_por,operacao_empresas!operacao_processos_empresa_id_fkey(cnpj,razao_social)&limit=${MAX_PROCESSOS}`)).json();
}
// Quem acompanha pregão do Compras RJ (aviso "parei" do passo de falha do workflow): só esses, nunca os clientes do PCP.
const usuariosRj = async (rest, agoraMs = Date.now()) =>
  [...new Set((await processosRj(rest, agoraMs)).filter((p) => linkRj(p.url_origem)).map((p) => p.criado_por).filter(Boolean))];

async function rodarRj({ rest = require("./supabase_dados").restFetch, ler = criarLeitor(), agora = Date.now } = {}) {
  const procs = await processosRj(rest, agora());
  const porLink = new Map();
  for (const p of procs) {
    const link = linkRj(p.url_origem);
    if (link) porLink.set(link, [...(porLink.get(link) || []), p]);
  }
  const usuarios = [...new Set(procs.map((p) => p.criado_por).filter(Boolean))];
  const c = { links: porLink.size, lidos: 0, novas: 0, falhas: 0, usuarios };
  for (const [link, lista] of porLink) {
    try {
      const chat = lerChatRj(await ler(link));
      if (!chat) throw new Error("histórico de mensagens não encontrado na página (estrutura mudou?)");
      c.lidos += 1;
      const corpo = lista.flatMap((p) => mudancasDoPortal(chat.mensagens, { link, cnpj: String(p.operacao_empresas?.cnpj || "").replace(/\D/g, "") || null,
        empresa: p.operacao_empresas?.razao_social, agora: agora() })
        .map((m) => ({ organizacao_id: p.organizacao_id, empresa_id: p.empresa_id, processo_id: p.id, chave: m.chave, tipo: "chat",
          resumo: m.resumo.slice(0, 600), detalhe: m.detalhe, fonte: "portal", ocorrido_em: m.ocorrido_em, alerta: m.alerta })));
      if (corpo.length) {
        // (processo_id, chave) é único: mensagem relida é ignorada pelo banco e não volta na resposta (sem aviso repetido).
        const novas = await (await rest("operacao_monitor_mudancas?on_conflict=processo_id,chave&select=alerta", { method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(corpo) })).json();
        c.novas += novas.filter((m) => m.alerta).length;
      }
    } catch (erro) {
      c.falhas += 1;
      // Log público (repositório aberto): nunca o link do processo.
      console.log(`[chat-rj] 1 processo falhou: ${String(erro?.message || erro).slice(0, 200)}`);
    }
  }
  console.log(`[chat-rj] ${JSON.stringify({ ...c, usuarios: usuarios.length })}`);
  return c;
}

if (require.main === module) {
  const [arg, valor] = process.argv.slice(2);
  const ler = criarLeitor();
  let tarefa;
  if (arg === "--vigia") {
    const minutos = Math.min(350, Math.max(1, Number(valor) || 350));
    tarefa = (async () => {
      await conferirRobots(ler);
      return vigiar({ minutos, parar: (motivo, usuarios) => avisarQueParou(`Compras RJ: ${motivo}`, usuarios), rodada: async () => { const c = await rodarRj({ ler }); executarAvisos(); return c; } });
    })();
  } else if (arg === "--parei") {
    tarefa = (async () => avisarQueParou(`Compras RJ: ${String(valor || "o vigia parou sem dizer o motivo").slice(0, 280)}`,
      await usuariosRj(require("./supabase_dados").restFetch).catch(() => [])))();
  } else if (arg) {
    tarefa = (async () => {
      const link = linkRj(arg);
      if (!link) return console.log("Não é a página pública de processo do Compras RJ (detalhar.action?idLic=N).");
      await conferirRobots(ler);
      const chat = lerChatRj(await ler(link));
      console.log(JSON.stringify(chat?.mensagens.slice(-10) ?? "histórico não encontrado", null, 2));
    })();
  } else {
    tarefa = (async () => { await conferirRobots(ler); return rodarRj({ ler }); })();
  }
  tarefa.catch((e) => { console.error(`[chat-rj] ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { linkRj, lerChatRj, rodarRj, conferirRobots, usuariosRj };
