// Robô "chat do pregoeiro do Compras.gov" pelo canal oficial pago: API Integra Compras do Serpro (contrato de 03/12/2026).
// Lê o chat de mensagens e o chat de diligências das compras acompanhadas no CRM e grava a mensagem nova do pregoeiro
// em operacao_monitor_mudancas (tipo "chat", fonte "comprasgov"), no mesmo formato do robô do PCP (chat_portais.js).
// Dali o aviso já existente leva ao celular (avisos_celular.js) e ao e-mail (lembretes_licitacoes.py).
// Documentação lida e testada: _historico/integra-compras-api-20261203.md. Ativação: _historico/ativar-integra-compras.md.
//
// Custo (R$ 1,56 por compra distinta consultada no mês, até 2.000):
//   - cada compra é consultada UMA vez por volta, mesmo com vários clientes no mesmo pregão (agrupa por id_compra);
//   - só compras na janela da sessão: de 10 min antes da abertura até INTEGRA_COMPRAS_HORAS_APOS horas sem mensagem
//     nova (no máximo 15 dias depois da abertura), e nunca compra revogada, anulada, deserta, fracassada ou homologada;
//   - contador mensal de compras distintas em dados_robo ("integra_compras"); compra nova além do teto
//     (INTEGRA_COMPRAS_MAX_MES, padrão 300) não é consultada e a equipe recebe 1 e-mail no mês. Compra já contada no
//     mês continua sendo lida (não custa mais nada).
//   - consulta com "desde" = última mensagem vista, então quase sempre 1 página por compra.
//
// Processo entra sozinho: o monitor (monitor_processos.js) cadastra todo processo com PNCP ou compra do Compras.gov e
// preenche id_compra (17 dígitos: UASG 6 + modalidade 2 + número 5 + ano 4), que é exatamente a chaveCompra da API.
// Só modalidades aceitas pela API: 03 Concorrência, 05 Pregão, 06 Dispensa, 20 Concurso.
//
// Uso: node scripts/chat_comprasgov_serpro.js                 uma rodada (precisa de SUPABASE_SERVICE_ROLE_KEY)
//      node scripts/chat_comprasgov_serpro.js --vigia [min]   a cada 3 min, dias úteis das 7h às 20h de Brasília: rodada + avisos no celular + e-mail
//      node scripts/chat_comprasgov_serpro.js --parei "<motivo>"   só o aviso "parei de vigiar" (passo de falha)
//      node scripts/chat_comprasgov_serpro.js <chaveCompra>   só lê e imprime (produção: conta 1 compra no mês do Serpro)
//      node scripts/chat_comprasgov_serpro.js --demo [chave]  ambiente de demonstração do Serpro (token público, grátis)
// Env: SERPRO_INTEGRA_COMPRAS_KEY e SERPRO_INTEGRA_COMPRAS_SECRET (sem elas o robô avisa e sai sem erro; nunca vão ao
//   log). Opcionais: INTEGRA_COMPRAS_MAX_MES (300), INTEGRA_COMPRAS_HORAS_APOS (360), PAUSA_INTEGRA_MS (2000, mínimo
//   1000 entre chamadas), INTEGRA_COMPRAS_BASE (produção), LIMITE_MINUTOS_CHAT (2,5 por rodada).
const { mudancasDoChat, semAvisoRepetido, encerramentoDoVigia } = require("./monitor_processos");
const { semCpf } = require("../netlify/functions/_cpf");
const { nucleosDoNome, citaNome, vigiar, avisarQueParou, executarAvisos, SISTEMA_IMPORTA, JANELA_MS, inicioDaSessao, idsComSessaoNoCrm, trechoDosIds } = require("./chat_portais");

const GATEWAY = "https://gateway.apiserpro.serpro.gov.br";
const BASE = process.env.INTEGRA_COMPRAS_BASE || `${GATEWAY}/integra-compras/v1`;
const DEMO = { base: `${GATEWAY}/integra-compras-trial/v1`, token: "06aef429-a981-3ec5-a1f8-71d38d86481e" }; // público, na documentação
const MAX_MES = Math.max(1, Number(process.env.INTEGRA_COMPRAS_MAX_MES || 300));
// 360 h = os 15 dias inteiros: com 72 h o pregão parado no fim de semana saía da leitura e a mensagem de segunda não chegava (07/12).
const HORAS_APOS_MS = Math.max(1, Number(process.env.INTEGRA_COMPRAS_HORAS_APOS || 360)) * 3600000;
const PAUSA_MS = Math.max(1000, Number(process.env.PAUSA_INTEGRA_MS ?? 2000)); // o gateway devolve 429 em rajada (visto na demonstração)
const LIMITE_MS = Math.max(0.5, Number(process.env.LIMITE_MINUTOS_CHAT || 2.5)) * 60000;
const ANTES_MS = 10 * 60000, DEPOIS_MS = 15 * 24 * 3600000;
// 3 min e só em horário de pregão: a loja do Serpro diz "por compra no mês", mas a documentação técnica diz que toda
// chamada 200/206/404 é bilhetada, e o Serpro ainda não confirmou qual vale. Só baixar para 1 min depois da confirmação.
const INTERVALO_MS = 3 * 60000;
// Dias úteis, das 7h às 20h de Brasília (UTC-3, sem horário de verão).
const horarioDePregao = (ms) => { const d = new Date(ms - 3 * 3600000); return d.getUTCDay() % 6 !== 0 && d.getUTCHours() >= 7 && d.getUTCHours() < 20; };
const PAGINAS_MAX = 25; // a API devolve no máximo 20 por página
const MODALIDADES = new Set(["03", "05", "06", "20"]);
const ENCERRADA = /revogad|anulad|desert|fracassad|homologad|cancelad/i;
const STATUS_FORA = "perdido,arquivado,contratado";
const CHAVE_ESTADO = "integra_compras";
const ACOMPANHAR = "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=";
const iso = (ms) => new Date(ms).toISOString();
const mesBrasilia = (ms) => iso(ms - 3 * 3600000).slice(0, 7);
const LOG = "[integra-compras]";

const credenciais = (env = process.env) => (env.SERPRO_INTEGRA_COMPRAS_KEY && env.SERPRO_INTEGRA_COMPRAS_SECRET
  ? { key: env.SERPRO_INTEGRA_COMPRAS_KEY, secret: env.SERPRO_INTEGRA_COMPRAS_SECRET } : null);

// Cliente da API: token OAuth2 (client credentials) guardado até 1 min antes de vencer; 401 renova 1 vez.
// Uma chamada por vez, com pausa. 429/5xx/502 = pausa até a próxima volta (o chamador para a rodada).
function criarCliente({ key, secret, token: tokenFixo = null, base = BASE, fetchImpl = (...a) => fetch(...a),
  esperar = (ms) => new Promise((r) => setTimeout(r, ms)), agora = Date.now } = {}) {
  let token = tokenFixo, vence = tokenFixo ? Infinity : 0, ultimo = null, chamadas = 0;
  async function pegarToken() {
    if (token && agora() < vence) return token;
    const r = await fetchImpl(`${GATEWAY}/token`, { method: "POST", body: "grant_type=client_credentials",
      headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
      signal: globalThis.AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`token do Serpro recusado (HTTP ${r.status}): confira as chaves`); // nunca mostra a chave
    const j = await r.json();
    if (!j.access_token) throw new Error("token do Serpro sem access_token");
    token = j.access_token;
    vence = agora() + Math.max(60, Number(j.expires_in) || 3600) * 1000 - 60000;
    return token;
  }
  async function get(caminho, tentou401 = false) {
    if (ultimo !== null) { const falta = PAUSA_MS - (agora() - ultimo); if (falta > 0) await esperar(falta); }
    ultimo = agora();
    chamadas += 1;
    const r = await fetchImpl(`${base}${caminho}`, { headers: { Authorization: `Bearer ${await pegarToken()}`, Accept: "application/json" },
      redirect: "error", signal: globalThis.AbortSignal.timeout(30000) });
    // Repositório público: o log do Actions é aberto. Nunca a chave da compra (identifica o pregão), só o serviço e o status.
    console.log(`${LOG} ${caminho.includes("/diligencias") ? "diligências" : "chat"} HTTP ${r.status}`);
    if (r.status === 401 && !tentou401 && !tokenFixo) { token = null; return get(caminho, true); }
    if (r.status === 404) return { lista: [], paginas: 0 }; // compra sem mensagem no filtro (o Serpro cobra mesmo assim)
    if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`Serpro HTTP ${r.status} (pausa até a próxima volta)`), { pausa: true });
    if (!r.ok) throw new Error(`Serpro HTTP ${r.status}`);
    const lista = await r.json();
    return { lista: Array.isArray(lista) ? lista : [], paginas: Number(r.headers.get("pages-count")) || 1 };
  }
  // Todas as páginas desde o cursor ("desde" é inclusivo: a última mensagem volta e o banco a ignora).
  async function mensagens(chave, servico, desde) {
    const todas = [];
    for (let page = 0; page < PAGINAS_MAX; page++) {
      const q = new URLSearchParams({ ordem: "asc", page: String(page), size: "20", ...(desde ? { desde } : {}) });
      const { lista, paginas } = await get(`/chat/${chave}${servico === "diligencia" ? "/diligencias" : ""}?${q}`);
      todas.push(...lista);
      if (page + 1 >= paginas || !lista.length) break;
    }
    return todas;
  }
  return { mensagens, get chamadas() { return chamadas; } };
}

// "2026-01-24 10:08:00.153" (o que a API devolve) ou "...Z" -> cursor no formato do parâmetro desde (mesmo relógio).
const cursorDe = (dataHora) => String(dataHora || "").trim().replace(" ", "T").replace(/Z$/, "");
// A especificação diz UTC, mas a API devolve sem fuso e o texto da demonstração bate com a hora de Brasília
// ("acréscimo de 10 minutos a partir de agora - até 15:13:34" com dataHora 15:03:34). Sem fuso = Brasília; se for UTC,
// a mensagem parece 3 h no futuro e o "recente" (que recusa futuro) só deixa de alertar o histórico: falha segura.
const instante = (dataHora) => {
  const t = String(dataHora || "").trim().replace(" ", "T");
  return t ? Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(t) ? t : `${t}-03:00`) : NaN;
};

// Mensagens da API -> linhas de operacao_monitor_mudancas de UM processo. Mensagem de fornecedor (tipoRemetente 1)
// nunca entra; CPF do pregoeiro (identificadorRemetente) e destinatário que não é a empresa nunca são gravados.
// Alerta: na 1ª leitura da compra só o recente (sem tempestade com o histórico); depois, toda mensagem nova que importa.
function mudancasDoSerpro(lidas, { idCompra, servico = "chat", cnpj = null, empresa = null, primeira = false, agora = Date.now() }) {
  const doOrgao = (lidas || []).filter((m) => m && (m.tipoRemetente === "3" || m.tipoRemetente === "0") && String(m.texto || "").trim() && m.chaveMensagem);
  const nucleos = nucleosDoNome(empresa);
  const link = ACOMPANHAR + idCompra;
  const base = doOrgao.map((m) => ({
    chave: `sp:${m.chaveMensagem}`, numero_item: /^\d+$/.test(m.identificadorItem || "") ? Number(m.identificadorItem) : null,
    data_hora: null, tipo: m.categoria || null, fornecedor_chave: m.identificadorDestinatario || null,
    texto: semCpf(m.texto).replace(/\s+/g, " ").trim().slice(0, 4000),
  }));
  return mudancasDoChat(base, cnpj).map((mud, i) => {
    const m = base[i], api = doOrgao[i];
    const quando = instante(api.dataHora);
    const recente = Number.isFinite(quando) && agora - quando <= JANELA_MS && quando - agora <= 5 * 60000;
    const paraOutro = Boolean(m.fornecedor_chave) && m.fornecedor_chave !== cnpj; // diligência/convocação de outra empresa
    // Decisão do dono (03/12): TODA mensagem do pregoeiro avisa, inclusive a dirigida a outro licitante (o texto diz).
    // Mensagem do sistema segue a regra antiga: só o que muda o rumo e não é para outra empresa.
    const doPregoeiro = api.tipoRemetente === "3";
    const importa = doPregoeiro || (!paraOutro && (["1", "8", "12"].includes(m.tipo) || SISTEMA_IMPORTA.test(m.texto)));
    const peloNome = !mud.detalhe?.cita_cnpj && citaNome(m.texto, nucleos);
    const onde = m.numero_item ? ` (item ${m.numero_item})` : api.identificadorItem ? ` (${String(api.identificadorItem).slice(0, 20)})` : "";
    const resumoBase = peloNome ? `O pregoeiro citou a sua empresa (${String(empresa).slice(0, 80)}) no ${servico === "diligencia" ? "chat da diligência" : "chat"}${onde}: "${m.texto.slice(0, 260)}"`
      : servico === "diligencia" ? mud.resumo.replace("Mensagem no chat do pregão", "Mensagem na diligência").replace("no chat", "na diligência") : mud.resumo;
    const resumo = paraOutro && !peloNome && !mud.detalhe?.cita_cnpj ? resumoBase.replace(': "', ' (para outro licitante): "') : resumoBase;
    return { ...mud, fonte: "comprasgov", resumo, ocorrido_em: Number.isFinite(quando) ? iso(quando) : null,
      detalhe: { ...mud.detalhe, autor: api.tipoRemetente === "3" ? "Pregoeiro" : "Sistema", servico, link,
        ...(peloNome ? { cita_empresa: true } : {}) },
      alerta: (primeira ? recente : true) && (Boolean(mud.detalhe?.cita_cnpj) || peloNome || importa) };
  });
}

// Linha do monitor está na janela da sessão? (estado = cursor da compra, com visto_em = quando chegou mensagem nova)
// Sessão = a mais tarde entre o PNCP (encerramento_propostas) e o CRM (data_sessao, vindo de operacao_processos).
function naJanela(l, cursor, agora) {
  const inicio = inicioDaSessao(l.encerramento_propostas, l.data_sessao);
  if (!Number.isFinite(inicio) || !/^\d{17}$/.test(l.id_compra || "") || !MODALIDADES.has(l.id_compra.slice(6, 8))) return false;
  if (ENCERRADA.test(l.situacao || "") || encerramentoDoVigia(l.situacao, l.itens, l.itens_completos !== false)) return false; // itens: retrato do monitor
  if (agora < inicio - ANTES_MS || agora > inicio + DEPOIS_MS) return false;
  const ultima = Math.max(inicio, Date.parse(cursor?.visto_em || "") || 0);
  return agora - ultima <= HORAS_APOS_MS;
}

// Contador do mês: compra nova só entra se couber no teto. Devolve as compras liberadas e as barradas.
function liberarNoMes(estado, ids, agora, maxMes = MAX_MES) {
  const mes = mesBrasilia(agora);
  if (estado.mes !== mes) {
    if (estado.mes) estado.historico = { ...(estado.historico || {}), [estado.mes]: Object.keys(estado.compras || {}).length };
    Object.assign(estado, { mes, compras: {}, teto_avisado_em: null });
  }
  const liberadas = [], barradas = [];
  for (const id of ids) {
    if (estado.compras[id]) liberadas.push(id);
    else if (Object.keys(estado.compras).length < maxMes) { estado.compras[id] = iso(agora); liberadas.push(id); }
    else barradas.push(id);
  }
  return { liberadas, barradas };
}

const estadoVazio = () => ({ mes: null, compras: {}, cursores: {}, historico: {}, teto_avisado_em: null });

// Linhas do monitor do Compras.gov na janela da sessão em "inicio", e os processos delas por id.
// A rodada e o alarme (vigia_chat_alarme.js) usam a mesma seleção.
async function selecionarJanela(rest, cursores, inicio) {
  const ate = encodeURIComponent(iso(inicio + ANTES_MS)), desde = encodeURIComponent(iso(inicio - DEPOIS_MS));
  const crm = await idsComSessaoNoCrm(rest, ate, desde);
  const monitor = await (await rest("operacao_monitor_processos?select=processo_id,organizacao_id,empresa_id,id_compra,situacao,itens:retrato->itens,itens_completos:retrato->itens_completos,encerramento_propostas,chat_lido_em" +
    `&id_compra=not.is.null&or=(and(encerramento_propostas.lte.${ate},encerramento_propostas.gte.${desde})${trechoDosIds(crm)})&order=chat_lido_em.asc.nullsfirst&limit=2000`)).json();
  // 1ª peneira só com o PNCP (ou sessão do CRM na janela); a 2ª, depois de ler data_sessao, decide de vez.
  const doCrm = new Set(crm);
  const candidatos = monitor.filter((l) => doCrm.has(l.processo_id) || naJanela(l, cursores[l.id_compra], inicio));
  const procs = candidatos.length ? await (await rest(`operacao_processos?id=in.(${candidatos.map((l) => l.processo_id).join(",")})&status=not.in.(${STATUS_FORA})` +
    "&select=id,criado_por,data_sessao,operacao_empresas!operacao_processos_empresa_id_fkey(cnpj,razao_social)")).json() : [];
  const porId = new Map(procs.map((p) => [p.id, p]));
  const janela = candidatos.filter((l) => porId.has(l.processo_id)
    && naJanela({ ...l, data_sessao: porId.get(l.processo_id).data_sessao }, cursores[l.id_compra], inicio));
  return { janela, porId };
}

// Rodada: monitor -> compras na janela (1 por id_compra) -> teto do mês -> chat + diligências -> mudanças.
async function rodar({ rest = require("./supabase_dados").restFetch, cliente, agora = Date.now, maxMes = MAX_MES,
  lerEstado = () => require("./supabase_dados").buscarBlob("dados_robo", CHAVE_ESTADO),
  salvarEstado = (e) => require("./supabase_dados").salvarBlob("dados_robo", CHAVE_ESTADO, e),
  avisarTeto = (motivo) => avisarQueParou(motivo, []) } = {}) {
  const inicio = agora();
  const estado = { ...estadoVazio(), ...((await lerEstado()) || {}) };
  estado.cursores ||= {};
  const { janela, porId } = await selecionarJanela(rest, estado.cursores, inicio);
  const porCompra = new Map();
  for (const l of janela) porCompra.set(l.id_compra, [...(porCompra.get(l.id_compra) || []), l]);
  const { liberadas, barradas } = liberarNoMes(estado, [...porCompra.keys()], inicio, maxMes);
  const usados = Object.keys(estado.compras).length;
  console.log(`${LOG} mês ${estado.mes}: ${usados} compra(s) distinta(s) consultada(s) (teto ${maxMes})`);
  if (barradas.length && !estado.teto_avisado_em) {
    estado.teto_avisado_em = iso(inicio);
    await avisarTeto(`Compras.gov (Serpro): chegou ao teto de ${maxMes} compras no mês ${estado.mes} (INTEGRA_COMPRAS_MAX_MES). ` +
      `${barradas.length} pregão(ões) novo(s) ficaram sem leitura do chat`);
  }
  await salvarEstado(estado); // grava a contagem ANTES de consultar: queda no meio não esconde gasto
  const usuarios = [...new Set(liberadas.flatMap((id) => porCompra.get(id)).map((l) => porId.get(l.processo_id).criado_por).filter(Boolean))];
  const c = { links: liberadas.length, lidos: 0, novas: 0, falhas: 0, barradas: barradas.length, usuarios, mes: estado.mes, compras_no_mes: usados };
  for (const id of liberadas) {
    if (agora() - inicio > LIMITE_MS) break;
    const linhas = porCompra.get(id);
    // Cópia: o cursor só volta ao estado depois do POST; falha no meio não avança e não perde mensagem.
    const cursor = { ...(estado.cursores[id] || {}) };
    try {
      const corpo = [];
      let chegou = false;
      for (const servico of ["chat", "diligencia"]) {
        const msgs = await cliente.mensagens(id, servico, cursor[servico]);
        if (msgs.length) cursor[servico] = cursorDe(msgs.at(-1).dataHora) || cursor[servico];
        for (const l of linhas) {
          const emp = porId.get(l.processo_id).operacao_empresas;
          corpo.push(...mudancasDoSerpro(msgs, { idCompra: id, servico, cnpj: String(emp?.cnpj || "").replace(/\D/g, "") || null,
            empresa: emp?.razao_social, primeira: !cursor.lido_em, agora: agora() })
            .map((m) => ({ organizacao_id: l.organizacao_id, empresa_id: l.empresa_id, processo_id: l.processo_id, chave: m.chave,
              tipo: "chat", resumo: m.resumo.slice(0, 600), detalhe: m.detalhe, fonte: "comprasgov", ocorrido_em: m.ocorrido_em, alerta: m.alerta })));
        }
      }
      if (corpo.length) {
        // (processo_id, chave) é único: mensagem já gravada é ignorada e não volta na resposta (sem aviso repetido).
        const novas = await (await rest("operacao_monitor_mudancas?on_conflict=processo_id,chave&select=alerta", { method: "POST",
          // Mensagem que a extensão do cliente já avisou na hora entra sem alerta (1 mensagem = 1 aviso).
          headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(await semAvisoRepetido(corpo, rest, agora())) })).json();
        c.novas += novas.filter((m) => m.alerta).length;
        chegou = novas.length > 0;
      }
      cursor.lido_em = iso(agora());
      if (chegou || !cursor.visto_em) cursor.visto_em = iso(agora());
      estado.cursores[id] = cursor;
      c.lidos += 1;
      await marcar(rest, linhas, { chat_lido_em: iso(agora()), chat_erro: null });
    } catch (erro) {
      c.falhas += 1;
      await marcar(rest, linhas, { chat_erro: String(erro?.message || erro).slice(0, 300) }).catch(() => {});
      if (erro?.pausa) break;
    }
  }
  // Cursor velho (compra fora de uso há 40 dias) sai do estado.
  for (const [id, cur] of Object.entries(estado.cursores)) if (inicio - (Date.parse(cur.lido_em || "") || 0) > 40 * 86400000) delete estado.cursores[id];
  await salvarEstado(estado);
  console.log(`${LOG} ${JSON.stringify({ ...c, usuarios: usuarios.length, chamadas: cliente.chamadas })}`);
  return c;
}
const marcar = (rest, linhas, patch) => rest(`operacao_monitor_processos?processo_id=in.(${linhas.map((l) => l.processo_id).join(",")})`,
  { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });

// Quem acompanha compra do Compras.gov na janela (para o aviso "parei" do passo de falha do workflow).
async function usuariosVigiados(rest, agora = Date.now()) {
  const monitor = await (await rest("operacao_monitor_processos?select=processo_id&id_compra=not.is.null" +
    `&encerramento_propostas=lte.${encodeURIComponent(iso(agora + ANTES_MS))}&encerramento_propostas=gte.${encodeURIComponent(iso(agora - DEPOIS_MS))}&limit=2000`)).json();
  const ids = monitor.map((l) => l.processo_id);
  if (!ids.length) return [];
  const procs = await (await rest(`operacao_processos?id=in.(${ids.join(",")})&select=criado_por`)).json();
  return [...new Set(procs.map((p) => p.criado_por).filter(Boolean))];
}

const imprimir = (msgs) => console.log(JSON.stringify(msgs.filter((m) => m.tipoRemetente !== "1").slice(-15)
  .map((m) => ({ dataHora: m.dataHora, categoria: m.categoria, remetente: m.tipoRemetente, item: m.identificadorItem, texto: m.texto })), null, 2));
// Teste pelo workflow (repositório público, log aberto): só contagens, nunca o texto das mensagens.
const contar = (msgs) => console.log(`${LOG} ${msgs.length} mensagem(ns), ${msgs.filter((m) => m.tipoRemetente === "3").length} do pregoeiro, ` +
  `${msgs.filter((m) => m.tipoRemetente === "0").length} do sistema`);

if (require.main === module) {
  const [arg, valor] = process.argv.slice(2);
  let tarefa;
  if (arg === "--demo") {
    tarefa = (async () => {
      const cli = criarCliente({ token: DEMO.token, base: DEMO.base });
      const chave = /^\d{17}$/.test(valor || "") ? valor : "99998805000022026";
      imprimir(await cli.mensagens(chave, chave === "99998805900032026" ? "diligencia" : "chat"));
    })();
  } else if (!credenciais()) {
    // Sem as chaves o job termina verde: o canal ainda não foi ativado.
    console.log("::warning::Integra Compras sem SERPRO_INTEGRA_COMPRAS_KEY/SERPRO_INTEGRA_COMPRAS_SECRET: nada a fazer (veja _historico/ativar-integra-compras.md).");
  } else if (arg === "--vigia") {
    const minutos = Math.min(350, Math.max(1, Number(valor) || 350));
    const cliente = criarCliente(credenciais());
    tarefa = vigiar({ minutos, intervaloMs: INTERVALO_MS, parar: (motivo, usuarios) => avisarQueParou(`Compras.gov (Serpro): ${motivo}`, usuarios),
      rodada: async () => { if (!horarioDePregao(Date.now())) return { links: 0, lidos: 0, usuarios: [] }; const c = await rodar({ cliente }); executarAvisos(); return c; } });
  } else if (arg === "--parei") {
    tarefa = (async () => avisarQueParou(`Compras.gov (Serpro): ${String(valor || "o vigia parou sem dizer o motivo").slice(0, 280)}`,
      await usuariosVigiados(require("./supabase_dados").restFetch).catch(() => [])))();
  } else if (/^\d{17}$/.test(arg || "")) {
    tarefa = (async () => {
      const cli = criarCliente(credenciais());
      const mostrar = process.env.GITHUB_ACTIONS ? contar : imprimir;
      mostrar(await cli.mensagens(arg, "chat"));
      mostrar(await cli.mensagens(arg, "diligencia"));
    })();
  } else {
    tarefa = rodar({ cliente: criarCliente(credenciais()) });
  }
  tarefa?.catch((e) => { console.error(`${LOG} ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1; });
}

module.exports = { horarioDePregao, criarCliente, mudancasDoSerpro, naJanela, liberarNoMes, selecionarJanela, CHAVE_ESTADO, rodar, cursorDe, instante, credenciais, usuariosVigiados, estadoVazio };
