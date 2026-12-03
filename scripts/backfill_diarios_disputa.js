// Uso único (03/12/2026): relê os avisos de diário oficial já gravados em oportunidades_abertas (chaves
// "fonte:diario-*", "fonte:dou:*" e "fonte:qd:*") e completa o que os robôs passaram a gravar: portal da disputa,
// link_disputa, numero, texto da publicação, forma (eletrônico/presencial, 03/12/2026) e a ligação com a compra do PNCP (scripts/fontes/disputa.js).
// Antes disso, "Acessar local da disputa" desses avisos levava à página do diário, não ao portal.
//
// Texto do aviso: dado.textoDiario (linhas novas); nas antigas, a matéria do diariomunicipal.com.br é baixada de
// novo (1 pedido/s) e, nos outros diários, valem os campos já gravados (objeto, título, links citados).
// Lê e grava por UF (a tabela é grande: sem uf=eq.XX a consulta estoura o tempo, visto em 25/11).
//
// Uso: SIMULAR=1 node scripts/backfill_diarios_disputa.js   (lê o banco e o PNCP, imprime; não grava)
//      node scripts/backfill_diarios_disputa.js             (grava)
// Variáveis de ambiente:
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória
//   UFS=AM,AL                  UFs a processar (padrão: todas)
//   MAX_PNCP_VINCULO=400       avisos procurados no PNCP por UF
//   LIMITE_MINUTOS=50          orçamento de tempo
//   INTERVALO_MS=1000          intervalo mínimo entre pedidos ao diário e ao PNCP (nunca abaixo de 1000)
const banco = require("./supabase_dados");
const { criarCliente } = require("./fontes/comum");
const { textoDoHtml } = require("./fontes/diario_extracao");
const { aplicarDisputa, vincularLinhas, salvarSemLink } = require("./fontes/disputa");

const SIMULAR = process.env.SIMULAR === "1";
const UFS = (process.env.UFS || "AC,AL,AP,AM,BA,CE,DF,ES,GO,MA,MT,MS,MG,PA,PB,PR,PE,PI,RJ,RN,RS,RO,RR,SC,SP,SE,TO").split(",").map((s) => s.trim()).filter(Boolean);
const MAX_PNCP_VINCULO = Number(process.env.MAX_PNCP_VINCULO || 400);
const LIMITE_MINUTOS = Number(process.env.LIMITE_MINUTOS || 50);
const INTERVALO_MS = Math.max(1000, Number(process.env.INTERVALO_MS || 1000));
const TABELA = "oportunidades_abertas";
const PREFIXOS = ["fonte:diario-", "fonte:dou:", "fonte:qd:"];

const inicioExecucao = Date.now();
const tempoRestanteMs = () => LIMITE_MINUTOS * 60000 - (Date.now() - inicioExecucao);

async function linhasDaUf(uf) {
  const linhas = [];
  for (const prefixo of PREFIXOS) {
    for (let ultima = null; ;) {
      const filtro = `uf=eq.${uf}&chave=like.${encodeURIComponent(`${prefixo}*`)}${ultima ? `&chave=gt.${encodeURIComponent(ultima)}` : ""}`;
      const pagina = await (await banco.restFetch(`${TABELA}?select=chave,numero_controle_pncp,objeto,uf,publicacao,encerramento,dado&${filtro}&order=chave.asc&limit=500`)).json();
      linhas.push(...pagina);
      if (pagina.length < 500) break;
      ultima = pagina[pagina.length - 1].chave;
    }
  }
  return linhas;
}

// Matéria do SIGPub: /<slug>/materia/<código> -> /<slug>/download/materia/<código> (mesmo caminho de diario_aam.js).
async function textoDoAviso(dado, cliente) {
  if (dado.textoDiario) return dado.textoDiario;
  const m = /^(https:\/\/www\.diariomunicipal\.com\.br\/[a-z0-9-]+)\/materia\/([0-9A-F]{6,12})$/i.exec(dado.link || "");
  if (m && tempoRestanteMs() > 120000) {
    try {
      return textoDoHtml(await cliente.texto(`${m[1]}/download/materia/${m[2]}`)).split(/\nPublicado por:/)[0];
    } catch (e) {
      console.log(`[backfill] Matéria ${dado.link} não abriu (${e.message}); usa os campos gravados.`);
    }
  }
  return null;
}

async function umaUf(uf, cliente) {
  const antes = await linhasDaUf(uf);
  const completas = [];
  for (const l of antes) {
    const texto = await textoDoAviso(l.dado, cliente);
    const semTexto = [l.dado.tituloPublicacao, l.dado.objeto, l.dado.urlDisputa, l.dado.linkEdital].filter(Boolean).join("\n");
    const dado = aplicarDisputa(l.dado, texto || semTexto);
    completas.push({ ...l, dado: texto ? dado : { ...dado, textoDiario: l.dado.textoDiario || null } });
  }
  const { linhas, buscas, ligadas } = await vincularLinhas(completas, { cliente, max: MAX_PNCP_VINCULO, tempoRestanteMs });
  const mudaram = linhas.filter((l, i) => JSON.stringify(l.dado) !== JSON.stringify(antes[i].dado));
  const comPortal = linhas.filter((l) => l.dado.portal).length;
  const formas = linhas.reduce((a, l) => ({ ...a, [l.dado.forma || "?"]: (a[l.dado.forma || "?"] || 0) + 1 }), {});
  const semLink = linhas.filter((l) => l.dado.semPortal).length;
  console.log(`[${uf}] avisos: ${linhas.length}; com portal: ${comPortal}; forma: ${JSON.stringify(formas)}; eletrônico sem portal: ${semLink}; procurados no PNCP: ${buscas}; ligados: ${ligadas}; a gravar: ${mudaram.length}.`);
  for (const l of mudaram.slice(0, SIMULAR ? 5 : 0)) console.log(`  ${l.chave} | ${l.dado.portal || "-"} | ${l.dado.linkSistemaOrigem} | PNCP ${l.dado.numeroControlePncpVinculado || "-"}`);
  if (!SIMULAR && mudaram.length) await banco.upsertEmLotes(TABELA, mudaram, "chave", 100);
  if (!SIMULAR) await salvarSemLink(banco, linhas, "backfill");
}

async function main() {
  banco.chaveServico();
  const cliente = criarCliente({ intervaloMs: INTERVALO_MS });
  console.log(`Backfill do portal da disputa nos avisos de diário. UFs: ${UFS.join(",")}. ${SIMULAR ? "SIMULAR=1 (nada é gravado)." : ""}`);
  for (const uf of UFS) {
    if (tempoRestanteMs() < 120000) { console.log(`Sem tempo para ${uf} em diante; rode de novo com UFS=${UFS.slice(UFS.indexOf(uf)).join(",")}.`); break; }
    try {
      await umaUf(uf, cliente);
    } catch (e) {
      console.error(`[${uf}] ERRO: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

if (require.main === module) main().catch((e) => { console.error("Erro fatal no backfill:", e); process.exit(1); });
