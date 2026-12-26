// Helper compartilhado pra falar com o Supabase a partir dos robôs Node
// (scripts/atualizar_dados.js e scripts/migrar_dados_supabase.js).
//
// Usa SUPABASE_SERVICE_ROLE_KEY (segredo, só existe no ambiente do GitHub
// Actions / execução local do robô — nunca no navegador) porque as tabelas
// "contratos" e "mercado_atas" têm RLS restringindo escrita, e a service_role
// key ignora RLS. Ver supabase/schema_dados_mercado.sql.

const SUPABASE_URL = "https://lsqjamqvmrcyrvowndiu.supabase.co";

function chaveServico() {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) {
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY não configurada. Defina essa variável de ambiente " +
      "(no GitHub Actions: Settings > Secrets and variables > Actions > New repository secret) " +
      "com a Service Role Key do projeto no Supabase (Project Settings > API)."
    );
  }
  return k;
}

async function restFetch(caminho, opcoes = {}) {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/${caminho}`, {
    ...opcoes,
    signal: opcoes.signal ? globalThis.AbortSignal.any([opcoes.signal, globalThis.AbortSignal.timeout(30000)]) : globalThis.AbortSignal.timeout(30000),
    headers: {
      apikey: chaveServico(),
      Authorization: `Bearer ${chaveServico()}`,
      "Content-Type": "application/json",
      ...(opcoes.headers || {}),
    },
  });
  if (!resp.ok) {
    const texto = await resp.text().catch(() => "");
    throw new Error(`Supabase REST ${caminho} -> HTTP ${resp.status}: ${texto.slice(0, 500)}`);
  }
  return resp;
}

// Upsert em lotes (o Postgrest aceita um array grande de uma vez, mas manter lotes
// menores evita estourar timeout/tamanho de requisição em tabelas grandes).
// Mesma chave duas vezes no mesmo upsert: o Postgres recusa o lote inteiro (21000, "cannot affect row a second
// time"). Fica a última versão de cada chave (visto nos diários municipais, aviso relistado, 26/12/2026).
function semChaveRepetida(linhas, chaveConflito) {
  const campos = String(chaveConflito).split(",").map((c) => c.trim());
  const porChave = new Map(linhas.map((l) => [JSON.stringify(campos.map((c) => l[c])), l]));
  return porChave.size === linhas.length ? linhas : [...porChave.values()];
}

async function upsertEmLotes(tabela, linhasBrutas, chaveConflito, tamanhoLote = 500) {
  const linhas = semChaveRepetida(linhasBrutas, chaveConflito);
  let enviadas = 0;
  for (let i = 0; i < linhas.length; i += tamanhoLote) {
    enviadas += await enviarLote(tabela, linhas.slice(i, i + tamanhoLote), chaveConflito);
  }
  return enviadas;
}

// 20-22/11: lotes de 500 em "contratos" (índice GIN trigram em objeto) e em
// "comprasgov_resultados" estouravam o statement timeout do banco (57014) e derrubavam o
// robô inteiro. Upsert é idempotente: em timeout, divide o lote ao meio e reenvia, até
// LOTE_MINIMO linhas — abaixo disso o problema não é tamanho de lote e o erro sobe.
const LOTE_MINIMO = 25;
function ehTimeout(e) {
  return (e && e.name === "TimeoutError") || /57014|statement timeout/.test(String(e && e.message));
}
// 11-14/12: com o banco sob carga, até lotes de 25 estouravam o timeout de vez em quando (pico de escrita
// no índice GIN trigram) e derrubavam atualizar-dados, carga retroativa e fontes extras; o mesmo lote passava
// segundos depois. No lote mínimo, espera e tenta de novo (base x 1, 3, 6) antes de deixar o erro subir.
const MULTIPLICADORES_ESPERA = [1, 3, 6];
async function enviarLote(tabela, lote, chaveConflito, tentativa = 0) {
  try {
    await restFetch(`${tabela}?on_conflict=${chaveConflito}`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(lote),
    });
    return lote.length;
  } catch (e) {
    if (!ehTimeout(e)) throw e;
    if (lote.length <= LOTE_MINIMO) {
      if (tentativa >= MULTIPLICADORES_ESPERA.length) throw e;
      const esperaMs = parseInt(process.env.ESPERA_TIMEOUT_LOTE_MS || "10000", 10) * MULTIPLICADORES_ESPERA[tentativa];
      console.warn(`[supabase] ${tabela}: timeout no lote mínimo de ${lote.length}; nova tentativa em ${Math.round(esperaMs / 1000)} s.`);
      await new Promise((r) => setTimeout(r, esperaMs));
      return enviarLote(tabela, lote, chaveConflito, tentativa + 1);
    }
    const meio = Math.ceil(lote.length / 2);
    console.warn(`[supabase] ${tabela}: timeout num lote de ${lote.length}; reenviando em 2 lotes de até ${meio}.`);
    return (await enviarLote(tabela, lote.slice(0, meio), chaveConflito)) + (await enviarLote(tabela, lote.slice(meio), chaveConflito));
  }
}

// Baixa todas as linhas de uma tabela em páginas (Postgrest limita a 1000 linhas
// por padrão). Usado pra reconstruir o array completo que o algoritmo incremental
// do robô espera (antes ele lia isso de um arquivo local comitado no git).
// Com `chave` (a primary key), pagina por chave (`chave > última`, pelo índice da PK) em vez
// de offset: em 24/11 o offset sobre contratos (~165 mil linhas com dado jsonb) fazia cada
// página reler e descartar todas as anteriores e estourou o statement timeout (57014).
// Página que ainda assim estoura é pedida de novo pela metade, até LOTE_MINIMO.
async function baixarTodasAsLinhas(tabela, selecao = "*", chave = null) {
  const linhas = [];
  const tamanhoPagina = 1000;
  if (!chave) {
    let inicio = 0;
    for (;;) {
      const resp = await restFetch(`${tabela}?select=${encodeURIComponent(selecao)}`, {
        headers: { Range: `${inicio}-${inicio + tamanhoPagina - 1}` },
      });
      const pagina = await resp.json();
      linhas.push(...pagina);
      if (pagina.length < tamanhoPagina) break;
      inicio += tamanhoPagina;
    }
    return linhas;
  }
  const colunas = selecao === "*" || selecao.split(",").includes(chave) ? selecao : `${selecao},${chave}`;
  let ultima = null;
  let limite = tamanhoPagina;
  for (;;) {
    let caminho = `${tabela}?select=${encodeURIComponent(colunas)}&order=${encodeURIComponent(chave)}.asc&limit=${limite}`;
    if (ultima !== null) caminho += `&${encodeURIComponent(chave)}=gt.${encodeURIComponent(ultima)}`;
    let pagina;
    try {
      pagina = await (await restFetch(caminho)).json();
    } catch (e) {
      if (limite <= LOTE_MINIMO || !ehTimeout(e)) throw e;
      limite = Math.ceil(limite / 2);
      console.warn(`[supabase] ${tabela}: timeout lendo uma página; repetindo com ${limite} linhas.`);
      continue;
    }
    linhas.push(...pagina);
    if (pagina.length < limite) break;
    ultima = pagina[pagina.length - 1][chave];
  }
  return linhas;
}

// Só as `maximo` linhas mais recentes por colunaData. Pagina por chave composta (colunaData, chave)
// sem OFFSET, com colunaData não nula e ordem desc: assim o índice simples em colunaData serve por
// varredura reversa (DESC NULLS LAST forçava ordenar a tabela a cada página). As linhas sem data
// vêm depois, numa passada separada por chave, só se o teto ainda não foi atingido. Com a carga
// retroativa a tabela contratos passa de milhões de linhas e baixá-la inteira estourava o robô.
async function baixarMaisRecentes(tabela, selecao, colunaData, chave, maximo) {
  const linhas = [];
  const colunas = encodeURIComponent(`${selecao},${colunaData},${chave}`);
  const passadas = [
    { filtro: `&${colunaData}=not.is.null`, ordem: `${colunaData}.desc,${chave}.desc`,
      // O "lte" vira limite do índice; sem ele o OR era só filtro e cada página relia tudo o que é mais novo
      // (48 s por página no Supabase em 10/12, o robô morria em timeout desde 06/12).
      depois: (u) => `&${colunaData}=lte.${encodeURIComponent(u[colunaData])}&or=${encodeURIComponent(`(${colunaData}.lt."${u[colunaData]}",and(${colunaData}.eq."${u[colunaData]}",${chave}.lt."${u[chave]}"))`)}` },
    { filtro: `&${colunaData}=is.null`, ordem: `${chave}.desc`, depois: (u) => `&${chave}=lt.${encodeURIComponent(u[chave])}` },
  ];
  for (const passada of passadas) {
    let limite = 1000;
    let ultima = null;
    while (linhas.length < maximo) {
      const qtd = Math.min(limite, maximo - linhas.length);
      const caminho = `${tabela}?select=${colunas}${passada.filtro}&order=${passada.ordem}&limit=${qtd}${ultima ? passada.depois(ultima) : ""}`;
      let pagina;
      try {
        pagina = await (await restFetch(caminho)).json();
      } catch (e) {
        if (limite <= LOTE_MINIMO || !ehTimeout(e)) throw e;
        limite = Math.ceil(limite / 2);
        console.warn(`[supabase] ${tabela}: timeout lendo uma página; repetindo com ${limite} linhas.`);
        continue;
      }
      linhas.push(...pagina);
      if (pagina.length < qtd) break;
      ultima = pagina[pagina.length - 1];
    }
  }
  return linhas;
}

// Contagem pelo planejador (count=estimated): barata em tabela grande, sem varrer as linhas.
async function contarLinhasEstimado(tabela) {
  const resp = await restFetch(`${tabela}?select=*&limit=1`, { method: "HEAD", headers: { Prefer: "count=estimated" } });
  const total = Number(String(resp.headers.get("content-range") || "").split("/")[1]);
  if (!Number.isFinite(total)) throw new Error(`Contagem de ${tabela} sem content-range.`);
  return total;
}

// Remove da tabela tudo que ficou mais velho que a data de corte (mesma lógica
// de retenção de 730 dias que o robô já aplicava no JSON local).
async function removerMaisAntigosQue(tabela, colunaData, dataLimiteIso) {
  await restFetch(`${tabela}?${colunaData}=lt.${dataLimiteIso}`, { method: "DELETE" });
}


// Helpers genericos "chave -> blob json" pra arquivos pequenos que antes eram
// commitados direto no git (convenios.json, sistema_s_am.json, editais_vistos.json).
// Guarda tudo na tabela public.dados_robo (chave text primary key, dado jsonb).
// Isso evita que o robo precise commitar/dar push no repositorio a cada execucao —
// e cada commit desses disparava uma publicacao completa do site no Netlify.
async function buscarBlob(tabela, chave) {
  const resp = await restFetch(`${tabela}?chave=eq.${encodeURIComponent(chave)}&select=dado`);
  const linhas = await resp.json();
  return linhas.length > 0 ? linhas[0].dado : null;
}

async function salvarBlob(tabela, chave, dado) {
  await restFetch(`${tabela}?on_conflict=chave`, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ chave, dado, atualizado_em: new Date().toISOString() }]),
  });
}

module.exports = { restFetch, upsertEmLotes, semChaveRepetida, baixarTodasAsLinhas, baixarMaisRecentes, contarLinhasEstimado, removerMaisAntigosQue, chaveServico, buscarBlob, salvarBlob };
