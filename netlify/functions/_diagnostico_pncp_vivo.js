// Complemento AO VIVO do Diagnóstico de Mercado: a busca do site do PNCP (/api/search, a mesma dos levantamentos da HC em
// _ferramentas/fetch_gen.py e itens_core.py). Por quê: medido em 01/12, só 11 dos 103 contratos da planilha da HC
// (BIOSTEAM, 12 meses) estavam no espelho `contratos`; o buraco é de dado, não de termo.
// Regras: uma UF por chamada (lista de UFs volta vazia), User-Agent de navegador, 8 s por chamada, nova tentativa com
// espera crescente no 429. Cada chamada (e cada nova tentativa) gasta uma subrequisição: quem chama passa o orçamento
// que sobrou depois das leituras da base, e a busca para quando ele acaba (teto de 50 do Cloudflare grátis).
// Ordem de prioridade (o que mais falta primeiro): contratos por UF e termo; contagem nacional de contratos por termo
// (tam_pagina=1, só o total); editais recebendo proposta por UF e termo; atas vigentes por UF e termo; 2ª página dos
// contratos que vieram cheios. Devolve as linhas já no formato das leituras da base, marcadas origem "pncp_ao_vivo".

const PNCP = "https://pncp.gov.br";
// Ver nota em pncp-proxy.js: alguns endpoints do PNCP resetam a conexão sem User-Agent de navegador.
const USER_AGENT_NAVEGADOR = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const TIMEOUT_MS = 8000;
const ESPERAS_429_MS = [600, 1800];
const POR_PAGINA = 100;
const EM_PARALELO = 4;
// Contratos por UF e termo: até 5 páginas (como o fetch_gen.py da HC) enquanto a janela não couber.
const MAX_PAGINAS_CONTRATOS = 5;
const ORIGEM = "pncp_ao_vivo";
// Prazo total da fase ao vivo: chamada que não começou até lá fica de fora (e o total vira piso, "pelo menos").
const PRAZO_TOTAL_MS = 25000;

const digitos = (v) => String(v ?? "").replace(/\D/g, "");
const dia = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function urlBusca({ termo, tipo, status, uf, pagina = 1, tamanho = POR_PAGINA }) {
  const p = new URLSearchParams({ q: termo, tipos_documento: tipo, ordenacao: "-data", pagina: String(pagina), tam_pagina: String(tamanho), status });
  if (uf) p.set("ufs", uf);
  return `${PNCP}/api/search/?${p}`;
}

// Linha da busca -> mesmo formato das leituras da base (contratos / oportunidades_abertas / prospeccao_itens).
const ufDoc = (d) => [d.unidade_subrogada_uf, d.uf].find((u) => /^[A-Z]{2}$/.test(String(u || ""))) || null;
function contratoDaBusca(d) {
  if (!/^\d{14}-2-\d+\/\d{4}$/.test(String(d?.numero_controle_pncp || ""))) return null;
  return { numero_controle_pncp: d.numero_controle_pncp, objeto: String(d.description || d.title || ""), uf: ufDoc(d), cnpj_fornecedor: digitos(d.fornecedor_ni) || null,
    data_assinatura: dia(d.data_assinatura) || dia(d.data_inicio_vigencia), orgao: d.orgao_nome || "", cnpj_orgao: digitos(d.orgao_cnpj) || null,
    municipio: d.unidade_subrogada_municipio_nome || d.municipio_nome || "", fornecedor: d.fornecedor_nome || "", valor: d.valor_global ?? null, origem: ORIGEM };
}
function editalDaBusca(d) {
  if (!/^\d{14}-1-\d+\/\d{4}$/.test(String(d?.numero_controle_pncp || ""))) return null;
  return { chave: d.numero_controle_pncp, numero_controle_pncp: d.numero_controle_pncp, objeto: String(d.description || d.title || ""), uf: ufDoc(d),
    encerramento: dia(d.data_fim_vigencia), fim: d.data_fim_vigencia || null, orgao: d.orgao_nome || "", cnpj_orgao: digitos(d.orgao_cnpj) || null,
    municipio: d.municipio_nome || "", valor: d.valor_total_estimado ?? d.valor_global ?? null, fonte: "PNCP", origem: ORIGEM };
}
function ataDaBusca(d) {
  if (!d?.numero_controle_pncp || !/^\//.test(String(d.item_url || ""))) return null;
  return { id: `ata:${d.numero_controle_pncp}`, uf: ufDoc(d), orgao_cnpj: digitos(d.orgao_cnpj) || null, orgao_nome: d.orgao_nome || "", municipio: d.municipio_nome || "",
    objeto: String(d.description || d.title || ""), descricao: null, quantidade: null, valor_unitario: null, valor_total: d.valor_global ?? null,
    data_ref: dia(d.data_fim_vigencia), fornecedor_cnpj: /^\d{14}$/.test(digitos(d.fornecedor_ni)) ? digitos(d.fornecedor_ni) : null, fornecedor_nome: d.fornecedor_nome || null,
    link: `${PNCP}/app${d.item_url}`, origem: ORIGEM };
}

// Orçamento compartilhado: `restante()` = subrequisições que ainda podem sair. Toda chamada passa por `gastar()`.
function criarOrcamento(teto, usadas) {
  let gastas = usadas;
  return { gastar: () => (gastas < teto ? (gastas += 1, true) : false), restante: () => teto - gastas, usadas: () => gastas };
}

async function buscar(url, { fetchImpl, orcamento, esperar = dormir }) {
  for (let tentativa = 0; ; tentativa++) {
    if (!orcamento.gastar()) return { sem_orcamento: true };
    let r;
    try {
      r = await fetchImpl(url, { headers: { Accept: "application/json", "User-Agent": USER_AGENT_NAVEGADOR }, signal: globalThis.AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) { return { erro: e?.name || "rede" }; }
    if (r.status === 429 && tentativa < ESPERAS_429_MS.length) { await esperar(ESPERAS_429_MS[tentativa]); continue; }
    if (!r.ok) return { erro: `HTTP ${r.status}` };
    try {
      const j = await r.json();
      return { itens: Array.isArray(j?.items) ? j.items : [], total: Number(j?.total) || 0 };
    } catch { return { erro: "resposta inválida" }; }
  }
}

// grupo (cada um roda numa chamada própria da tela, com orçamento próprio): "contratos" (por UF e termo, paginado),
// "editais_atas" (editais recebendo proposta e atas vigentes por UF e termo), "brasil" (contagem nacional por termo de
// contratos e de editais abertos, tam_pagina=1) ou "todos" (os três, numa chamada só: testes e Netlify).
async function buscarPncpVivo({ filtro, corte, fetchImpl, orcamento, esperar, prazoMs = PRAZO_TOTAL_MS, relogio = Date.now, grupo = "todos" }) {
  const limite = relogio() + prazoMs;
  const termos = filtro.termos, ufs = filtro.ufs;
  const tarefas = [];
  const add = (t) => tarefas.push(t);
  const quer = (g) => grupo === "todos" || grupo === g;
  if (quer("contratos")) for (const uf of ufs) for (const termo of termos) add({ tipo: "contrato", status: "todos", uf, termo });
  if (quer("brasil")) for (const termo of termos) add({ tipo: "contrato", status: "todos", uf: null, termo, contagem: true });
  if (quer("editais_atas")) for (const uf of ufs) for (const termo of termos) add({ tipo: "edital", status: "recebendo_proposta", uf, termo });
  if (quer("editais_atas")) for (const uf of ufs) for (const termo of termos) add({ tipo: "ata", status: "vigente", uf, termo });
  if (quer("brasil")) for (const termo of termos) add({ tipo: "edital", status: "recebendo_proposta", uf: null, termo, contagem: true });

  // incompletos: UF|termo cuja janela não coube nas páginas lidas (o número vira piso, "pelo menos").
  const saida = { contratos: [], editais: [], atas: [], total_brasil: {}, total_brasil_editais: {}, por_uf: {}, feitas: 0, falhas: 0, puladas: 0, fora_do_prazo: 0, segunda_pagina: [],
    incompletos: { contrato: new Set(), edital: new Set() } };
  const executar = async (t) => {
    if (relogio() >= limite) { saida.puladas += 1; saida.fora_do_prazo += 1; return; }
    const r = await buscar(urlBusca({ ...t, tamanho: t.contagem ? 1 : POR_PAGINA }), { fetchImpl, orcamento, esperar });
    if (r.sem_orcamento) { saida.puladas += 1; return; }
    if (r.erro) { saida.falhas += 1; console.warn(`diagnostico-mercado: PNCP ao vivo ${t.tipo}/${t.uf || "BR"}: ${r.erro}`); return; }
    saida.feitas += 1;
    if (t.contagem) { (t.tipo === "edital" ? saida.total_brasil_editais : saida.total_brasil)[t.termo] = r.total; return; }
    const chave = `${t.uf}|${t.termo}`;
    if (t.tipo === "contrato") {
      saida.por_uf[chave] = r.total;
      const linhas = r.itens.map(contratoDaBusca).filter((c) => c && (!c.data_assinatura || c.data_assinatura >= corte));
      saida.contratos.push(...linhas);
      // Ordem -data: página cheia sem nenhum contrato fora da janela = ainda há contratos dos 12 meses depois dela.
      const completo = r.itens.length < POR_PAGINA || r.itens.some((d) => { const c = contratoDaBusca(d); return c?.data_assinatura && c.data_assinatura < corte; });
      if (completo) saida.incompletos.contrato.delete(chave); else saida.incompletos.contrato.add(chave);
      if (!completo && (t.pagina || 1) < MAX_PAGINAS_CONTRATOS) saida.segunda_pagina.push({ ...t, pagina: (t.pagina || 1) + 1 });
    } else if (t.tipo === "edital") {
      saida.editais.push(...r.itens.map(editalDaBusca).filter(Boolean));
      if (r.itens.length >= POR_PAGINA) saida.incompletos.edital.add(chave);
    } else saida.atas.push(...r.itens.map(ataDaBusca).filter(Boolean));
  };
  // Lotes de EM_PARALELO; sem orçamento, a tarefa vira "pulada" sem chamada nenhuma (gastar() é síncrono).
  const rodar = async (lista) => {
    for (let i = 0; i < lista.length; i += EM_PARALELO) await Promise.all(lista.slice(i, i + EM_PARALELO).map(executar));
  };
  await rodar(tarefas);
  // Páginas seguintes, em rodadas, enquanto houver janela por cobrir, orçamento e prazo.
  while (saida.segunda_pagina.length) { const lote = saida.segunda_pagina.splice(0); await rodar(lote); }
  return saida;
}

// Junta base + ao vivo sem repetir (a linha da base fica; a do PNCP só entra se faltava). Marca a origem de cada uma.
// chave: nome do campo ou função (atas: cnpj/ano/seq do link do PNCP, ver chaveAta em _diagnostico_mercado.js).
function unirComOrigem(chave, base, vivo) {
  const m = new Map();
  const k = typeof chave === "function" ? chave : (l) => l[chave];
  for (const l of base || []) m.set(k(l) || `base-${m.size}`, { ...l, origem: l.origem || "base" });
  let novas = 0;
  for (const l of vivo || []) { const c = k(l); if (c && !m.has(c)) { m.set(c, l); novas += 1; } }
  return { linhas: [...m.values()], novas };
}

module.exports = { PRAZO_TOTAL_MS, buscarPncpVivo, criarOrcamento, unirComOrigem, urlBusca, contratoDaBusca, editalDaBusca, ataDaBusca, USER_AGENT_NAVEGADOR, ORIGEM };
