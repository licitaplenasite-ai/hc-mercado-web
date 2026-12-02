// Diagnóstico de Mercado (diagnostico.html): ferramenta PESSOAL do dono, não é vendida e não aparece no menu do cliente.
// Só passa admin com role=owner E sessão com 2 fatores (aal2): mesma trava de admin-excluir-cliente.js. Sem chave de
// serviço a rota fica fechada (503): ela lê as tabelas grandes com a chave de serviço (a RLS desligaria o trigram).
// Sem autenticação servidor a servidor: só a sessão do dono (o Radar pode chamar depois, com outra trava, se decidido).
//
// POST /api/diagnostico-mercado   (Authorization: Bearer <sessão do dono>)   — contrato estável, não mudar sem avisar:
//   {acao:"verificar"}                         -> {ok:true}
//   {acao:"cadastro", cnpj}                    -> {cadastro:{nome, nome_fantasia, cnae{codigo,descricao}, uf, municipio, porte, situacao}|null,
//                                                  ufs_sugeridas:[UF]}   (só esses campos: sem sócios nem o retorno bruto da Receita)
//   {acao:"gerar", cnpj, uf?, termos, exclusoes?, ufs?, meses?, ramo?}
//        termos/exclusoes: "termo1|termo2" (texto); ufs: ["AM","PA"] (sem ufs: uf da empresa + vizinhas); meses: 6|12|24 (padrão 12)
//     -> {resumo, linhas, qualificacao}
//        resumo: chaves do resumo.json da HC. Pares [quantidade, valor] em REAIS (number, sem arredondar): ct12, ct12_foco,
//          vig, vig_foco, ed, ed_foco; atas/atas_foco (quantidade); cat {termo:[contratos, valor R$, editais]};
//          orgaos_foco/orgaos_br [órgão, UF, contratos, valor R$]; forn_foco [fornecedor, contratos, valor R$];
//          maiores_foco/maiores_br [órgão, cidade, UF, objeto, valor R$, assinatura, fornecedor, link];
//          editais [prazo "AAAA-MM-DDTHH:MM" no fuso America/Manaus (ou só data), órgão, cidade, UF, linha, objeto, valor R$, link];
//          pca {ano, total, por_orgao, por_mes, itens}; pca_interno {interno:true, ...} = PCA do ano seguinte, SÓ uso interno;
//          precos {stats [linha, unidade, n, mín, mediana, máx], itens}; empresa (já vende?); cadastro; textos (frases prontas,
//          valores por extenso "R$ 9 milhões"); avisos [texto]. linhas: topo N de cada aba da planilha (resposta pequena).
//   {acao:"ia", modo:"leitura"|"ruido"|"email"|"qualificacao", resumo, amostra?, contato?}
//     -> leitura {headline, achados[], leitura[]} | ruido {exclusoes[{termo,motivo,exemplos}]} | email {assunto, texto} |
//        qualificacao {qualificacao, resumo, por_que_ofertas[], pergunta_util, proximo_passo}
//     Todo valor em reais citado pela IA precisa existir num campo de dinheiro do resumo (validarValoresIA); senão 422.
//     No e-mail, link que não é de edital do resumo é apagado do texto.
// Ritmo: "gerar" até LIMITE_GERAR_POR_MINUTO por minuto e "ia" até LIMITE_IA_POR_MINUTO (contador de _auth.js).
// Subrequisições de um "gerar" (teto de 50 no Cloudflare grátis), contadas uma a uma:
//   login 1 + admins 1 + ritmo por minuto 1 = 3 (já gastas quando gerar começa)
//   base: contratos, editais e preços 1 por UF cada = 3 x UFs; atas/vigentes/PCA = 4 (com ou sem a RPC);
//   vendas 3 (contratos, histórico, contagem de resultados); cadastro até 3 (cache + BrasilAPI + minhareceita)
//   base = 13 + 3 x UFs (10 UFs: 43). Depois, a busca ao vivo do PNCP usa o que sobrar até TETO_SUBREQUISICOES
//   (45, folga de 5): cada chamada à base e ao PNCP passa por um contador; o PNCP para quando ele chega ao teto.
const { cabecalhosPadrao, exigirUsuarioLogado, limitarContaPorMinuto, SUPABASE_URL, SUPABASE_ANON_KEY } = require("./_auth");
const P = require("./prospeccao");
const V = require("./_diagnostico_pncp_vivo");
const { responderComFallback, haProvedorConfigurado } = require("./_ia_provedores");
const A = require("./_analise_cnpj");
const D = require("./_diagnostico_mercado");

const TIMEOUT_MS = 9000;
const TETO_SUBREQUISICOES = 45;
const SUBREQUISICOES_ANTES_DE_GERAR = 3;
const LIMITE_IA_POR_MINUTO = 6;
// Cada "gerar" faz ~16 leituras pesadas no banco: 4 por minuto bastam para o dono e seguram clique repetido.
const LIMITE_GERAR_POR_MINUTO = 4;
const MAX_CORPO = 400000;

const resposta = (headers, statusCode, body) => ({ statusCode, headers: { ...headers, "Cache-Control": "no-store" }, body: JSON.stringify(body) });

async function lerServico(caminho, { chave, fetchImpl = fetch, timeoutMs = TIMEOUT_MS, contar = false } = {}) {
  const r = await fetchImpl(`${SUPABASE_URL}/rest/v1/${caminho}`, {
    headers: { apikey: chave, Authorization: `Bearer ${chave}`, Accept: "application/json", ...(contar ? { Prefer: "count=exact", Range: "0-0" } : {}) },
    signal: globalThis.AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`${caminho.split("?")[0]} HTTP ${r.status}`);
  if (contar) return Number(String(r.headers.get("content-range") || "").split("/")[1]) || 0;
  const corpo = await r.json();
  if (!Array.isArray(corpo)) throw new Error(`${caminho.split("?")[0]} resposta inválida`);
  return corpo;
}

// Trava do dono: login válido -> 2 fatores (aal2 no JWT já validado pelo Supabase) -> admins.role = owner.
async function exigirDono(event, { env = process.env, fetchImpl = fetch, validarSessao = exigirUsuarioLogado } = {}) {
  const sessao = await validarSessao(event);
  if (!sessao.ok) return sessao;
  const jwt = (event.headers?.authorization || event.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
  let aal = null;
  try { aal = JSON.parse(Buffer.from(jwt.split(".")[1] || "", "base64url").toString("utf8")).aal; } catch { aal = null; }
  if (aal !== "aal2") return { ok: false, status: 403, erro: "Página só do dono, com a verificação em 2 etapas. Entre pelo Admin com o código." };
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!chave) return { ok: false, status: 503, erro: "Diagnóstico indisponível: serviço administrativo não configurado." };
  try {
    const admin = await lerServico(`admins?email=eq.${encodeURIComponent(sessao.email || "")}&select=role&limit=1`, { chave, fetchImpl, timeoutMs: 8000 });
    if (admin[0]?.role !== "owner") return { ok: false, status: 403, erro: "Acesso não autorizado." };
  } catch (e) {
    console.warn("diagnostico-mercado: trava", e.message);
    return { ok: false, status: 503, erro: "Não foi possível confirmar o acesso agora. Tente de novo." };
  }
  return { ok: true, userId: sessao.userId, chave };
}

// Só o que a tela usa. Sócios, capital e o retorno bruto da Receita nunca saem desta rota.
const cadastroPublico = (c) => (c ? { nome: c.razao_social || null, nome_fantasia: c.nome_fantasia || null, cnae: c.cnae_principal || null,
  uf: c.uf || null, municipio: c.municipio || null, porte: c.porte || null, situacao: c.situacao || null } : null);

async function cadastroDaEmpresa(cnpj, { chave, fetchImpl }) {
  try {
    const [guardado] = await lerServico(`empresas_cadastro?cnpj=eq.${cnpj}&select=*&limit=1`, { chave, fetchImpl, timeoutMs: 5000 });
    if (guardado) return guardado;
  } catch { /* cache indisponível: tenta a base aberta da Receita */ }
  try { return await A.buscarCadastro(fetchImpl, cnpj, 8000); } catch (e) { console.warn("diagnostico-mercado: Receita", e.message); return null; }
}

// Leituras da base (padrões de URL e índice que serve cada uma: supabase/diagnostico_mercado_indices.sql): contratos,
// editais e preços, uma leitura por UF em paralelo. Sem leitura nacional na base (estourava o tempo e o espelho é
// incompleto, ver _diagnostico_pncp_vivo.js): o tamanho do Brasil vem da contagem da busca do PNCP.
async function porUf(montar, ufs, ler, nome, avisos, limite) {
  const lidas = await Promise.allSettled(ufs.map((uf) => ler(montar([uf]))));
  const cheias = ufs.filter((_, i) => lidas[i].status === "fulfilled" && lidas[i].value.length >= limite);
  if (cheias.length) avisos.push(`${nome}: ${cheias.join(", ")} chegou ao teto de ${limite} linhas por UF; os números contam as mais recentes.`);
  const falhas = ufs.filter((_, i) => lidas[i].status === "rejected");
  if (falhas.length) {
    lidas.filter((l) => l.status === "rejected").forEach((l) => console.warn(`diagnostico-mercado: ${nome}`, l.reason?.message));
    avisos.push(`${nome}: não foi possível ler ${falhas.join(", ")} agora; ${falhas.length === ufs.length ? "a seção sai sem esses dados" : "o resto das UFs entrou"}.`);
  }
  return lidas.flatMap((l) => (l.status === "fulfilled" ? l.value : []));
}
const unir = (chave, ...listas) => [...new Map(listas.flat().map((l, i) => [l[chave] || `sem-chave-${i}`, l])).values()];

// Atas, vigentes e PCA: RPC diagnostico_prospeccao com a sessão do dono (lê a cópia estreita prospeccao_busca, que é
// rápida). Devolve null quando a RPC não existe no banco (SQL ainda não aplicado).
async function rpcProspeccao(q, tipo, ufs, frases, { token, fetchImpl }) {
  const { caminho, corpo } = q.prospeccaoRpc(tipo, ufs, frases);
  const r = await fetchImpl(`${SUPABASE_URL}/rest/v1/${caminho}`, {
    method: "POST", body: JSON.stringify(corpo), signal: globalThis.AbortSignal.timeout(TIMEOUT_MS),
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`diagnostico_prospeccao HTTP ${r.status}`);
  const linhas = await r.json();
  if (!Array.isArray(linhas)) throw new Error("diagnostico_prospeccao resposta inválida");
  return linhas;
}
// Primeiro as atas do foco: a resposta diz se a RPC existe. Com ela, mais 3 chamadas (atas Brasil, vigentes, PCA); sem ela,
// 3 leituras diretas em prospeccao_itens nas UFs (lentas, com aviso) e sem o número de atas do Brasil. Sempre 4 no total.
async function lerProspeccao(q, filtro, frases, { token, fetchImpl, chave, avisos }) {
  const vazio = { atasBr: [], atasFoco: [], vigentes: [], pca: [] };
  const atasFoco = await talvez(rpcProspeccao(q, "ata", filtro.ufs, frases, { token, fetchImpl }), "Atas vigentes", avisos, []);
  const comRpc = (tipo, ufs, nome) => talvez(rpcProspeccao(q, tipo, ufs, frases, { token, fetchImpl }).then((l) => l || []), nome, avisos);
  if (atasFoco !== null) {
    const [atasBr, vigentes, pca] = await Promise.all([comRpc("ata", null, "Atas vigentes (Brasil)"), comRpc("contrato", filtro.ufs, "Contratos vigentes"), comRpc("pca", filtro.ufs, "PCA")]);
    const r = { ...vazio, atasBr, atasFoco, vigentes, pca };
    const cheias = Object.entries(r).filter(([, l]) => l.length >= q.limites.prospeccao).map(([k]) => k);
    if (cheias.length) avisos.push(`Prospecção (${cheias.join(", ")}): chegou ao teto de ${q.limites.prospeccao} linhas; os números contam só essas.`);
    return r;
  }
  avisos.push("Atas, vigentes e PCA saíram pela leitura lenta e sem o número do Brasil: aplique supabase/diagnostico_mercado.sql (função diagnostico_prospeccao).");
  const direto = (montar, nome) => talvez(lerServico(montar(filtro.ufs), { chave, fetchImpl }), nome, avisos);
  const [atas, vigentes, pca] = await Promise.all([direto(q.atas, "Atas vigentes"), direto(q.vigentes, "Contratos vigentes"), direto(q.pca, "PCA")]);
  return { ...vazio, atasFoco: atas, vigentes, pca };
}
async function talvez(promessa, nome, avisos, padrao = []) {
  try { return await promessa; } catch (e) {
    console.warn(`diagnostico-mercado: ${nome}`, e.message);
    avisos.push(`${nome}: não foi possível ler agora; a seção sai sem esses dados.`);
    return padrao;
  }
}

async function gerar(filtro, { chave, fetchImpl: fetchBase, agora = Date.now(), token = "", esperar }) {
  // Todo fetch daqui em diante conta no orçamento (a base primeiro; o PNCP ao vivo usa o que sobrar).
  const orcamento = V.criarOrcamento(TETO_SUBREQUISICOES, SUBREQUISICOES_ANTES_DE_GERAR);
  let gastasBase = 0;
  const fetchImpl = (...a) => { gastasBase += 1; return fetchBase(...a); };
  const q = D.consultas(filtro, agora);
  const ler = (c) => lerServico(c, { chave, fetchImpl });
  const avisos = [];
  // Mesmas frases da tela Prospecção (palavras de cada termo, plural/singular), que a cópia estreita entende.
  const frases = P.validar({ tipo: "ata", palavras: filtro.termos.join(","), dias: 365 }).frases;
  const [ctBase, edBase, { atasBr, atasFoco, vigentes, pca }, precos, vc, vh, vr, cadastro] = await Promise.all([
    porUf(q.contratos, filtro.ufs, ler, "Contratos", avisos, q.limites.contratos),
    porUf(q.editais, filtro.ufs, ler, "Editais abertos", avisos, q.limites.editais),
    lerProspeccao(q, filtro, frases, { token, fetchImpl, chave, avisos }),
    porUf(q.precos, filtro.ufs, ler, "Preços pagos", avisos, q.limites.precos),
    talvez(ler(q.vendasContratos()), "Vendas da empresa", avisos, null),
    lerServico(q.vendasHistorico(), { chave, fetchImpl }).catch(() => []), // tabela da análise por CNPJ: opcional
    lerServico(q.vendasResultados(), { chave, fetchImpl, contar: true }).catch(() => null),
    cadastroDaEmpresa(filtro.cnpj, { chave, fetchImpl }),
  ]);
  for (let i = 0; i < gastasBase; i++) orcamento.gastar();

  const vivo = await V.buscarPncpVivo({ filtro, corte: q.corte, fetchImpl: fetchBase, orcamento, esperar });
  const ct = V.unirComOrigem("numero_controle_pncp", ctBase, vivo.contratos);
  const ed = V.unirComOrigem("chave", edBase, vivo.editais);
  const at = V.unirComOrigem(D.chaveAta, V.unirComOrigem(D.chaveAta, atasBr, atasFoco).linhas, vivo.atas);
  const incompletos = [...vivo.incompletos.contrato].map((k) => k.replace("|", " / "));
  if (incompletos.length) avisos.push(`PNCP ao vivo: ${incompletos.slice(0, 6).join("; ")} têm mais contratos nos ${filtro.meses} meses do que as páginas lidas; o total é piso ("pelo menos").`);
  // Consulta pulada pelo limite ou página que não coube: os totais são piso.
  if (vivo.fora_do_prazo) avisos.push(`PNCP ao vivo: ${vivo.fora_do_prazo} consulta(s) ficaram de fora pelo prazo de ${V.PRAZO_TOTAL_MS / 1000} s; os totais são piso.`);
  const parcial = { contratos: incompletos.length > 0 || vivo.puladas > 0 || vivo.falhas > 0, editais: vivo.incompletos.edital.size > 0 || vivo.puladas > 0 || vivo.falhas > 0 };

  const empresa = vc === null ? null : D.vendasDaEmpresa(vc, vh, vr, agora);
  const { resumo, linhas } = D.montarResumo({ filtro, brutos: { contratos: ct.linhas, editais: ed.linhas, atas: at.linhas, vigentes, pca, precos,
    escopo: { contratos: "ufs", editais: "ufs" }, parcial }, agora, empresa,
    cadastro: cadastro ? { razao_social: cadastro.razao_social, nome_fantasia: cadastro.nome_fantasia, cnpj: filtro.cnpj, uf: cadastro.uf, municipio: cadastro.municipio,
      porte: cadastro.porte, opcao_mei: cadastro.opcao_mei, data_abertura: cadastro.data_abertura, situacao: cadastro.situacao, cnae_principal: cadastro.cnae_principal } : null,
    avisos });
  const o = resumo.origem_ao_vivo;
  resumo.avisos.push(`PNCP ao vivo: ${o.contratos + o.editais + o.atas} linha(s) do diagnóstico vieram direto da busca do PNCP, por faltarem na base `
    + `(contratos ${o.contratos}, editais ${o.editais}, atas ${o.atas}; ${vivo.feitas} consulta(s)${vivo.puladas ? `, ${vivo.puladas} ficaram de fora pelo limite de subrequisições` : ""}${vivo.falhas ? `, ${vivo.falhas} falharam` : ""}).`);
  // Tamanho do Brasil: contagem da busca do PNCP por termo (todos os anos, sem exclusões), sem paginar tudo.
  resumo.pncp_brasil = { contratos_por_termo: vivo.total_brasil, fonte: "Busca do PNCP (pncp.gov.br/api/search), contagem total, todos os anos" };
  resumo.subrequisicoes = orcamento.usadas();
  if (!resumo.cadastro) resumo.cadastro = { cnpj: filtro.cnpj };
  return { resumo, linhas, qualificacao: D.qualificar(resumo) };
}

async function agenteIA(corpo, { responder = responderComFallback } = {}) {
  const modo = String(corpo.modo || "");
  if (!["leitura", "ruido", "email", "qualificacao"].includes(modo)) return { status: 400, body: { erro: "Agente desconhecido." } };
  const R = corpo.resumo;
  if (!R || !Array.isArray(R.ct12) || !Array.isArray(R.termos)) return { status: 400, body: { erro: "Gere o diagnóstico antes de chamar o agente." } };
  if (!haProvedorConfigurado()) return { status: 503, body: { erro: "Nenhum provedor de IA configurado." } };
  const amostra = Array.isArray(corpo.amostra) ? corpo.amostra.map((o) => String(o).slice(0, 220)).slice(0, 40) : [];
  const qualificacao = D.qualificar(R);
  const r = await responder(D.mensagensIA(modo, R, { amostra, contato: String(corpo.contato || "").slice(0, 80), qualificacao }),
    { maxTokens: 1400, orcamentoMs: 40000, corpoExtra: { response_format: { type: "json_object" } } });
  if (!r.ok) return { status: 503, body: { erro: r.erro } };
  const j = D.lerJsonIA(r.texto);
  if (!j) return { status: 502, body: { erro: "A IA respondeu fora do formato. Tente de novo." } };
  if (modo === "ruido") return { status: 200, body: { exclusoes: D.filtrarSugestoesRuido(j.exclusoes, amostra) } };
  const v = D.validarValoresIA(JSON.stringify(j), R);
  if (!v.ok) return { status: 422, body: { erro: `A IA citou valores que não estão no levantamento (${v.invalidos.join(", ")}). Nada foi aproveitado; tente de novo.` } };
  const lista = (x, n) => (Array.isArray(x) ? x.map((s) => String(s).slice(0, 600)).slice(0, n) : []);
  if (modo === "leitura") return { status: 200, body: { headline: String(j.headline || "").slice(0, 200), achados: lista(j.achados, 4), leitura: lista(j.leitura, 3) } };
  if (modo === "email") return { status: 200, body: { assunto: D.limparLinksEmail(String(j.assunto || ""), R).slice(0, 160), texto: D.limparLinksEmail(String(j.texto || ""), R).slice(0, 4000) } };
  return { status: 200, body: { qualificacao, resumo: String(j.resumo || "").slice(0, 600), por_que_ofertas: lista(j.por_que_ofertas, 5),
    pergunta_util: String(j.pergunta_util || "").slice(0, 300), proximo_passo: String(j.proximo_passo || "").slice(0, 300) } };
}

async function tratar(event, deps = {}) {
  const headers = cabecalhosPadrao(event);
  if (event.httpMethod === "OPTIONS") return resposta(headers, 204, {});
  if (event.httpMethod !== "POST") return resposta(headers, 405, { erro: "Método não permitido." });
  const dono = await exigirDono(event, deps);
  if (!dono.ok) return resposta(headers, dono.status, { erro: dono.erro });
  if ((event.body || "").length > MAX_CORPO) return resposta(headers, 413, { erro: "Pedido grande demais." });
  let corpo;
  try { corpo = JSON.parse(event.body || "{}"); } catch { return resposta(headers, 400, { erro: "Pedido inválido." }); }
  const fetchImpl = deps.fetchImpl || fetch;
  try {
    if (corpo.acao === "verificar") return resposta(headers, 200, { ok: true });
    if (corpo.acao === "cadastro") {
      const cnpj = String(corpo.cnpj || "").replace(/\D/g, "");
      if (!D.cnpjValido(cnpj)) return resposta(headers, 400, { erro: "CNPJ inválido." });
      const cadastro = cadastroPublico(await cadastroDaEmpresa(cnpj, { chave: dono.chave, fetchImpl }));
      return resposta(headers, 200, { cadastro, ufs_sugeridas: D.ufsPadrao(cadastro?.uf) });
    }
    if (corpo.acao === "gerar") {
      const ritmo = await (deps.limitar || limitarContaPorMinuto)(dono.userId, "diagnostico-gerar", LIMITE_GERAR_POR_MINUTO);
      if (!ritmo.ok) return resposta(headers, ritmo.status, { erro: ritmo.erro });
      const filtro = D.validarPedido(corpo);
      if (filtro.erro) return resposta(headers, 400, { erro: filtro.erro });
      const token = (event.headers?.authorization || event.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
      return resposta(headers, 200, await gerar(filtro, { chave: dono.chave, fetchImpl, agora: deps.agora, token, esperar: deps.esperar }));
    }
    if (corpo.acao === "ia") {
      const ritmo = await (deps.limitar || limitarContaPorMinuto)(dono.userId, "diagnostico-ia", LIMITE_IA_POR_MINUTO);
      if (!ritmo.ok) return resposta(headers, ritmo.status, { erro: ritmo.erro });
      const r = await agenteIA(corpo, deps);
      return resposta(headers, r.status, r.body);
    }
    return resposta(headers, 400, { erro: "Ação desconhecida." });
  } catch (e) {
    console.error("diagnostico-mercado:", e.message);
    return resposta(headers, 503, { erro: "Não foi possível montar o diagnóstico agora. Tente de novo em instantes." });
  }
}

exports.handler = (event) => tratar(event);
exports.tratar = tratar;
exports.exigirDono = exigirDono;
exports.agenteIA = agenteIA;
exports.gerar = gerar;
