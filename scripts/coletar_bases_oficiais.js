// Robô semanal das outras bases oficiais de preço de obra (além do SINAPI, que tem robô próprio):
// descobre a versão mais nova de cada base na página oficial, grava no catálogo bases_preco_versoes
// (supabase/bases_preco.sql) e, quando o arquivo é aberto por robô, grava os preços por data-base.
//   node scripts/coletar_bases_oficiais.js
//
// Bases e o que o robô faz com cada uma (pesquisa de 22/11/2026; ver _historico/orcamentista/FASE2-20261122.md):
//   SICRO (DNIT)  trimestral (jan/abr/jul/out), um .7z por UF (~26 MB) com xlsx e pdf. Lê o "Relatório Sintético de
//                 Composições de Custos" e o "de Materiais" (xlsx). Arredonda (NBR 5891). Página gov.br, sem login;
//                 robots.txt do gov.br não bloqueia /dnit. Precisa do programa 7z (já vem no runner ubuntu do GitHub).
//   SEINFRA-CE    sem calendário (028 sem e 028.1 com desoneração, de out/2023). Só catálogo: a tabela é consulta HTML
//                 em sin.seinfra.ce.gov.br; o robô avisa quando aparecer versão nova.
//   ORSE (SE)     mensal, só no programa ORSE (arquivo .ORSE próprio). Só catálogo: avisa o mês novo.
//   EMOP (RJ), SETOP/SEINFRA-MG: sem página oficial de download localizada (EMOP pode ser por assinatura). Sem robô,
//                 não forçado: preço digitado com a fonte, como na fase 1.
// Ninguém é coletado contra o robots.txt (scripts/bases_preco.js). Falha de acesso ou de formato: estado em dados_robo
// "bases_preco_saude" (com falhasSeguidas por base). Saída com erro só quando a MESMA base falha
// FALHAS_SEGUIDAS_ALERTA rodadas seguidas ou quando todas falham (scripts/tolerancia_fontes.js); queda de uma semana
// só fica no log. Base atrasada só fica marcada (sem erro).
//
// Variáveis:
//   SUPABASE_SERVICE_ROLE_KEY  obrigatória
//   BASES                      todas — lista separada por vírgula (ex.: "SICRO,ORSE")
//   BASES_PULAR                vazio — bases que a agenda pula (site que não responde a este ambiente); ignorada com BASES
//   SICRO_UFS                  todas as 27
//   SICRO_BAIXAR               "1" — baixa e lê o .7z da versão nova ("0" = só catálogo)
//   LIMITE_MINUTOS             40 — orçamento da execução; UF que não couber fica para a próxima semana
//   BASES_RETENCAO_MESES       24 — ver scripts/bases_preco.js
//   BASES_ARQUIVO              opcional — caminho de um arquivo oficial já baixado no navegador (rota reserva, abaixo)
//   BASES_RELEASE              opcional — tag do Release de onde veio o BASES_ARQUIVO (conferida contra o nome)
//
// Rota reserva (os sites barram ou derrubam conexão dos servidores do GitHub, como em 23/11/2026): alguém baixa o
// arquivo oficial no navegador, anexa SEM renomear a um Release com a tag certa e roda bases-oficiais.yml com
// arquivo_release=<tag>. O robô não fala com o site: o nome do arquivo diz base, UF e mês, e tem que bater com a tag,
// com BASES e com SICRO_UFS (se preenchidos), para não gravar no lugar errado. Arquivos aceitos:
//   SICRO       o .7z da UF, como vem do DNIT: "am-07-2026.7z" (uf-MM-AAAA)       tag sicro-am-2026-07
//   ORSE        o arquivo da base mensal: "20261001-00.ORSE" (AAAAMM01-NN)        tag orse-2026-10
//   SEINFRA-CE  a página ce.gov.br/seinfra/tabela-de-custos salva como .html      tag seinfra-ce-AAAA-MM
// O resto é igual: catálogo, versões, saúde em dados_robo, e mês já gravado com preço não é regravado. Leitura e
// conferência vêm antes de qualquer escrita: arquivo errado ou ilegível falha sem tocar no que está gravado.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const bp = require("./bases_preco");
const { lerXlsx } = require("./xlsx_simples");
const { buscarBlob } = require("./supabase_dados");
const { contarFalha, deveReprovar } = require("./tolerancia_fontes");

const inicio = Date.now();
const num = (v, padrao) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : padrao);
const LIMITE_MS = num(process.env.LIMITE_MINUTOS, 40) * 60000;
const MESES = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
const semAcento = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// ---------- SICRO ----------
const SICRO_RAIZ = "https://www.gov.br/dnit/pt-br/assuntos/planejamento-e-pesquisa/custos-referenciais/sistemas-de-custos/sicro/relatorios/relatorios-sicro";
const SICRO_REGIOES = ["norte", "nordeste", "centro-oeste", "sudeste", "sul"];
const SICRO_UF = {
  acre: "AC", amapa: "AP", amazonas: "AM", para: "PA", rondonia: "RO", roraima: "RR", tocantins: "TO",
  alagoas: "AL", bahia: "BA", ceara: "CE", maranhao: "MA", paraiba: "PB", pernambuco: "PE", piaui: "PI", "rio-grande-do-norte": "RN", sergipe: "SE",
  "distrito-federal": "DF", goias: "GO", "mato-grosso": "MT", "mato-grosso-do-sul": "MS",
  "espirito-santo": "ES", "minas-gerais": "MG", "rio-de-janeiro": "RJ", "sao-paulo": "SP",
  parana: "PR", "rio-grande-do-sul": "RS", "santa-catarina": "SC",
};
// Página da região -> mês mais novo de cada UF: { AM: { mes: "2026-07", url, revisado } }. A página lista os links
// ".../<regiao>/<uf>/<ano>/<pasta>/<mes>-<ano>[-revisado]" (no Acre a pasta às vezes é "abril-2026").
function sicroMesesDaRegiao(html, regiao) {
  const out = {};
  const re = new RegExp(`href="(${SICRO_RAIZ.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${regiao}/([a-z-]+)/(\\d{4})/[a-z0-9-]+/([a-z]+)-(\\d{4})(-revisad[oa][a-z0-9-]*)?)"`, "g");
  for (const m of String(html).matchAll(re)) {
    const [, url, slug, , nomeMes, ano, revisado] = m;
    const uf = SICRO_UF[slug], mm = MESES[nomeMes];
    if (!uf || !mm) continue;
    const mes = `${ano}-${String(mm).padStart(2, "0")}`;
    const atual = out[uf];
    if (!atual || mes > atual.mes || (mes === atual.mes && revisado && !atual.revisado)) out[uf] = { mes, url, revisado: Boolean(revisado) };
  }
  return out;
}
const sicroArquivo = (html) => /href="(https:\/\/www\.gov\.br\/dnit\/[^"]+\.7z)"/i.exec(String(html))?.[1] || null;

// Linhas de uma planilha de relatório -> [{ codigo, descricao, unidade, preco, precoDesonerado }]. O cabeçalho é
// achado pelo nome das colunas (Código, Descrição, Unidade, Custo/Preço unitário); sem cabeçalho = formato mudou.
function lerTabelaPorCabecalho(linhas) {
  for (let h = 0; h < Math.min(linhas.length, 40); h++) {
    const cab = (linhas[h] || []).map(semAcento);
    const iCod = cab.findIndex((c) => /^cod/.test(c)), iDesc = cab.findIndex((c) => /^descri/.test(c));
    if (iCod < 0 || iDesc < 0) continue;
    const iUn = cab.findIndex((c) => /^unid/.test(c));
    const precos = cab.map((c, i) => ({ c, i })).filter(({ c }) => /(custo|preco).*(unit|total|horario)|^(custo|preco)/.test(c) && !/improdutiv/.test(c));
    const comDeson = precos.find(({ c }) => /com desonera/.test(c));
    const sem = precos.filter((p) => p !== comDeson);
    const iPreco = (sem.find(({ c }) => /unit/.test(c)) || sem[sem.length - 1])?.i;
    if (iPreco === undefined) continue;
    const out = [];
    for (const l of linhas.slice(h + 1)) {
      const codigo = String(l[iCod] ?? "").trim(), descricao = String(l[iDesc] ?? "").trim();
      const preco = Number(l[iPreco]), deson = comDeson ? Number(l[comDeson.i]) : null;
      if (!/^[A-Z0-9][A-Z0-9.-]{0,19}$/i.test(codigo) || !descricao || !(preco > 0)) continue;
      out.push({ codigo, descricao: descricao.slice(0, 2000), unidade: iUn >= 0 ? String(l[iUn] ?? "").trim().slice(0, 30) || null : null, preco, precoDesonerado: deson > 0 ? deson : null });
    }
    if (out.length) return { linhas: out, temDesonerado: Boolean(comDeson) };
  }
  return { linhas: [], temDesonerado: false };
}

// Composições e materiais lidos -> partes do histórico (mesmo formato do SINAPI: [sem, com desoneração]).
function partesSicro(uf, composicoes, materiais) {
  const precos = {}, itens = {};
  for (const [tipo, lista] of [["composicao", composicoes], ["insumo", materiais]]) {
    for (const l of lista) {
      precos[`${tipo}|${l.codigo}`] = [l.preco, l.precoDesonerado];
      itens[`${tipo}|${l.codigo}`] = [l.descricao, l.unidade];
    }
  }
  return [...bp.fatiar(`precos:${uf}`, precos), ...bp.fatiar("itens", itens)];
}

function versaoSicro(uf, mes, url, situacao, itens, desonerado, obs) {
  return {
    base: "SICRO", abrangencia: uf, data_base: `${mes}-01`, versao: `${mes.slice(5)}/${mes.slice(0, 4)}`, desonerado,
    arredondamento: "arredondar", casas_decimais: 4, fonte: "DNIT — SICRO, relatórios sintéticos por UF", fonte_url: url,
    arquivo: url ? url.split("/").pop() : null, situacao, itens,
    observacao: obs || "SICRO arredonda pela NBR 5891: 5 casas na quantidade, 4 no custo e preço unitário, 2 no total (Manual de Custos, vol. 1, 3.7). O edital manda.",
  };
}

async function baixarSicro(url) {
  await bp.conferirRobots(url);
  const r = await fetch(url, { headers: { "user-agent": bp.UA }, signal: globalThis.AbortSignal.timeout(600000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return lerSicro7z(Buffer.from(await r.arrayBuffer()), url);
}
function lerSicro7z(b, url) {
  if (b.slice(0, 6).toString("hex") !== "377abcaf271c") throw Object.assign(new Error(`${url} não é um arquivo 7z. O DNIT mudou o formato?`), { formato: true });
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "sicro-"));
  const arquivo = path.join(pasta, "a.7z");
  fs.writeFileSync(arquivo, b);
  // Só os dois xlsx usados; execFile sem shell, nomes fixos.
  execFileSync("7z", ["e", "-y", `-o${pasta}`, arquivo, "*Sint*tico de Composi*.xlsx", "*Sint*tico de Materiais.xlsx", "-r"], { stdio: "ignore" });
  const ler = (re) => {
    const nome = fs.readdirSync(pasta).find((n) => re.test(semAcento(n)));
    if (!nome) throw Object.assign(new Error(`${url}: arquivo "${re.source}" não encontrado no 7z. O DNIT mudou os relatórios?`), { formato: true });
    return lerTabelaPorCabecalho(lerXlsx(fs.readFileSync(path.join(pasta, nome))).flatMap((a) => a.linhas));
  };
  try {
    return { composicoes: ler(/sintetico de composicoes/), materiais: ler(/sintetico de materiais/) };
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

// Grava a versão com preços de uma UF/mês já lida do .7z.
async function gravarSicro(uf, mes, url, { composicoes, materiais }, extra = {}) {
  if (!composicoes.linhas.length) throw Object.assign(new Error(`SICRO ${uf} ${mes}: não achei código/descrição/custo no relatório sintético de composições. O formato mudou?`), { formato: true });
  const deson = composicoes.temDesonerado ? "ambos" : "nao_informado";
  await bp.gravarVersao({ ...versaoSicro(uf, mes, url, "precos", composicoes.linhas.length + materiais.linhas.length, deson), ...extra }, partesSicro(uf, composicoes.linhas, materiais.linhas));
  return `${uf} ${mes} (${composicoes.linhas.length} composições, ${materiais.linhas.length} materiais)`;
}
const maisNova = (mes, gravadas) => [mes, ...gravadas.map((v) => String(v.data_base).slice(0, 7))].sort().pop();

async function coletarSicro(gravadas, reserva) {
  if (reserva) {
    const { uf, mes, nome, caminho } = reserva;
    if (gravadas.some((v) => v.abrangencia === uf && String(v.data_base).slice(0, 7) === mes && v.situacao === "precos")) {
      console.log(`SICRO ${uf} ${mes}: já gravado com preço; não regravo.`);
      return { ultimaDataBase: maisNova(mes, gravadas), feitas: [] };
    }
    // fonte_url = raiz dos relatórios (a pasta do mês varia por UF); arquivo = nome oficial anexado.
    const feita = await gravarSicro(uf, mes, SICRO_RAIZ, lerSicro7z(fs.readFileSync(caminho), nome), { arquivo: nome });
    return { ultimaDataBase: maisNova(mes, gravadas), feitas: [`${feita} pela rota reserva`] };
  }
  const ufs = new Set(String(process.env.SICRO_UFS || Object.values(SICRO_UF).join(",")).split(",").map((u) => u.trim().toUpperCase()));
  const baixar = process.env.SICRO_BAIXAR !== "0";
  const ultimos = {};
  for (const reg of SICRO_REGIOES) Object.assign(ultimos, sicroMesesDaRegiao(await bp.buscarTexto(`${SICRO_RAIZ}/${reg}/${reg}`), reg));
  if (!Object.keys(ultimos).length) throw Object.assign(new Error("SICRO: nenhuma UF/mês nas páginas das regiões. O DNIT mudou a página?"), { formato: true });
  const feitas = [];
  for (const uf of [...ufs].sort()) {
    const u = ultimos[uf];
    if (!u) continue;
    const g = gravadas.find((v) => v.abrangencia === uf && String(v.data_base).slice(0, 7) === u.mes);
    if (g && (g.situacao === "precos" || !baixar)) continue;
    if (Date.now() - inicio > LIMITE_MS) { console.log(`SICRO: tempo acabou; ${uf} ${u.mes} fica para a próxima execução.`); break; }
    const url7z = sicroArquivo(await bp.buscarTexto(u.url));
    if (!url7z) throw Object.assign(new Error(`SICRO ${uf} ${u.mes}: página sem o arquivo .7z (${u.url}). O DNIT mudou a página?`), { formato: true });
    if (!baixar) { await bp.gravarVersao(versaoSicro(uf, u.mes, url7z, "catalogo", 0, "nao_informado"), []); feitas.push(`${uf} ${u.mes} (catálogo)`); continue; }
    feitas.push(await gravarSicro(uf, u.mes, url7z, await baixarSicro(url7z)));
  }
  return { ultimaDataBase: Object.values(ultimos).map((x) => x.mes).sort().pop(), feitas };
}

// ---------- só catálogo ----------
// SEINFRA-CE: "Tabela 028 Sem Desoneração" / "Tabela 028.1 Com Desoneração" na página da secretaria.
function seinfraVersoes(html) {
  return [...String(html).matchAll(/Tabela\s+(\d{3}(?:\.\d)?)\s+(Sem|Com)\s+Desonera/gi)].map((m) => ({ versao: m[1], desonerado: /com/i.test(m[2]) }));
}
// ORSE: arquivo da base mensal "AAAAMM01-NN.ORSE" na página de downloads.
function orseUltimoMes(html) {
  const meses = [...String(html).matchAll(/(20\d{2})(0[1-9]|1[0-2])01-\d{2}\.ORSE/gi)].map((m) => `${m[1]}-${m[2]}`);
  return meses.sort().pop() || null;
}
const mesAtual = () => new Date().toISOString().slice(0, 7);

async function coletarSeinfraCe(gravadas, reserva) {
  const url = "https://www.ce.gov.br/seinfra/tabela-de-custos/";
  const v = seinfraVersoes(reserva ? fs.readFileSync(reserva.caminho, "utf8") : await bp.buscarTexto(url));
  if (!v.length) throw Object.assign(new Error("SEINFRA-CE: a página não mostra mais \"Tabela NNN Sem/Com Desoneração\". O formato mudou?"), { formato: true });
  const nome = v.map((x) => x.versao).sort().join(" / ");
  if (gravadas.some((g) => g.versao === nome)) return { ultimaDataBase: String(gravadas[0].data_base).slice(0, 7), feitas: [] };
  await bp.gravarVersao({
    base: "SEINFRA-CE", abrangencia: "CE", data_base: `${mesAtual()}-01`, versao: nome, desonerado: v.length > 1 ? "ambos" : v[0].desonerado ? "sim" : "nao",
    arredondamento: "edital", casas_decimais: null, fonte: "SEINFRA-CE — Tabela de Custos", fonte_url: url, arquivo: null, situacao: "catalogo", itens: 0,
    observacao: "Versão nova vista na página (data-base = mês em que o robô viu). Consulta em sin.seinfra.ce.gov.br (HTML); preço digitado com a versão.",
  }, []);
  return { ultimaDataBase: mesAtual(), feitas: [`versão ${nome}`] };
}

async function coletarOrse(gravadas, reserva) {
  const url = "http://orse.cehop.se.gov.br/downloads.asp";
  const mes = reserva ? reserva.mes : orseUltimoMes(await bp.buscarTexto(url));
  if (!mes) throw Object.assign(new Error("ORSE: a página de downloads não mostra arquivo AAAAMM01-NN.ORSE. O formato mudou?"), { formato: true });
  if (gravadas.some((g) => String(g.data_base).slice(0, 7) === mes)) return { ultimaDataBase: mes, feitas: [] };
  await bp.gravarVersao({
    base: "ORSE", abrangencia: "SE", data_base: `${mes}-01`, versao: mes, desonerado: "nao_informado", arredondamento: "edital", casas_decimais: null,
    fonte: "CEHOP-SE — ORSE", fonte_url: url, arquivo: reserva ? reserva.nome : null, situacao: "catalogo", itens: 0,
    observacao: "Base só no programa ORSE (formato próprio .ORSE): o robô não abre. Preço digitado com o mês.",
  }, []);
  return { ultimaDataBase: mes, feitas: [`mês ${mes}`] };
}

// Meses sem versão nova além do esperado (frequência + 2 de tolerância): "atrasada".
const FREQUENCIA_MESES = { SICRO: 3, ORSE: 1, "SEINFRA-CE": null };
function atrasada(base, ultimaDataBase, agora = Date.now()) {
  const f = FREQUENCIA_MESES[base];
  if (!f || !ultimaDataBase) return false;
  const d = new Date(agora), [a, m] = ultimaDataBase.split("-").map(Number);
  return (d.getUTCFullYear() - a) * 12 + (d.getUTCMonth() + 1 - m) > f + 2;
}

// Rota reserva: o nome do arquivo diz base/UF/mês; tag do Release, BASES e SICRO_UFS (se vierem) têm que concordar.
const SICRO_SIGLAS = new Set(Object.values(SICRO_UF));
function arquivoReserva(caminho, { tag = "", bases = "", ufs = "" } = {}) {
  const nome = path.basename(caminho);
  let r = null, m;
  if ((m = /^([a-z]{2})-(01|04|07|10)-(20\d{2})\.7z$/i.exec(nome)) && SICRO_SIGLAS.has(m[1].toUpperCase())) {
    const uf = m[1].toUpperCase(), mes = `${m[3]}-${m[2]}`;
    r = { base: "SICRO", uf, mes, tag: `sicro-${uf.toLowerCase()}-${mes}` };
  } else if ((m = /^(20\d{2})(0[1-9]|1[0-2])01-\d{2}\.ORSE$/i.exec(nome))) {
    const mes = `${m[1]}-${m[2]}`;
    r = { base: "ORSE", uf: "SE", mes, tag: `orse-${mes}` };
  } else if (/\.html?$/i.test(nome)) {
    // A página não diz o mês no nome: a tag só precisa ter o formato seinfra-ce-AAAA-MM.
    r = { base: "SEINFRA-CE", uf: "CE", mes: null, tag: /^seinfra-ce-\d{4}-(0[1-9]|1[0-2])$/i.test(tag) ? tag.toLowerCase() : "seinfra-ce-AAAA-MM" };
  }
  if (!r) throw new Error(`BASES_ARQUIVO "${nome}" não tem nome oficial: SICRO "uf-MM-AAAA.7z" de jan/abr/jul/out (ex.: am-07-2026.7z), ORSE "AAAAMM01-NN.ORSE" ou SEINFRA-CE página salva .html. Anexe o arquivo como veio do site, sem renomear.`);
  if (tag && tag.toLowerCase() !== r.tag) throw new Error(`O arquivo "${nome}" é ${r.base} ${r.uf}${r.mes ? " " + r.mes : ""}; a tag do Release devia ser ${r.tag}, mas é ${tag}. Confira o anexo.`);
  const lista = (s) => String(s || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const pedidas = lista(bases), ufsPedidas = lista(ufs);
  if (pedidas.length && (pedidas.length > 1 || pedidas[0] !== r.base)) throw new Error(`O arquivo "${nome}" é ${r.base}, mas BASES pede ${pedidas.join(",")}. Deixe vazio ou use só ${r.base}.`);
  if (r.base === "SICRO" && ufsPedidas.length && (ufsPedidas.length > 1 || ufsPedidas[0] !== r.uf)) throw new Error(`O arquivo "${nome}" é do SICRO ${r.uf}, mas SICRO_UFS pede ${ufsPedidas.join(",")}.`);
  return { ...r, nome, caminho };
}

const COLETORES = { SICRO: coletarSicro, "SEINFRA-CE": coletarSeinfraCe, ORSE: coletarOrse };

// BASES_PULAR vale só para a agenda: quem pede BASES ou usa a rota reserva escolheu a base de propósito.
function basesPedidas(env) {
  const lista = (v) => String(v || "").split(",").map((b) => b.trim().toUpperCase()).filter(Boolean);
  const pedidas = lista(env.BASES).length ? lista(env.BASES) : Object.keys(COLETORES);
  const pular = lista(env.BASES).length ? [] : lista(env.BASES_PULAR);
  return { pedidas: pedidas.filter((b) => !pular.includes(b)), puladas: pedidas.filter((b) => pular.includes(b)) };
}

async function main() {
  const reserva = process.env.BASES_ARQUIVO ? arquivoReserva(process.env.BASES_ARQUIVO, { tag: process.env.BASES_RELEASE, bases: process.env.BASES, ufs: process.env.SICRO_UFS }) : null;
  const { pedidas, puladas } = reserva ? { pedidas: [reserva.base], puladas: [] } : basesPedidas(process.env);
  if (puladas.length) console.log(`Puladas neste ambiente (BASES_PULAR): ${puladas.join(", ")}.`);
  // Falhas seguidas por base ficam no mesmo blob da saúde; base que caiu numa semana só reprova na 3ª seguida.
  const saudeAnterior = (await buscarBlob("dados_robo", bp.CHAVE_SAUDE).catch(() => null)) || {};
  const falhas = [];
  let alertas = 0;
  for (const base of pedidas) {
    if (!COLETORES[base]) throw new Error(`Base sem robô: ${base}. Use ${Object.keys(COLETORES).join(", ")}.`);
    try {
      const r = await COLETORES[base](await bp.versoesGravadas(base), reserva);
      const saudeFonte = atrasada(base, r.ultimaDataBase) ? "atrasada" : "ok";
      await bp.registrarSaude(base, { saudeFonte, ultimoSucessoEm: new Date().toISOString(), ultimaDataBase: r.ultimaDataBase, ultimoErro: null, falhasSeguidas: 0 });
      console.log(`${base}: ${r.feitas.length ? r.feitas.join("; ") : "nada novo"} (mais nova: ${r.ultimaDataBase || "?"}${saudeFonte === "atrasada" ? ", ATRASADA" : ""}).`);
    } catch (e) {
      const saudeFonte = e.robots ? "robots" : e.formato ? "formato_mudou" : "indisponivel";
      const f = contarFalha(saudeAnterior[base]);
      if (f.alerta) alertas += 1;
      // Só o estado muda: versões e preços já gravados ficam como estão.
      await bp.registrarSaude(base, { saudeFonte, ultimoErro: String(e.message).slice(0, 500), falhasSeguidas: f.seguidas }).catch(() => {});
      console.error(`${base}: ${saudeFonte} (${f.seguidas}ª rodada seguida${f.alerta ? "" : "; ainda não reprova"}): ${e.message}`);
      falhas.push(base);
    }
  }
  console.log(`Histórico: data-base desde ${await bp.aplicarRetencao()} (BASES_RETENCAO_MESES).`);
  if (deveReprovar({ alertas, falhas: falhas.length, total: pedidas.length })) throw new Error(`Falharam: ${falhas.join(", ")}. Veja o log acima e dados_robo "bases_preco_saude".`);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { main, basesPedidas, arquivoReserva, sicroMesesDaRegiao, sicroArquivo, lerTabelaPorCabecalho, partesSicro, versaoSicro, seinfraVersoes, orseUltimoMes, atrasada, SICRO_RAIZ };
