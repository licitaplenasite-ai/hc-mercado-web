// Confere o dicionário termos-mercado.js contra objetos reais de licitação: para cada tema, quantos objetos cada
// termo acha (frase exata, como a busca do painel) e as frases de 2 a 4 palavras mais frequentes nesses objetos,
// para achar termo que os órgãos usam e o dicionário ainda não tem.
// Uso: node scripts/termos_mercado_ngramas.js [arquivo.json ...]
// Sem argumento, lê os JSON versionados em data/ (convênios, Sistema S, mercado). Não chama rede nem Supabase.
// shortcut: amostra pequena (~1.800 objetos, muito convênio); para cobertura real, exportar oportunidades_abertas
// do Supabase para um .json e passar o caminho aqui.
const fs = require("node:fs");
const path = require("node:path");
const T = require("../termos-mercado.js");

const PADRAO = ["convenios.json", "sistema_s_am.json", "mercado_meta.json"].map((f) => path.join(__dirname, "..", "data", f));
const LIGACAO = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "para", "em", "com", "no", "na", "ao", "aos", "as", "os"]);
const igual = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function objetosDe(no, saida = []) {
  if (Array.isArray(no)) for (const x of no) objetosDe(x, saida);
  else if (no && typeof no === "object") for (const [k, v] of Object.entries(no)) {
    if (k === "objeto" && typeof v === "string") saida.push(v);
    else objetosDe(v, saida);
  }
  return saida;
}

// Frases de n palavras que não começam nem terminam em palavra de ligação, contadas uma vez por objeto.
function contarNgramas(textos, min = 2, max = 4) {
  const conta = new Map();
  for (const t of textos) {
    const p = igual(t).split(" ").filter(Boolean), vistos = new Set();
    for (let n = min; n <= max; n++) for (let i = 0; i + n <= p.length; i++) {
      const g = p.slice(i, i + n);
      if (LIGACAO.has(g[0]) || LIGACAO.has(g[n - 1]) || g.some((x) => /^\d+$/.test(x))) continue;
      vistos.add(g.join(" "));
    }
    for (const g of vistos) conta.set(g, (conta.get(g) || 0) + 1);
  }
  return [...conta].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function relatorio(objetos) {
  const linhas = [`${objetos.length} objetos lidos.`];
  const norm = objetos.map(igual);
  for (const tema of T.TEMAS) {
    const chaves = [...tema.gatilhos, ...tema.termos].map(igual);
    const doTema = objetos.filter((_, i) => chaves.some((c) => ` ${norm[i]} `.includes(` ${c} `)));
    if (!doTema.length) continue;
    const acertos = tema.termos.map((t) => `${t} (${norm.filter((o) => o.includes(igual(t))).length})`).join(", ");
    const frases = contarNgramas(doTema).filter(([, n]) => n >= 2).slice(0, 8).map(([g, n]) => `${g} (${n})`).join(", ");
    linhas.push(`\n# ${tema.tema}: ${doTema.length} objetos\n  termos: ${acertos}\n  frequentes: ${frases || "-"}`);
  }
  return linhas.join("\n");
}

if (require.main === module) {
  const arquivos = process.argv.slice(2).length ? process.argv.slice(2) : PADRAO;
  const objetos = arquivos.flatMap((f) => objetosDe(JSON.parse(fs.readFileSync(f, "utf8"))));
  process.stdout.write(`${relatorio(objetos)}\n`);
}

module.exports = { contarNgramas, objetosDe };
