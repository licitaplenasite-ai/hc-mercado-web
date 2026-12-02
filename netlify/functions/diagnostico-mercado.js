// Diagnóstico de Mercado (diagnostico.html): ferramenta PESSOAL do dono, não é vendida e não aparece no menu do cliente.
// Só passa admin com role=owner E sessão com 2 fatores (aal2): mesma trava de admin-excluir-cliente.js. Sem chave de
// serviço a rota fica fechada (503): ela lê as tabelas grandes com a chave de serviço (a RLS desligaria o trigram).
// Sem autenticação servidor a servidor: só a sessão do dono (o Radar pode chamar depois, com outra trava, se decidido).
//
// POST /api/diagnostico-mercado   (Authorization: Bearer <sessão do dono>)   — contrato estável, não mudar sem avisar:
//   {acao:"verificar"}                         -> {ok:true}
//   {acao:"cadastro", cnpj}                    -> {cadastro:{nome, nome_fantasia, cnae{codigo,descricao}, uf, municipio, porte, situacao}|null,
//                                                  ufs_sugeridas:[UF]}   (só esses campos: sem sócios nem o retorno bruto da Receita)
//   {acao:"gerar", etapa, cnpj, uf?, termos, exclusoes?, ufs?, meses?, ramo?}
//        termos/exclusoes: "termo1|termo2" (texto); ufs: ["AM","PA"] (sem ufs: uf da empresa + vizinhas); meses: 6|12|24 (padrão 12)
//        etapa: "base" | "base_brasil" | "pncp_contratos" | "pncp_editais_atas" | "pncp_brasil" -> {etapa, parte}
//               (uma chamada por etapa, cada uma com até 45 subrequisições; a tela chama em sequência)
//               "montar" + partes:{<etapa>: parte} -> {resumo, linhas, qualificacao}   (sem etapa: tudo numa chamada)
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
// "montar" recebe as partes das etapas (linhas já filtradas pelos termos e com texto cortado).
const MAX_CORPO_MONTAR = 2000000;
// Etapas seguintes à base (5 chamadas por diagnóstico) contam num ritmo próprio, mais largo.
const LIMITE_ETAPAS_POR_MINUTO = 30;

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

// ---------- Etapas do "gerar" ----------
// O teto real é de 50 subrequisições POR CHAMADA (Cloudflare grátis). Medido em 01/12 (BIOSTEAM, 4 UFs): numa chamada só,
// 70 consultas ao PNCP ficaram de fora. Por isso a tela chama uma etapa por vez, cada uma com orçamento próprio (45),
// e no fim manda as partes para "montar" (que não lê nada de fora). Cada etapa devolve só as linhas que casam com os
// termos e não caem nas exclusões, com o texto cortado, para o "montar" receber pouco.
const ETAPAS = ["base", "base_brasil", "pncp_contratos", "pncp_editais_atas", "pncp_brasil"];
const MAX_TEXTO = 500;
const MAX_LINHAS_PARTE = 3000;

function contexto(filtro, { chave, fetchImpl: fetchBase, agora = Date.now(), token = "", esperar }) {
  const orcamento = V.criarOrcamento(TETO_SUBREQUISICOES, SUBREQUISICOES_ANTES_DE_GERAR);
  // Toda chamada à base passa pelo mesmo orçamento da etapa.
  const fetchImpl = (...a) => { orcamento.gastar(); return fetchBase(...a); };
  return { orcamento, fetchImpl, fetchBase, chave, agora, token, esperar, q: D.consultas(filtro, agora), avisos: [] };
}
const textoCurto = (v) => (typeof v === "string" ? v.slice(0, MAX_TEXTO) : v);
function enxugar(filtro, lista, campos) {
  const cat = D.classificador(filtro);
  return (Array.isArray(lista) ? lista : []).slice(0, MAX_LINHAS_PARTE).filter((l) => l && cat(campos.map((c) => l[c] || "").join(" ")))
    .map((l) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, textoCurto(v)])));
}

async function etapaBase(filtro, c) {
  const { q, chave, fetchImpl, avisos, token } = c;
  const ler = (u) => lerServico(u, { chave, fetchImpl });
  // Mesmas frases da tela Prospecção (palavras de cada termo, plural/singular), que a cópia estreita entende.
  const frases = P.validar({ tipo: "ata", palavras: filtro.termos.join(","), dias: 365 }).frases;
  const [contratos, editais, pr, precos, vc, vh, vr, cadastro] = await Promise.all([
    porUf(q.contratos, filtro.ufs, ler, "Contratos", avisos, q.limites.contratos),
    porUf(q.editais, filtro.ufs, ler, "Editais abertos", avisos, q.limites.editais),
    lerProspeccao(q, filtro, frases, { token, fetchImpl, chave, avisos }),
    porUf(q.precos, filtro.ufs, ler, "Preços pagos", avisos, q.limites.precos),
    talvez(ler(q.vendasContratos()), "Vendas da empresa", avisos, null),
    lerServico(q.vendasHistorico(), { chave, fetchImpl }).catch(() => []), // tabela da análise por CNPJ: opcional
    lerServico(q.vendasResultados(), { chave, fetchImpl, contar: true }).catch(() => null),
    cadastroDaEmpresa(filtro.cnpj, { chave, fetchImpl }),
  ]);
  const ap = ["objeto", "descricao"];
  return {
    contratos: enxugar(filtro, contratos, ["objeto"]), editais: enxugar(filtro, editais, ["objeto"]), precos: enxugar(filtro, precos, ["descricao_item"]),
    atasBr: enxugar(filtro, pr.atasBr, ap), atasFoco: enxugar(filtro, pr.atasFoco, ap), vigentes: enxugar(filtro, pr.vigentes, ap), pca: enxugar(filtro, pr.pca, ap),
    empresa: vc === null ? null : D.vendasDaEmpresa(vc, vh, vr, c.agora),
    cadastro: cadastro ? { razao_social: cadastro.razao_social, nome_fantasia: cadastro.nome_fantasia, cnpj: filtro.cnpj, uf: cadastro.uf, municipio: cadastro.municipio,
      porte: cadastro.porte, opcao_mei: cadastro.opcao_mei, data_abertura: cadastro.data_abertura, situacao: cadastro.situacao, cnae_principal: cadastro.cnae_principal } : null,
  };
}

// Editais abertos nas UFs fora do foco (uma leitura por UF, teto pequeno): devolve o número do Brasil, como antes.
async function etapaBaseBrasil(filtro, c) {
  const outras = D.UFS.filter((u) => !filtro.ufs.includes(u));
  const lidas = await Promise.allSettled(outras.map((uf) => lerServico(c.q.editaisBrasil(uf), { chave: c.chave, fetchImpl: c.fetchImpl })));
  const falhas = outras.filter((_, i) => lidas[i].status === "rejected");
  if (falhas.length) c.avisos.push(`Editais do Brasil: não foi possível ler ${falhas.join(", ")} agora; o número do Brasil fica sem essas UFs.`);
  const cheias = outras.filter((_, i) => lidas[i].status === "fulfilled" && lidas[i].value.length >= c.q.limites.editaisBrasilPorUf);
  if (cheias.length) c.avisos.push(`Editais do Brasil: ${cheias.join(", ")} chegou ao teto de ${c.q.limites.editaisBrasilPorUf} por UF; o número do Brasil é piso.`);
  return { editais: enxugar(filtro, lidas.flatMap((l) => (l.status === "fulfilled" ? l.value : [])), ["objeto"]), completo: !falhas.length, cheias: cheias.length > 0 };
}

async function etapaPncp(grupo, filtro, c) {
  const vivo = await V.buscarPncpVivo({ filtro, corte: c.q.corte, fetchImpl: c.fetchBase, orcamento: c.orcamento, esperar: c.esperar, grupo });
  return { ...vivo, contratos: enxugar(filtro, vivo.contratos, ["objeto"]), editais: enxugar(filtro, vivo.editais, ["objeto"]), atas: enxugar(filtro, vivo.atas, ["objeto"]),
    segunda_pagina: undefined, incompletos: { contrato: [...vivo.incompletos.contrato], edital: [...vivo.incompletos.edital] } };
}

async function rodarEtapa(etapa, filtro, deps) {
  const c = contexto(filtro, deps);
  const parte = etapa === "base" ? await etapaBase(filtro, c)
    : etapa === "base_brasil" ? await etapaBaseBrasil(filtro, c)
      : await etapaPncp({ pncp_contratos: "contratos", pncp_editais_atas: "editais_atas", pncp_brasil: "brasil" }[etapa], filtro, c);
  return { etapa, parte: { ...parte, avisos: c.avisos, subrequisicoes: c.orcamento.usadas() } };
}

// Junta as partes (o que veio da base fica; o PNCP ao vivo só completa) e monta o resumo. Não lê nada de fora.
// Parte que faltar (etapa que falhou na tela) vira aviso e deixa os totais como piso.
function montar(filtro, partes = {}, agora = Date.now()) {
  const lista = (v) => (Array.isArray(v) ? v.slice(0, MAX_LINHAS_PARTE) : []);
  const base = partes.base || {}, bb = partes.base_brasil, pc = partes.pncp_contratos, pe = partes.pncp_editais_atas, pb = partes.pncp_brasil;
  const avisos = [...ETAPAS.flatMap((e) => lista(partes[e]?.avisos).map(String))];
  const faltando = ETAPAS.filter((e) => !partes[e]);
  if (faltando.length) avisos.push(`Etapa(s) que não rodaram: ${faltando.join(", ")}; os números dessas partes ficam de fora (são piso).`);
  const ct = V.unirComOrigem("numero_controle_pncp", lista(base.contratos), lista(pc?.contratos));
  const ed = V.unirComOrigem("chave", [...lista(base.editais), ...lista(bb?.editais)], lista(pe?.editais));
  const at = V.unirComOrigem(D.chaveAta, V.unirComOrigem(D.chaveAta, lista(base.atasBr), lista(base.atasFoco)).linhas, lista(pe?.atas));
  const vivos = [pc, pe, pb].filter(Boolean);
  const soma = (k) => vivos.reduce((s, v) => s + (Number(v[k]) || 0), 0);
  const incompletosCt = lista(pc?.incompletos?.contrato).map((k) => String(k).replace("|", " / "));
  if (incompletosCt.length) avisos.push(`PNCP ao vivo: ${incompletosCt.slice(0, 6).join("; ")} têm mais contratos nos ${filtro.meses} meses do que as páginas lidas; o total é piso ("pelo menos").`);
  if (soma("fora_do_prazo")) avisos.push(`PNCP ao vivo: ${soma("fora_do_prazo")} consulta(s) ficaram de fora pelo prazo de ${V.PRAZO_TOTAL_MS / 1000} s; os totais são piso.`);
  const faltouCt = !pc || Number(pc.puladas) > 0 || Number(pc.falhas) > 0;
  const faltouEd = !pe || Number(pe.puladas) > 0 || Number(pe.falhas) > 0 || !bb || !bb.completo || bb.cheias;
  const parcial = { contratos: incompletosCt.length > 0 || faltouCt, editais: lista(pe?.incompletos?.edital).length > 0 || faltouEd };
  const { resumo, linhas } = D.montarResumo({ filtro, agora, empresa: base.empresa || null, cadastro: base.cadastro || null, avisos,
    brutos: { contratos: ct.linhas, editais: ed.linhas, atas: at.linhas, vigentes: lista(base.vigentes), pca: lista(base.pca), precos: lista(base.precos),
      escopo: { contratos: "ufs", editais: bb?.completo ? "brasil" : "ufs" }, parcial } });
  const o = resumo.origem_ao_vivo;
  resumo.avisos.push(`PNCP ao vivo: ${o.contratos + o.editais + o.atas} linha(s) do diagnóstico vieram direto da busca do PNCP, por faltarem na base `
    + `(contratos ${o.contratos}, editais ${o.editais}, atas ${o.atas}; ${soma("feitas")} consulta(s)${soma("puladas") ? `, ${soma("puladas")} ficaram de fora pelo limite de subrequisições` : ""}${soma("falhas") ? `, ${soma("falhas")} falharam` : ""}).`);
  // Tamanho do Brasil: contagem da busca do PNCP por termo (todos os anos, sem exclusões), sem paginar tudo.
  resumo.pncp_brasil = { contratos_por_termo: pb?.total_brasil || {}, editais_abertos_por_termo: pb?.total_brasil_editais || {},
    fonte: "Busca do PNCP (pncp.gov.br/api/search), contagem total; contratos de todos os anos, editais recebendo proposta" };
  resumo.subrequisicoes = Object.fromEntries(ETAPAS.filter((e) => partes[e]).map((e) => [e, Number(partes[e].subrequisicoes) || 0]));
  if (!resumo.cadastro) resumo.cadastro = { cnpj: filtro.cnpj };
  return { resumo, linhas, qualificacao: D.qualificar(resumo) };
}

// Tudo numa chamada (Netlify e testes; no Cloudflare passa de 50 subrequisições: a tela usa as etapas).
async function gerar(filtro, deps) {
  const partes = {};
  for (const etapa of ETAPAS) partes[etapa] = (await rodarEtapa(etapa, filtro, deps)).parte;
  return montar(filtro, partes, deps.agora);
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
  if ((event.body || "").length > MAX_CORPO_MONTAR) return resposta(headers, 413, { erro: "Pedido grande demais." });
  let corpo;
  try { corpo = JSON.parse(event.body || "{}"); } catch { return resposta(headers, 400, { erro: "Pedido inválido." }); }
  if (!(corpo.acao === "gerar" && corpo.etapa === "montar") && (event.body || "").length > MAX_CORPO) return resposta(headers, 413, { erro: "Pedido grande demais." });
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
      const etapa = corpo.etapa === undefined ? null : String(corpo.etapa);
      if (etapa !== null && etapa !== "montar" && !ETAPAS.includes(etapa)) return resposta(headers, 400, { erro: "Etapa desconhecida." });
      // A base (e o "tudo numa chamada") contam no ritmo do gerar; as demais etapas, num ritmo próprio.
      const [nomeRitmo, limiteRitmo] = etapa === null || etapa === "base" ? ["diagnostico-gerar", LIMITE_GERAR_POR_MINUTO] : ["diagnostico-etapa", LIMITE_ETAPAS_POR_MINUTO];
      const ritmo = await (deps.limitar || limitarContaPorMinuto)(dono.userId, nomeRitmo, limiteRitmo);
      if (!ritmo.ok) return resposta(headers, ritmo.status, { erro: ritmo.erro });
      const filtro = D.validarPedido(corpo);
      if (filtro.erro) return resposta(headers, 400, { erro: filtro.erro });
      if (etapa === "montar") {
        if (!corpo.partes || typeof corpo.partes !== "object" || !corpo.partes.base) return resposta(headers, 400, { erro: "Faltou a etapa base." });
        return resposta(headers, 200, montar(filtro, corpo.partes, deps.agora));
      }
      const token = (event.headers?.authorization || event.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
      const ctx = { chave: dono.chave, fetchImpl, agora: deps.agora, token, esperar: deps.esperar };
      return resposta(headers, 200, etapa === null ? await gerar(filtro, ctx) : await rodarEtapa(etapa, filtro, ctx));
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
exports.montar = montar;
exports.rodarEtapa = rodarEtapa;
exports.ETAPAS = ETAPAS;
