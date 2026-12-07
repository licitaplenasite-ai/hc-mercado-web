// Cadeia de provedores de IA para o "Pergunte ao edital". A Groq falhou várias vezes
// (429/5xx) e o produto não pode depender de um único provedor. Só usa `fetch`: roda no
// Cloudflare Pages Functions (plano gratuito, 10 ms de CPU por requisição; esperar o fetch
// não conta), então nada de SDK nem processamento pesado aqui.
// Ordem: Gemini → OpenRouter → Cloudflare Workers AI → Groq (chamarGroq existente, por último).
// Gemini primeiro desde 20/11/2026: o dono testou a Groq e achou o resumo de edital fraco; o do
// Gemini foi aprovado. Se o custo do Gemini subir, a decisão dele é subir o preço do plano.
// Provedor sem chave é ignorado. Qualquer falha (429/413/5xx/401/403/404, timeout, rede ou
// resposta vazia) passa ao próximo; a primeira resposta com texto encerra a cadeia.

const URL_GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const URL_OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const URL_GROQ = "https://api.groq.com/openai/v1/chat/completions";
// Mesmo modelo padrão das perguntas do ia-edital (lib/ia-edital.js); GROQ_MODEL troca.
const MODELO_GROQ_PADRAO = "openai/gpt-oss-20b";
// Um modelo só: uma segunda tentativa no Gemini gastaria o tempo que é das reservas seguintes
// (GEMINI_MODELOS_PERGUNTA permite acrescentar outro).
const MODELOS_GEMINI_PADRAO = "gemini-3.8-flash";
const MODELO_CLOUDFLARE_PADRAO = "@cf/openai/gpt-oss-120b";
// Um prazo único vale para a cadeia inteira, Groq incluída: cada tentativa recebe no máximo
// 12 s e nunca mais que o tempo que resta. Sem isso, provedores lentos (timeout, não 429)
// consumiam o orçamento todo e as reservas seguintes nunca eram tentadas.
const TIMEOUT_CHAMADA_MS = 12000;
const ORCAMENTO_TOTAL_MS = 48000;
// Abaixo disso uma nova tentativa só atrasaria a resposta de erro.
const MINIMO_POR_TENTATIVA_MS = 3000;
const MAX_RESPOSTAS_INVALIDAS = 2;
const ERRO_TODOS_FALHARAM = "Os provedores de IA estão indisponíveis agora. Tente novamente mais tarde; os dados básicos da licitação continuam acessíveis.";

const lista = (valor, padrao = "") => String(valor || padrao).split(",").map((m) => m.trim()).filter(Boolean);
const textoResposta = (valor) => typeof valor === "string" ? valor.trim() : "";

// Provedores OpenAI-compatíveis configurados no ambiente, na ordem da cadeia (sem a Groq).
function montarProvedoresCompat(env = process.env) {
  const provedores = [];
  const entradas = [
    ["gemini", URL_GEMINI, env.GEMINI_API_KEY, lista(env.GEMINI_MODELOS_PERGUNTA, MODELOS_GEMINI_PADRAO)],
    ["openrouter", URL_OPENROUTER, env.OPENROUTER_API_KEY, lista(env.OPENROUTER_MODELOS)],
    // Sem o ID da conta a URL nem existe, então os dois são obrigatórios.
    ["cloudflare", `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID || "")}/ai/v1/chat/completions`,
      env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AI_TOKEN, env.CLOUDFLARE_AI_MODELO ? [env.CLOUDFLARE_AI_MODELO.trim()] : [MODELO_CLOUDFLARE_PADRAO]],
  ];
  for (const [nome, url, chave, modelos] of entradas) {
    if (!chave || !modelos.length) continue;
    provedores.push({ nome, url, apiKey: nome === "cloudflare" ? env.CLOUDFLARE_AI_TOKEN : chave, modelos });
  }
  return provedores;
}

function haProvedorConfigurado(env = process.env) {
  return Boolean(env.GROQ_API_KEY) || montarProvedoresCompat(env).length > 0;
}

// opcoes.corpoExtra: campos a mais no corpo (response_format, reasoning_effort), usados só pela
// síntese do edital, que exige o contrato estruturado.
async function chamarCompat(provedor, modelo, mensagens, opcoes, fetchFn, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchFn(provedor.url, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${provedor.apiKey}` },
      body: JSON.stringify({ model: modelo, messages: mensagens, max_tokens: opcoes.maxTokens, temperature: 0.2, ...opcoes.corpoExtra }),
    });
    // Nunca loga o corpo nem a chave: só o código curto.
    if (!resp.ok) { console.warn(`ia-provedores: ${provedor.nome} HTTP ${resp.status}`); return null; }
    const dados = await resp.json();
    const escolha = dados?.choices?.[0];
    const texto = textoResposta(escolha?.message?.content);
    if (!texto || ["length", "tool_calls", "function_call", "content_filter"].includes(escolha?.finish_reason)) { console.warn(`ia-provedores: ${provedor.nome} resposta não utilizável`); return null; }
    return texto;
  } catch (e) {
    console.warn(`ia-provedores: ${provedor.nome} interrompido (${e?.name || "erro"})`);
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Groq pelo endpoint OpenAI-compatível, para quem não passa o chamarGroq do ia-edital (chat, contador, fornecedor,
// monte-busca). Antes esses chamadores contavam a Groq em haProvedorConfigurado mas nunca a chamavam: com só a
// GROQ_API_KEY configurada o chat dizia que havia IA e caía sempre no modo base.
function groqCompat(env, fetchFn) {
  const provedor = { nome: "groq", url: URL_GROQ, apiKey: env.GROQ_API_KEY };
  return async (_chave, mensagens, opcoes) => {
    const texto = await chamarCompat(provedor, (env.GROQ_MODEL || MODELO_GROQ_PADRAO).trim(), mensagens, opcoes, fetchFn, opcoes.timeoutMs || TIMEOUT_CHAMADA_MS);
    return texto ? { ok: true, texto } : { ok: false };
  };
}

// `groq` = chamarGroq já pronto para uso ((apiKey, mensagens, opts) => {ok,texto,erro}).
// Retorna { ok, texto, provedor, modelo } ou { ok:false, erro } (erro da Groq quando ela falhou,
// para manter a mensagem ao usuário de antes).
// opcoes.orcamentoMs: prazo total menor que ORCAMENTO_TOTAL_MS (o chat não pode deixar a pessoa 48 s esperando).
// opcoes.validar(texto): resposta que não passa na conferência do chamador (ex.: citação que não está no edital)
// conta como falha e a cadeia segue para o próximo provedor; na MAX_RESPOSTAS_INVALIDAS-ésima recusa para e volta
// { invalida: true } (dois modelos errando a mesma citação: um terceiro só gastaria cota e tempo).
// opcoes.economico (uso justo do mês passou, consumir_uso_plano): as opções baratas vêm primeiro e o Gemini vira a
// última reserva. Não bloqueia: se só o Gemini estiver configurado, ele continua respondendo.
async function responderComFallback(mensagens, opcoes, { env = process.env, fetchFn = fetch, groq, agora = Date.now } = {}) {
  const prazo = agora() + Math.min(ORCAMENTO_TOTAL_MS, opcoes.orcamentoMs || ORCAMENTO_TOTAL_MS);
  if (!groq && env.GROQ_API_KEY) groq = groqCompat(env, fetchFn);
  let erroGroq = null;
  let invalidas = 0;
  const aceita = (texto) => {
    if (!opcoes.validar || opcoes.validar(texto)) return true;
    invalidas += 1;
    return false;
  };
  const desistir = () => ({ ok: false, erro: erroGroq || ERRO_TODOS_FALHARAM, invalida: invalidas > 0 });
  // opcoes.timeoutTentativaMs: só para resposta longa (peça do Jurídico); o padrão de 12 s continua para o resto.
  const tempoDaTentativa = () => Math.min(opcoes.timeoutTentativaMs || TIMEOUT_CHAMADA_MS, prazo - agora());
  const compat = montarProvedoresCompat(env);
  const ordem = opcoes.economico
    ? [...compat.filter((p) => p.nome !== "gemini"), "groq", ...compat.filter((p) => p.nome === "gemini")]
    : [...compat, "groq"];

  for (const provedor of ordem) {
    if (provedor === "groq") {
      if (!env.GROQ_API_KEY || !groq || tempoDaTentativa() < MINIMO_POR_TENTATIVA_MS) continue;
      const r = await groq(env.GROQ_API_KEY, mensagens, { ...opcoes, timeoutMs: Math.min(opcoes.timeoutMs || TIMEOUT_CHAMADA_MS, tempoDaTentativa()) }) || {};
      const texto = textoResposta(r.texto);
      if (r.ok && texto && aceita(texto)) return { ok: true, texto, provedor: "groq", modelo: r.modelo || null };
      if (invalidas >= MAX_RESPOSTAS_INVALIDAS) return desistir();
      erroGroq = r.erro || null;
      console.warn("ia-provedores: groq também falhou");
      continue;
    }
    for (const modelo of provedor.modelos) {
      const timeoutMs = tempoDaTentativa();
      if (timeoutMs < MINIMO_POR_TENTATIVA_MS) return desistir();
      const texto = await chamarCompat(provedor, modelo, mensagens, opcoes, fetchFn, timeoutMs);
      if (texto && aceita(texto)) return { ok: true, texto, provedor: provedor.nome, modelo };
      if (invalidas >= MAX_RESPOSTAS_INVALIDAS) return desistir();
    }
  }
  return desistir();
}

module.exports = { responderComFallback, haProvedorConfigurado, montarProvedoresCompat, chamarCompat, ERRO_TODOS_FALHARAM };
