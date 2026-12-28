// Envio individual do resumo de edital pelo e-mail transacional do LicitaPlena.
// O token do ZeptoMail fica exclusivamente nas variáveis de ambiente da Netlify;
// nunca é entregue ao navegador.
const { cabecalhosPadrao, exigirUsuarioAprovado, verificarLimiteDiario, SUPABASE_URL, SUPABASE_ANON_KEY } = require("./_auth");
const { criarSolicitacao, blocoDecisao, marcarEnvio } = require("./_decisao_oportunidade");

const ZEPTOMAIL_URL = "https://api.zeptomail.com/v1.1/email";
const REMETENTE_PADRAO = "licitaplena@licitaplena.com.br";
const NOME_REMETENTE = "LicitaPlena";
// Respostas do cliente vão para a caixa que o dono lê (o remetente do domínio não tem caixa de entrada).
const RESPONDER_PARA = "licitaplena@licitaplena.com.br";
const MAX_DESTINATARIOS_POR_ENVIO = 10;
// Auditoria 28/12, M2: teto de DESTINATÁRIOS por conta e por dia (não por chamada), para um cadastro novo não
// usar o remetente do domínio como disparador de spam e queimar a reputação no ZeptoMail (o boletim sai por ele).
// shortcut: 30 para todos; o _auth.js não expõe se a conta está no teste (a sugestão era 10/dia no teste).
// Quando consumir_uso_plano devolver "em teste", usar o teto menor para essas contas.
const MAX_DESTINATARIOS_POR_DIA = 30;
// Links no texto livre só ficam clicáveis para estes domínios (pncp.gov.br e compras.gov.br entram por gov.br;
// os demais são plataformas de licitação que o cliente cita no resumo).
const DOMINIOS_LINK_PERMITIDOS = ["gov.br", "licitaplena.com.br", "portaldecompraspublicas.com.br", "bll.org.br",
  "licitanet.com.br", "bnc.org.br", "licitacoes-e.com.br"];
// Com http(s):// ou www., qualquer coisa; sem eles, rótulo de 2+ caracteres antes de uma terminação de 2–24 letras.
const PADRAO_LINK = /(?:\bhttps?:\/\/|\bwww\.)[^\s<>"']+|(?<![@\w.-])(?:[a-z0-9-]+\.)*[a-z0-9][a-z0-9-]*[a-z0-9]\.[a-z]{2,24}(?![a-z0-9\u00c0-\u024f])(?:\/[^\s<>"']*)?/gi;
// Sigla de empresa colada ao nome ("Fulano LTDA.ME", "Construtora.EPP") não é domínio.
const SIGLAS_EMPRESA = new Set(["me", "epp", "sa", "ltda", "eireli", "mei"]);
// Extensão de arquivo ("Termo de Referencia.pdf") não é domínio. zip fica de fora: .zip é domínio real usado em golpe.
const EXTENSOES_ARQUIVO = new Set(["pdf", "doc", "docx", "xls", "xlsx", "odt", "ods", "csv", "txt", "jpg", "jpeg", "png", "rar"]);

// Corpo HTML compartilhado com a impressão do painel (resumo-email.js): uma fonte só.
const ResumoEmail = require("../../resumo-email");
const { linkPncpValido, formatarDataHoraBR, montarConteudoEstruturado } = ResumoEmail;

function normalizarTokenZepto(token) {
  // Aceita tanto a chave pura quanto o valor copiado do exemplo de cabeçalho da
  // documentação. A variável precisa guardar a chave do Agent, não o prefixo.
  return String(token || "")
    .trim()
    .replace(/^Zoho-enczapikey\s+/i, "")
    .replace(/^["']|["']$/g, "")
    .trim();
}

function mensagemErroZepto(status, corpo) {
  let respostaProvedor = null;
  try { respostaProvedor = JSON.parse(corpo || "{}"); } catch (e) { respostaProvedor = null; }
  const erro = respostaProvedor && respostaProvedor.error || null;
  // Dependendo do tipo de recusa, o ZeptoMail pode devolver o código no erro
  // principal ou dentro de `details`. Tratamos ambos sem retornar a resposta do
  // provedor ao navegador (ela pode conter informações operacionais internas).
  const codigo = String((erro && erro.code) || "");
  const detalhes = Array.isArray(erro && erro.details) ? erro.details : [];
  const codigos = new Set([codigo, ...detalhes.map((d) => String(d && d.code || ""))]);
  if (codigos.has("LE_101") || codigos.has("LE_102")) return "Os créditos do serviço de e-mail se esgotaram. Verifique a assinatura do ZeptoMail.";
  if (codigos.has("AE_101")) return "A conta do serviço de e-mail está bloqueada e precisa ser liberada no ZeptoMail.";
  if (codigos.has("SM_111")) return "O domínio remetente ainda não está verificado no agente do ZeptoMail. Verifique o domínio licitaplena.com.br no agente de envio.";
  if (codigos.has("SM_128") || codigos.has("SM_133")) return "A conta do ZeptoMail ainda aguarda aprovação para enviar e-mails pela API.";
  if (codigos.has("SERR_157")) return "A chave de envio do ZeptoMail não é válida ou foi revogada. Atualize a variável secreta ZEPTOMAIL_TOKEN.";
  if (codigos.has("SMI_115")) return "O limite diário do agente de e-mail foi atingido. Tente novamente no próximo período.";
  if (codigos.has("SERR_156")) return "O agente do ZeptoMail restringe os IPs de envio. É preciso liberar o ambiente de produção na lista de IPs autorizados.";
  if (codigos.has("SM_113")) return "Não foi possível enviar agora. Tente de novo em instantes.";
  const textoErro = [erro && erro.message, ...detalhes.map((d) => d && d.message)].filter(Boolean).join(" ");
  if (/token|api[ _-]?key|authentication|authorization|credencial/i.test(textoErro)) {
    return "A chave do serviço de e-mail não foi aceita. Use a Send API key do Agent do ZeptoMail na variável secreta ZEPTOMAIL_TOKEN.";
  }
  if (/domain|sender|remetente|from/i.test(textoErro)) {
    return "O endereço remetente não foi aceito pelo Agent do ZeptoMail. Confirme licitaplena@licitaplena.com.br como remetente verificado.";
  }
  if (status === 401 || status === 403) return "A chave do serviço de e-mail não foi aceita. Verifique a chave de envio do agente no ZeptoMail.";
  return codigo ? `O serviço de e-mail recusou o envio (código ZeptoMail: ${codigo}). Verifique o Agent do ZeptoMail.` : "O serviço de e-mail recusou o envio. Verifique a Send API key e o remetente verificado no Agent do ZeptoMail.";
}

function emailValido(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

function normalizarDestinatarios(destinos) {
  const lista = Array.isArray(destinos) ? destinos : [destinos];
  const unicos = new Set();
  for (const valor of lista) {
    for (const email of String(valor || "").split(/[;,]+/)) {
      const normalizado = email.trim().toLowerCase();
      if (normalizado) unicos.add(normalizado);
    }
  }
  return [...unicos];
}

// Link de fora vira texto que nenhum leitor de e-mail transforma em link ("hxxps://site[.]com"). O HTML segue escapado.
function desarmarLinks(texto) {
  return String(texto).replace(PADRAO_LINK, (link) => {
    const partes = link.toLowerCase().split("."), fim = partes.pop();
    // .me e .sa também são domínios reais: só passam quando tudo antes é sigla ("LTDA.ME"); "golpe.me" é desarmado.
    const siglaOk = SIGLAS_EMPRESA.has(fim) && (!["me", "sa"].includes(fim) || partes.every((x) => SIGLAS_EMPRESA.has(x)));
    if (!/^(?:https?:\/\/|www\.)/i.test(link) && (EXTENSOES_ARQUIVO.has(fim) || siglaOk)) return link;
    let host = "";
    try { host = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.toLowerCase(); } catch { host = ""; }
    if (host && DOMINIOS_LINK_PERMITIDOS.some((d) => host === d || host.endsWith(`.${d}`))) return link;
    return link.replace(/^http/i, "hxxp").replace(/\./g, "[.]");
  });
}
const desarmarTudo = (v) => typeof v === "string" ? desarmarLinks(v)
  : Array.isArray(v) ? v.map(desarmarTudo)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, desarmarTudo(x)])) : v;

// Quem mandou, no rodapé fixo: o destinatário sabe que não é o LicitaPlena falando. Lê com o token do próprio
// usuário (a RLS de clientes só mostra a própria linha); sem resposta, fica o e-mail do login.
async function nomeDoRemetente(event, usuario) {
  const auth = event.headers?.authorization || event.headers?.Authorization || "";
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/clientes?id=eq.${encodeURIComponent(usuario.userId)}&select=nome,empresa`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: auth }, signal: globalThis.AbortSignal.timeout(5000),
    });
    const [c] = r.ok ? await r.json() : [];
    const nome = String(c?.nome || "").trim(), empresa = String(c?.empresa || "").trim();
    const texto = nome && empresa && nome !== empresa ? `${nome} (${empresa})` : nome || empresa;
    if (texto) return texto.slice(0, 160);
  } catch { /* cai no e-mail do login */ }
  return String(usuario.email || "um usuário").slice(0, 160);
}
function rodapeRemetente(nome) {
  const texto = `Enviado por ${desarmarLinks(nome)} pelo LicitaPlena`;
  return { texto, html: `<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #dce5f0;color:#66778e;font-size:12px;">${ResumoEmail.escapeHtml(texto)}</p>` };
}

function resposta(event, statusCode, body) {
  return { statusCode, headers: cabecalhosPadrao(event), body: JSON.stringify(body) };
}

function montarHtml(texto, linkEdital, resumoEstruturado, edital, tokenDecisao, rodapeHtml = "") {
  return ResumoEmail.montarHtml(desarmarLinks(texto), linkEdital, desarmarTudo(resumoEstruturado), desarmarTudo(edital), rodapeHtml + blocoDecisao(tokenDecisao));
}

const LIMITE_TESTE_CHAT = 3; // por usuário e por dia: é só para conferir que chega (e que não caiu no spam)
const TESTE_CHAT = {
  assunto: "🔔 Teste: aviso do chat do pregoeiro",
  paragrafos: [
    "Este é um teste do LicitaPlena.",
    "Se você recebeu este e-mail, os avisos do chat do pregoeiro vão chegar neste endereço: cada mensagem do pregoeiro dos pregões que você marcou para vigiar.",
    "Não caiu na caixa de entrada? Marque licitaplena@licitaplena.com.br como contato confiável (ou “Não é spam”) para os próximos avisos chegarem direto.",
  ],
};

async function enviarTesteChat(event, usuario, dados) {
  const destino = normalizarDestinatarios(dados.destino);
  if (destino.length !== 1 || !emailValido(destino[0])) return resposta(event, 400, { erro: "Informe um e-mail válido para o teste." });
  const limite = await verificarLimiteDiario(usuario.userId, "teste_email_chat", LIMITE_TESTE_CHAT);
  if (!limite.ok) return resposta(event, limite.status, { erro: limite.erro });
  const token = normalizarTokenZepto(process.env.ZEPTOMAIL_TOKEN);
  if (!token) return resposta(event, 503, { erro: "Não foi possível enviar agora. Tente de novo em instantes." });
  const html = TESTE_CHAT.paragrafos.map((t) => `<p>${t}</p>`).join(""); // texto fixo, sem dado do cliente
  try {
    const api = await fetch(ZEPTOMAIL_URL, { method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Zoho-enczapikey ${token}` },
      body: JSON.stringify({ from: { address: REMETENTE_PADRAO, name: NOME_REMETENTE }, to: [{ email_address: { address: destino[0] } }],
        reply_to: [{ address: RESPONDER_PARA, name: NOME_REMETENTE }], subject: TESTE_CHAT.assunto, htmlbody: html, textbody: TESTE_CHAT.paragrafos.join("\n\n") }) });
    if (!api.ok) return resposta(event, 502, { erro: mensagemErroZepto(api.status, await api.text()) });
    return resposta(event, 200, { ok: true, mensagem: "E-mail de teste enviado. Confira a caixa de entrada e o spam." });
  } catch (e) {
    console.error("Falha no e-mail de teste do chat:", e.message);
    return resposta(event, 502, { erro: "Não foi possível enviar o e-mail de teste agora. Tente de novo em instantes." });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return resposta(event, 204, {});
  if (event.httpMethod !== "POST") return resposta(event, 405, { erro: "Método não permitido." });

  const usuario = await exigirUsuarioAprovado(event);
  if (!usuario.ok) return resposta(event, usuario.status, { erro: usuario.erro });

  let dados;
  try {
    dados = JSON.parse(event.body || "{}");
  } catch (e) {
    return resposta(event, 400, { erro: "Dados do envio inválidos." });
  }
  // "Enviar e-mail de teste" do vigia do chat (vigiar-chat-ui.js): texto fixo, 1 destinatário, cota própria.
  if (dados.tipo === "teste_chat") return enviarTesteChat(event, usuario, dados);

  const limite = await verificarLimiteDiario(usuario.userId, "enviar_resumo_edital", 20);
  if (!limite.ok) return resposta(event, limite.status, { erro: limite.erro });

  // Aceita o formato antigo (`destino`) e o novo (`destinos`). A separação por
  // vírgula ou ponto e vírgula permite colar uma lista vinda do cliente.
  const destinos = normalizarDestinatarios(dados.destinos || dados.destino);
  // Caractere de controle vira espaço (quebra de linha no assunto/nome não vira cabeçalho nem texto escondido).
  const linhaUnica = (v) => String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  const nomeDestino = linhaUnica(dados.nomeDestino || "").slice(0, 100);
  const assunto = desarmarLinks(linhaUnica(dados.assunto || "Oportunidade para análise").slice(0, 180));
  const texto = String(dados.texto || "").trim().slice(0, 25000);
  const linkEdital = String(dados.linkEdital || "").trim().slice(0, 500);
  const resumoEstruturado = dados.resumoEstruturado && typeof dados.resumoEstruturado === "object" ? dados.resumoEstruturado : null;
  const edital = dados.edital && typeof dados.edital === "object" ? dados.edital : null;
  if (!destinos.length) return resposta(event, 400, { erro: "Informe ao menos um e-mail de destino." });
  if (destinos.length > MAX_DESTINATARIOS_POR_ENVIO) {
    return resposta(event, 400, { erro: `Envie no máximo ${MAX_DESTINATARIOS_POR_ENVIO} destinatários por vez.` });
  }
  if (destinos.some((destino) => !emailValido(destino))) {
    return resposta(event, 400, { erro: "Há um e-mail de destino inválido. Separe os endereços por vírgula ou ponto e vírgula." });
  }
  if (!texto) return resposta(event, 400, { erro: "Não há conteúdo para enviar." });

  // Antes da cota: sem chave de envio, nada é contado.
  const token = normalizarTokenZepto(process.env.ZEPTOMAIL_TOKEN);
  if (!token) {
    return resposta(event, 503, { erro: "Não foi possível enviar agora. Tente de novo em instantes." });
  }

  // Um contador por destinatário; para no primeiro barrado e envia só aos liberados (cota não é gasta à toa).
  const liberados = [];
  let barrado = null;
  for (const destino of destinos) {
    const cota = await verificarLimiteDiario(usuario.userId, "enviar_resumo_destinatarios", MAX_DESTINATARIOS_POR_DIA);
    if (!cota.ok) { barrado = cota; break; }
    liberados.push(destino);
  }
  if (!liberados.length) {
    return resposta(event, barrado.status, { erro: barrado.status === 429 ? "Você chegou ao limite de destinatários por hoje. O envio volta amanhã." : barrado.erro });
  }


  try {
    // O e-mail exibido para o usuário e o e-mail transmitido precisam ser o mesmo.
    // Não usamos variáveis antigas de remetente/resposta, pois uma delas pode apontar para
    // domínio não verificado e fazer o ZeptoMail rejeitar toda a mensagem.
    const remetente = REMETENTE_PADRAO;
    const rodape = rodapeRemetente(await nomeDoRemetente(event, usuario));
    // Desarma uma vez só, fora do laço (CPU limitada no Cloudflare).
    const textoSeguro = desarmarLinks(texto), resumoSeguro = desarmarTudo(resumoEstruturado), editalSeguro = desarmarTudo(edital);
    // Cada chamada recebe apenas um destinatário, para que e-mails de clientes
    // nunca apareçam uns para os outros no cabeçalho da mensagem.
    for (const destino of liberados) {
      const tokenDecisao = dados.solicitarDecisao === true
        ? await criarSolicitacao(usuario.userId, dados.empresaId, destino, edital) : null;
      let api;
      try { api = await fetch(ZEPTOMAIL_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Zoho-enczapikey ${token}`,
        },
        body: JSON.stringify({
          from: { address: remetente, name: NOME_REMETENTE },
          to: [{ email_address: { address: destino, ...(nomeDestino ? { name: nomeDestino } : {}) } }],
          reply_to: [{ address: RESPONDER_PARA, name: NOME_REMETENTE }],
          subject: assunto,
          htmlbody: ResumoEmail.montarHtml(textoSeguro, linkEdital, resumoSeguro, editalSeguro, rodape.html + blocoDecisao(tokenDecisao)),
          textbody: textoSeguro + `\n\n${rodape.texto}` + (tokenDecisao ? `\n\nInforme se deseja participar: https://licitaplena.com.br/responder-oportunidade.html#token=${tokenDecisao}` : ""),
        }),
      }); } catch (erro) { await marcarEnvio(tokenDecisao, usuario.userId, 'incerto'); throw erro; }
      await marcarEnvio(tokenDecisao, usuario.userId, api.ok ? 'enviado' : 'falhou');
      if (!api.ok) {
        const corpo = await api.text();
        const erro = mensagemErroZepto(api.status, corpo);
        console.error("ZeptoMail recusou o envio:", api.status, erro);
        return resposta(event, 502, { erro: liberados.length > 1 ? `O envio parou depois de algumas mensagens. ${erro}` : erro });
      }
    }
    if (barrado) {
      const fora = destinos.slice(liberados.length);
      return resposta(event, 200, { ok: true, quantidade: liberados.length, naoEnviados: fora,
        mensagem: `E-mail enviado para ${liberados.length} de ${destinos.length} destinatários. Os demais (${fora.join(", ")}) passaram do limite de destinatários por hoje.` });
    }
    return resposta(event, 200, { ok: true, quantidade: liberados.length, mensagem: "E-mail enviado com sucesso." });
  } catch (e) {
    console.error("Falha ao enviar resumo por e-mail:", e.message);
    return resposta(event, e.status || 502, { erro: e.status ? e.message : "Não foi possível enviar o e-mail agora. Tente novamente em instantes." });
  }
};

exports.__test = { desarmarLinks, rodapeRemetente, MAX_DESTINATARIOS_POR_DIA, emailValido, normalizarDestinatarios, linkPncpValido, montarHtml, montarConteudoEstruturado, mensagemErroZepto, normalizarTokenZepto, formatarDataHoraBR };

// Reaproveitado por enviar-duvida.js: mesmo remetente verificado e mesma normalização do token.
exports.compartilhado = { ZEPTOMAIL_URL, REMETENTE_PADRAO, NOME_REMETENTE, RESPONDER_PARA, emailValido, normalizarTokenZepto, mensagemErroZepto };
