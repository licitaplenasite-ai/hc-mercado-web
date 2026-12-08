// Prospecção (Inteligência de Mercado): PCA/PGC, IRP aberta, ata com saldo para adesão e contrato vencendo,
// lidos da tabela prospeccao_itens (carga diária do robô scripts/coletar_prospeccao.js).
//   GET /api/prospeccao?tipo=pca|irp|ata|contrato&uf=AM,PA&palavras=limpeza,papel&catmat=269941&dias=180
//   uf: uma ou várias siglas separadas por vírgula (07/12: todo filtro de estado aceita vários); vazio ou as 27 = todas.
//   (Authorization: Bearer <sessão>)
// Resposta: { tipo, linhas:[...], limite, truncado, coletadoEm, cobertura: { UF: { concluidaEm, emAndamento, linhas } } | null }.
// Até quatro subrequisições por chamada, todas ao mesmo tempo (três níveis da busca + cobertura; a tela pede uma aba por vez; com palavra
// e várias UFs, três por UF, até 49: ver ufsDaBusca): cabe nos 50 do Cloudflare, e o
// trabalho pesado (varrer PNCP/Compras.gov) já foi feito pelo robô. Lê com o token do PRÓPRIO usuário,
// e a RLS (authenticated) é a barreira (na busca com palavra, a mesma checagem dentro de buscar_prospeccao). Sem
// verificarLimiteDiario: a mesma leitura já é possível direto
// pelo PostgREST com a sessão (mesmo raciocínio de sancoes-cnpj.js).
const { cabecalhosPadrao, exigirUsuarioAprovado } = require("./_auth");

const URL_SB = "https://lsqjamqvmrcyrvowndiu.supabase.co";
const ANON = "sb_publishable_yH695cc52QUKYfFEgV5RwQ_0a8GLIeb";
const LIMITE = 200;
const TIPOS = new Set(["pca", "irp", "ata", "contrato"]);
const DIAS = new Set([30, 90, 180, 365]);
const COLUNAS = "id,tipo,fonte,plataforma,uf,orgao_cnpj,orgao_nome,unidade_nome,municipio,objeto,descricao,catmat,quantidade,valor_unitario,valor_total,data_inicio,data_ref,fornecedor_cnpj,fornecedor_nome,saldo,maximo_adesao,adesoes_usadas,adesoes_em,link,coletado_em";
const UFS = new Set("AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" "));
// Brasília é UTC-3 fixo (mesma conta de contextos-operacao).
const hojeBrasilia = (agora = Date.now(), dias = 0) => new Date(agora - 3 * 36e5 + dias * 864e5).toISOString().slice(0, 10);

// Mesma normalização do robô (coluna busca): minúsculo, sem acento; e só letras/dígitos/espaço, para o
// termo não carregar sintaxe do PostgREST (vírgula, parêntese, ponto, asterisco) para dentro do or=().
const termo = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
// Cada frase vira palavras soltas (em qualquer ordem: "limpeza material" acha "material de limpeza"), sem as palavras
// de ligação e reduzidas a um radical simples de plural/singular: "construção"/"construções" -> "construc",
// "papel"/"papéis" -> "pape", "materiais" -> "materia", "computadores" -> "computador". O ILIKE é por trecho.
const LIGACAO = new Set("a o as os e de da do das dos em no na nos nas para por com um uma ao".split(" "));
function radical(p) {
  if (p.length < 5 || /^\d+$/.test(p)) return p;
  const r = p.replace(/(coes|cao)$/, "c").replace(/(oes|aes|aos|ao)$/, "").replace(/ais$/, "a").replace(/eis$/, "e").replace(/ois$/, "o")
    .replace(/([rzl])es$/, "$1").replace(/s$/, "").replace(/l$/, "");
  return r.length >= 3 ? r : p;
}
const palavrasDaFrase = (frase) => [...new Set(frase.split(" ").filter((w) => w.length >= 2 && !LIGACAO.has(w)).map(radical))].slice(0, 5);

// "AM,PA" -> ["AM", "PA"]. Cada sigla precisa ser uma das 27 (uma inválida recusa o pedido inteiro: o valor vai para o
// filtro do PostgREST). Repetida conta uma vez; vazio ou as 27 = todas ([]). null = inválido.
function validarUfs(bruto) {
  const texto = String(bruto ?? "").trim().toUpperCase();
  if (!texto) return [];
  if (texto.length > 27 * 3) return null;
  const ufs = [...new Set(texto.split(",").map((u) => u.trim()))];
  if (!ufs.every((u) => /^[A-Z]{2}$/.test(u) && UFS.has(u))) return null;
  return ufs.length >= UFS.size ? [] : ufs;
}

function validar(q = {}) {
  const tipo = String(q.tipo || "");
  if (!TIPOS.has(tipo)) return { erro: "Escolha o tipo: pca, irp, ata ou contrato." };
  const ufs = validarUfs(q.uf);
  if (!ufs) return { erro: "UF inválida." };
  const palavras = [...new Set(String(q.palavras || "").slice(0, 300).split(",").map(termo).filter((p) => p.length >= 3))].slice(0, 8);
  const catmat = String(q.catmat || "").trim();
  if (catmat && !/^\d{1,12}$/.test(catmat)) return { erro: "CATMAT/CATSER deve ter só dígitos." };
  const dias = Number(q.dias || 180);
  if (!DIAS.has(dias)) return { erro: "Período: 30, 90, 180 ou 365 dias." };
  const frases = palavras.map(palavrasDaFrase).filter((ws) => ws.length);
  return { tipo, ufs, palavras, frases, catmat: catmat || null, dias };
}

// Janela por data_ref: o que vence/acontece de hoje até hoje+dias. Ata é diferente: para adesão interessa a
// ata ainda vigente por pelo menos 30 dias (carona leva tempo), sem teto.
const janela = (f, agora) => (f.tipo === "ata" ? { de: hojeBrasilia(agora, 30), ate: null } : { de: hojeBrasilia(agora), ate: hojeBrasilia(agora, f.dias) });

// Sem palavras: leitura direta da tabela pelo PostgREST (RLS de sempre; o índice (tipo, data_ref, valor_total) entrega a ordem).
function montarConsulta(f, agora = Date.now(), limite = LIMITE + 1) {
  const p = new URLSearchParams({ select: COLUNAS, tipo: `eq.${f.tipo}`, order: "data_ref.asc,valor_total.desc.nullslast", limit: String(limite) });
  if (f.ufs.length) p.set("uf", f.ufs.length === 1 ? `eq.${f.ufs[0]}` : `in.(${f.ufs.join(",")})`);
  if (f.catmat) p.set("catmat", `eq.${f.catmat}`);
  const { de, ate } = janela(f, agora);
  p.append("data_ref", `gte.${de}`);
  if (ate) p.append("data_ref", `lte.${ate}`);
  return `${URL_SB}/rest/v1/prospeccao_itens?${p}`;
}

// Com palavras, a busca é em três níveis (cada um é uma chamada, na ordem; os de baixo só entram se sobrar lugar):
//   inicio  o nome do item (busca_nome = começo da descrição/objeto) começa com o termo
//   nome    o termo aparece em outro ponto do nome
//   espec   o termo só aparece no resto do texto (especificação): a tela recolhe esse grupo ("papel a4" dentro da ficha da impressora)
// Uma frase casa quando TODAS as palavras dela aparecem (and); frases diferentes somam (or). "inicio" = o nome começa
// pela primeira palavra e tem as demais. Quem monta o LIKE é a função buscar_prospeccao (supabase/prospeccao.sql): v5 por
// causa da RLS (sem índice, UF "Todas" dava 503); v7 filtra na cópia estreita prospeccao_busca (index-only, < 0,5 s frio).
const NIVEIS = ["inicio", "nome", "espec"];
// A função do banco filtra uma UF por chamada (p_uf): com várias, o handler chama uma vez por UF (ufsDaBusca).
function montarBusca(f, agora = Date.now(), nivel = "inicio", limite = LIMITE + 1, uf = f.ufs.length === 1 ? f.ufs[0] : null) {
  const { de, ate } = janela(f, agora);
  return { p_tipo: f.tipo, p_uf: uf, p_catmat: f.catmat, p_de: de, p_ate: ate, p_frases: f.frases, p_nivel: nivel, p_limite: limite };
}

// Busca com palavra em várias UFs: uma chamada por UF e por nível, todas juntas. Até MAX_UFS_POR_CHAMADA: 3 níveis x 5 =
// 15 consultas simultâneas no banco por pedido (eram 3), longe das 50 subrequisições do Cloudflare (login gasta 2 e a
// cobertura 1). shortcut: acima disso é uma chamada só, sem UF, e as UFs não marcadas são descartadas aqui (pode faltar
// resultado: a resposta sai como truncada); trocar por p_ufs text[] na buscar_prospeccao quando o dono puder rodar o SQL.
const MAX_UFS_POR_CHAMADA = 5;
const ufsDaBusca = (f) => (f.ufs.length > 1 && f.ufs.length <= MAX_UFS_POR_CHAMADA ? f.ufs : [f.ufs.length === 1 ? f.ufs[0] : null]);
// Mesma ordem do banco: data_ref crescente, depois valor_total decrescente com nulo por último.
function juntarLotes(lotes, limite) {
  const valor = (l) => (l.valor_total === null || l.valor_total === undefined ? -Infinity : Number(l.valor_total));
  return lotes.flat().sort((a, b) => (a.data_ref < b.data_ref ? -1 : a.data_ref > b.data_ref ? 1 : valor(b) - valor(a))).slice(0, limite);
}

// Cobertura da coleta (o robô grava um resumo por grupo de UFs em dados_robo, chaves prospeccao_cobertura_<grupo>):
// para o tipo pedido, quando cada UF fechou a última coleta completa e se há uma em andamento. A IRP é nacional.
function coberturaDoTipo(blobs, tipo) {
  const porUf = {};
  for (const b of blobs || []) {
    for (const [chave, e] of Object.entries(b?.dado?.etapas || {})) {
      const [uf, t] = chave === "irp" ? ["BR", "irp"] : chave.split(":");
      if (t === tipo && (UFS.has(uf) || uf === "BR")) porUf[uf] = { concluidaEm: e.concluidaEm || null, emAndamento: Boolean(e.emAndamento), linhas: e.linhas ?? null };
    }
  }
  return porUf;
}

// Junta os níveis na ordem (nome antes de especificação) e corta no limite. Os níveis saem JUNTOS (07/12: em fila a busca
// com palavra levava ~2,6 s; cada um é uma função indexada de < 0,5 s). O 1º nível falhou: erro. Um nível de baixo falhou
// ou estourou o tempo: fica o que veio antes dele, marcado como parcial (23/11, busca com muitas palavras).
async function buscarLinhas(niveis, consultar, limite = LIMITE) {
  const lotes = await Promise.allSettled(niveis.map((nivel) => consultar(nivel, limite + 1)));
  if (lotes[0].status === "rejected") throw lotes[0].reason;
  const falhou = lotes.findIndex((l) => l.status === "rejected");
  const linhas = (falhou < 0 ? lotes : lotes.slice(0, falhou)).flatMap((l) => l.value);
  const parcial = falhou >= 0 && linhas.length <= limite;
  return { linhas: linhas.slice(0, limite), truncado: linhas.length > limite || parcial, parcial };
}

exports.handler = async (event) => {
  const headers = { ...cabecalhosPadrao(event), "Cache-Control": "private, max-age=600" };
  const resposta = (status, body) => ({ statusCode: status, headers: status === 200 ? headers : { ...headers, "Cache-Control": "no-store" }, body: JSON.stringify(body) });
  if (event.httpMethod === "OPTIONS") return resposta(204, {});
  if (event.httpMethod !== "GET") return resposta(405, { erro: "Método não permitido." });
  const auth = await exigirUsuarioAprovado(event);
  if (!auth.ok) return resposta(auth.status, { erro: auth.erro });
  const filtro = validar(event.queryStringParameters || {});
  if (filtro.erro) return resposta(400, { erro: filtro.erro });
  try {
    const cabecalhos = { apikey: ANON, Authorization: event.headers?.authorization || event.headers?.Authorization, Accept: "application/json" };
    const pedir = async (nivel, limite, uf) => {
      const r = await (nivel
        ? fetch(`${URL_SB}/rest/v1/rpc/buscar_prospeccao?${new URLSearchParams({ select: COLUNAS })}`, {
          method: "POST", headers: { ...cabecalhos, "Content-Type": "application/json" }, body: JSON.stringify(montarBusca(filtro, Date.now(), nivel, limite, uf)),
          signal: globalThis.AbortSignal.timeout(10000),
        })
        : fetch(montarConsulta(filtro, Date.now(), limite), { headers: cabecalhos, signal: globalThis.AbortSignal.timeout(10000) }));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const lote = await r.json();
      if (!Array.isArray(lote)) throw new Error("resposta inválida");
      return lote;
    };
    // Sem palavras o PostgREST já filtra as UFs (uf=in.(...)). Com palavras: uma chamada por UF, juntadas na ordem do banco.
    let cortado = false; // chamada única sem UF (muitas UFs marcadas) bateu no limite antes do descarte
    const consultar = async (nivel, limite) => {
      let lote;
      if (!nivel) lote = await pedir(null, limite);
      else {
        const lotes = await Promise.all(ufsDaBusca(filtro).map((uf) => pedir(nivel, limite, uf)));
        if (filtro.ufs.length > MAX_UFS_POR_CHAMADA) {
          cortado = cortado || lotes[0].length >= limite;
          lote = lotes[0].filter((l) => filtro.ufs.includes(l.uf));
        } else lote = lotes.length > 1 ? juntarLotes(lotes, limite) : lotes[0];
      }
      return nivel === "espec" ? lote.map((l) => ({ ...l, so_especificacao: true })) : lote;
    };
    // Sem a cobertura a tela ainda funciona (só não explica o vazio por UF): falha aqui não derruba a busca.
    const lerCobertura = () => fetch(`${URL_SB}/rest/v1/dados_robo?select=dado&chave=like.prospeccao_cobertura_*`, { headers: cabecalhos, signal: globalThis.AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null)).then((b) => (Array.isArray(b) ? coberturaDoTipo(b, filtro.tipo) : null)).catch(() => null);
    // Sem palavras é uma consulta só; com palavras, os três níveis. A cobertura vai junto (no máximo 4 subrequisições).
    const buscar = async () => {
      const [achado, cobertura] = await Promise.all([buscarLinhas(filtro.frases.length ? NIVEIS : [null], consultar), lerCobertura()]);
      const coletadoEm = achado.linhas.reduce((m, l) => (l.coletado_em > m ? l.coletado_em : m), "") || null;
      return { parcial: achado.parcial, corpo: { tipo: filtro.tipo, linhas: achado.linhas, limite: LIMITE, truncado: achado.truncado || cortado, coletadoEm, cobertura } };
    };
    // Sem cache no servidor de propósito: a resposta depende do plano de quem chama (RLS eu_posso('prospeccao')),
    // e uma resposta guardada por filtro vazaria o módulo pago ou serviria lista vazia a quem paga.
    return resposta(200, (await buscar()).corpo);
  } catch (e) {
    console.warn("prospeccao:", e.message);
    return resposta(503, { erro: "Não foi possível consultar a prospecção agora. Tente de novo em instantes." });
  }
};
exports.validar = validar;
exports.validarUfs = validarUfs;
exports.ufsDaBusca = ufsDaBusca;
exports.juntarLotes = juntarLotes;
exports.montarConsulta = montarConsulta;
exports.montarBusca = montarBusca;
exports.coberturaDoTipo = coberturaDoTipo;
exports.buscarLinhas = buscarLinhas;
