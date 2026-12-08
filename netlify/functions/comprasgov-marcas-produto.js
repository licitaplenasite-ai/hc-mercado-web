// Pesquisa pública de marcas por produto no ecossistema Compras.gov.
//
// Fluxo: termo livre -> PDMs do Catálogo público -> resultados homologados da
// Pesquisa de Preços. A marca é retornada somente quando foi declarada na
// fonte oficial. Não consulta área autenticada ou documentos de participantes.
//
// Usada pela Pesquisa de Preços do painel e pelo "Buscar no mercado" do catálogo e do preço por item.
// Cloudflare (plano gratuito): 1 + MAX_PDMS subrequisições (limite 50) e 10 ms de CPU, por isso
// poucos PDMs bem escolhidos e no máximo 200 linhas lidas por busca (cada linha traz o objeto da compra inteiro).
// Duas formas de chamar:
//   ?termo=notebook            -> candidatos do catálogo, cada um com o total de compras (o mais comprado e com o
//                                termo como nome do produto vem primeiro) e uma amostra de compras de cada um;
//   ?termo=notebook&codigoPdm=8435&pagina=2 -> 200 compras de um só produto (1 subrequisição), para a tela paginar;
//   ?termo=caneta&codigoItem=622254         -> 200 compras de um item CATMAT exato (o catalogoCodigoItem do PNCP), 1 subrequisição.
// Em qualquer uma, ?uf=AM ou ?uf=AM,PA (vários estados; sem uf = Brasil todo). Ver MAX_UFS.

const { cabecalhosPadrao, exigirAprovadoComLimite, SUPABASE_URL, SUPABASE_ANON_KEY } = require("./_auth");
const { comCache, cabecalhosDoCache } = require("./_cache_publico");
const { traduzirTermo } = require("./_sinonimos_precos");
const CATALOGO_URL = "https://cnbs.estaleiro.serpro.gov.br/cnbs-api/material/v1/palavra";
const PRECO_URL = "https://dadosabertos.compras.gov.br/modulo-pesquisa-preco/1_consultarMaterial";
const LINK_COMPRA = "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/landing?destino=acompanhamento-compra&compra=";
// "pneu": o catálogo devolve ~25 PDMs com a palavra e o pneu de carro é só o 13º na ordem dele; 12 candidatos cobrem.
const MAX_PDMS = 12;
const LINHAS_POR_PAGINA = 200;
const MAX_PAGINA = 100;
// Linhas lidas no total, divididas entre os PDMs (1 PDM = 200 linhas; 6 PDMs = 33 cada). Medido: 300 linhas = 4-7 ms de CPU, perto demais do teto.
const MAX_LINHAS = 200;
// A fonte muda no máximo uma vez por dia; 10 min no navegador/CDN poupam a API pública em buscas repetidas.
const CACHE = "public, max-age=600";
// Vários estados (07/12, dono: "todo filtro de estado aceita marcar vários"): a fonte só aceita um "estado" por consulta,
// então até MAX_UFS estados vão um por consulta e as respostas são somadas. O orçamento não muda: as MAX_PDMS consultas
// e as MAX_LINHAS linhas são divididas entre os estados (4 estados = 3 produtos consultados, os demais voltam como
// "pendente" e a tela carrega ao clicar). Acima de MAX_UFS, consulta o Brasil todo e filtra as compras pela UF aqui
// (ufsFiltradasNaAmostra: os totais são do país e a amostra do estado pode vir curta).
const MAX_UFS = 4;
const TODAS_AS_UFS = 27;

// "AM,pa, AM" -> ["AM", "PA"] (ordenada, sem repetição: a mesma seleção em outra ordem usa a mesma chave de cache).
// Vazio ou os 27 estados = Brasil todo ([]). Sigla fora do formato -> null (pedido inválido).
function lerUfs(valor) {
  const siglas = String(valor ?? "").slice(0, 200).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!siglas.every((s) => /^[A-Z]{2}$/.test(s))) return null;
  const ufs = [...new Set(siglas)].sort();
  return ufs.length >= TODAS_AS_UFS ? [] : ufs;
}
// Lista de estados do pedido -> o que vai à fonte (um "estado" por consulta; "" = Brasil) e o filtro feito aqui.
function planoDeUfs(uf) {
  const ufs = String(uf || "").split(",").filter(Boolean);
  const filtrarAqui = ufs.length > MAX_UFS;
  return { naFonte: filtrarAqui || !ufs.length ? [""] : ufs, filtrarAqui, daUf: (i) => !filtrarAqui || ufs.includes(i.uf) };
}
// Respostas do mesmo produto, uma por estado: o total é a soma (cada compra é de um estado só), as páginas são as do
// estado com mais páginas (a página N é pedida a todos) e as compras ficam juntas, da mais recente para a mais antiga.
// Média, mediana e mínimo não vêm prontos da fonte: a tela calcula sobre as compras, então juntar a lista basta.
function juntarPorUf(respostas) {
  const totais = respostas.map((r) => r.pdm.total);
  const paginas = respostas.map((r) => r.paginas).filter(Number.isSafeInteger);
  return {
    // Um estado sem total informado deixa a soma desconhecida (null), nunca um número menor que o real.
    pdm: { ...respostas[0].pdm, total: totais.every(Number.isSafeInteger) ? totais.reduce((a, b) => a + b, 0) : null },
    paginas: paginas.length ? Math.max(...paginas) : null,
    itens: respostas.flatMap((r) => r.itens).sort(porData),
  };
}

function textoSeguro(valor, limite = 100) {
  return String(valor || "").trim().replace(/\s+/g, " ").slice(0, limite);
}
const semAcento = (valor) => String(valor || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("pt-BR");
const palavras = (valor) => semAcento(valor).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((p) => p.length > 1);

// A marca da Pesquisa de Preços é texto livre: o fornecedor escreve "Conforme TR", "20L", "Cor: Amarela"
// ou repete a descrição. Só fica o que parece nome de marca; o resto vira "marca não informada" (a compra não some).
const MARCAS_INUTEIS = new Set(["nao se aplica", "na", "n a", "nao informado", "nao informada", "nao consta", "sem marca", "conforme edital", "conforme tr",
  "conforme termo de referencia", "conforme especificacao", "diversas", "diversos", "diverso", "propria", "proprio", "generica", "generico", "similar", "nacional",
  "importado", "importada", "multimarcas", "caneta", "produto", "material", "outros", "outra", "varias", "padrao", "un", "und", "unid", "unidade", "pc", "peca",
  "eco", "ink", "sem", "marca", "fabricante", "marca fabricante", "modelo"]);
// Siglas de 1-2 letras ("sm", "TR", "FC") quase sempre são abreviação ou lixo; estas são marcas de verdade.
const MARCAS_CURTAS = new Set(["3m", "hp", "lg", "bd", "ge"]);
// "Conforme o TR", "de acordo com o edital", "Não especificado": remete ao edital, não declara marca.
const REFERENCIA_EDITAL = /\b(tr|edital|termo de referencia|conforme|de acordo|especificad[ao]s?|especificacao|solicitad[ao]|informad[ao]|exigid[ao]|proposta)\b/;
// Número com unidade em qualquer posição ("20L", "A4 90 gramas", "galão c/ 5 lts"): é embalagem/medida, não marca.
const MEDIDA = /\b\d+( \d+)?\s*(l|lt|lts|litros?|ml|g|gr|grs|gramas?|kg|mm|cm|m|un|und|unid|unidades?|fls?|folhas?|pct|cx)\b/;
// Palavras que sozinhas descrevem embalagem, formato ou cor ("FRASCO 1L", "MILILITRO", "A4 BRANCO").
const NAO_MARCA = new Set(["frasco", "galao", "bombona", "litro", "litros", "mililitro", "mililitros", "grama", "gramas", "quilo", "caixa", "pacote", "resma",
  "embalagem", "rolo", "fardo", "kit", "cx", "pct", "ml", "lt", "kg", "a3", "a4", "a5", "oficio", "carta", "branco", "branca", "azul", "preto", "preta",
  "vermelho", "vermelha", "verde", "amarelo", "amarela", "colorido", "colorida", "transparente", "papel", "sulfite", "com", "de", "c"]);
// Muitas linhas repetem a mesma descrição do CATMAT; normalizar uma vez cabe nos 10 ms de CPU do Cloudflare.
const memoDescricao = new Map();
function palavrasDaDescricao(descricao) {
  if (!memoDescricao.has(descricao)) {
    if (memoDescricao.size > 1000) memoDescricao.clear();
    memoDescricao.set(descricao, new Set(palavras(descricao)));
  }
  return memoDescricao.get(descricao);
}
// "REPORT/REPORT", "NSK - NSK", "ENZ ENZ": o fornecedor repetiu a marca; fica uma vez.
function semRepeticao(marca) {
  const partes = marca.split(/\s*[/|]\s*|\s+-\s+/).filter(Boolean);
  if (partes.length > 1 && partes.every((p) => semAcento(p) === semAcento(partes[0]))) return partes[0];
  const p = marca.split(" ");
  const meio = p.length / 2;
  return p.length % 2 === 0 && semAcento(p.slice(0, meio).join(" ")) === semAcento(p.slice(meio).join(" ")) ? p.slice(0, meio).join(" ") : marca;
}
function marcaUtil(valor, descricao = "") {
  const marca = semRepeticao(textoSeguro(valor, 120).replace(/^[\s.,;:/|-]+|[\s.,;:/|-]+$/g, "").replace(/^marca\s*:\s*/i, ""));
  const normalizada = semAcento(marca).replace(/[^a-z0-9]+/g, " ").trim();
  if (MARCAS_CURTAS.has(normalizada)) return marca;
  if (!marca || !/[a-z]/.test(normalizada) || /^\d{4}$/.test(marca) || /r\$|\d+,\d{2}\b/i.test(marca)) return null;
  if (MARCAS_INUTEIS.has(normalizada) || /^(cor|tipo|tamanho|material|capacidade|conforme)\b/.test(normalizada) || MEDIDA.test(normalizada)) return null;
  if (REFERENCIA_EDITAL.test(normalizada)) return null;
  // "PRÓPRIA/PRÓPRIO", "Diversas / genérica": cada parte é texto genérico.
  if (marca.split(/\s*[/|]\s*/).every((p) => MARCAS_INUTEIS.has(semAcento(p).replace(/[^a-z0-9]+/g, " ").trim()))) return null;
  const tokens = normalizada.split(" ");
  if (!MARCAS_CURTAS.has(normalizada) && tokens.every((t) => t.replace(/\d/g, "").length <= 2)) return null;
  if (tokens.every((t) => /^\d/.test(t) || NAO_MARCA.has(t))) return null;
  // Todas as palavras da "marca" já estão na descrição do item: é característica, não marca ("térmico", "A4 90 gramas").
  const descricaoPalavras = palavrasDaDescricao(descricao);
  if (descricaoPalavras.size && palavras(marca).every((p) => descricaoPalavras.has(p))) return null;
  return marca;
}

// "BIC / Modelo Cristal", "Marca: Faber; Modelo: 1212", "Fabricante: X": separa quando a fonte escreveu os rótulos.
function separarMarcaModelo(texto) {
  const t = textoSeguro(texto, 120);
  const fabricante = /\bfabricante\s*:?\s*([^;,/|]+)/i.exec(t)?.[1]?.trim() || null;
  const m = /^(?:marca\s*:?\s*)?(.*?)[\s,;/|-]*\bmod(?:elo|\.)\s*:?\s*([^;,|]+)/i.exec(t);
  const marca = (m ? m[1] : t).replace(/\bfabricante\s*:?.*$/i, "").replace(/^marca\s*:?\s*/i, "").replace(/[\s,;/|-]+$/, "").trim();
  return { marca: marca || t, modelo: m ? m[2].replace(/\bfabricante\s*:?.*$/i, "").trim() || null : null, fabricante };
}

// Preço da fonte (número com até 4 casas) -> centavos inteiros, arredondando meio centavo para cima, sem float.
function centavosDoPreco(valor) {
  const t = typeof valor === "number" ? (Number.isFinite(valor) ? String(valor) : "") : String(valor ?? "").trim();
  const m = /^(\d{1,13})(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const casas = (m[2] || "").padEnd(3, "0");
  const c = Number(m[1]) * 100 + Number(casas.slice(0, 2)) + (Number(casas[2]) >= 5 ? 1 : 0);
  return c > 0 ? c : null;
}

// Especificação no termo ("papel A4", "caneta azul", "detergente 500 ml"): medida, formato de papel e cor.
// O catálogo público não filtra por isso; aqui cada compra é marcada se a descrição dela tem esses atributos.
const CORES = [["azul", "azu(?:l|is)"], ["preta", "pret[ao]s?"], ["vermelha", "vermelh[ao]s?"], ["verde", "verdes?"], ["amarela", "amarel[ao]s?"],
  ["branca", "branc[ao]s?"], ["rosa", "rosas?"], ["roxa", "rox[ao]s?"], ["laranja", "laranjas?"], ["cinza", "cinzas?"], ["marrom", "marro(?:m|ns)"]];
const FORMATOS = { a3: [297, 420], a4: [210, 297], a5: [148, 210], oficio: [216, 330], carta: [216, 279] };
// Unidade -> [grandeza, fator para a menor unidade]. 1,5 L = 1500 ml; 0,5 kg = 500 g.
const UNIDADES = { ml: ["volume", 1], l: ["volume", 1000], lt: ["volume", 1000], lts: ["volume", 1000], litro: ["volume", 1000], litros: ["volume", 1000],
  g: ["massa", 1], gr: ["massa", 1], grs: ["massa", 1], grama: ["massa", 1], gramas: ["massa", 1], kg: ["massa", 1000], mm: ["comprimento", 1], cm: ["comprimento", 10], m: ["comprimento", 1000] };
const RE_MEDIDA = /(\d{1,6})(?:[.,](\d{1,3}))?\s*(ml|litros?|lts?|l|gramas?|grs?|g|kg|mm|cm|m)(?![a-z])/g;
// Valor em milésimos da menor unidade, só com inteiros ("0,5 l" -> 500000).
const medidasDe = (texto) => [...semAcento(texto).matchAll(RE_MEDIDA)].map((m) => {
  const [grandeza, fator] = UNIDADES[m[3]];
  return { grandeza, valor: (Number(m[1]) * 1000 + Number((m[2] || "").padEnd(3, "0"))) * fator, texto: m[0].replace(/\s+/g, " ") };
});
function separarEspecificacao(termo) {
  const busca = semAcento(textoSeguro(termo));
  const atributos = medidasDe(busca).map((m) => ({ rotulo: m.texto, confere: (d) => medidasDe(d).some((x) => x.grandeza === m.grandeza && x.valor === m.valor) }));
  let resto = busca.replace(RE_MEDIDA, " ");
  for (const [nome, [a, b]] of Object.entries(FORMATOS)) {
    const re = new RegExp(`\\b${nome}\\b`);
    if (!re.test(resto)) continue;
    resto = resto.replace(re, " ");
    // "A4" na descrição do CATMAT aparece como "TAMANHO (C X L): 297 X 210 MM".
    const medida = new RegExp(`\\b(${a}\\s*(mm)?\\s*x\\s*${b}|${b}\\s*(mm)?\\s*x\\s*${a})\\b`);
    atributos.push({ rotulo: nome.toUpperCase(), confere: (d) => re.test(semAcento(d)) || medida.test(semAcento(d)) });
  }
  for (const [rotulo, raiz] of CORES) {
    const re = new RegExp(`\\b${raiz}\\b`);
    if (!re.test(resto)) continue;
    resto = resto.replace(re, " ");
    atributos.push({ rotulo, confere: (d) => re.test(semAcento(d)) });
  }
  return { produto: resto.replace(/\s+/g, " ").trim(), atributos };
}

// Termo amplo devolve dezenas de PDMs. Ordem: apelido conhecido, nome igual ao termo, mais palavras do
// termo no nome, nome começando pelo termo, alfabética. Ex.: "papel A4" não está no nome de PDM nenhum.
// shortcut: apelidos fixos para os produtos mais buscados; trocar por busca de itens do CATMAT se a lista crescer.
const APELIDOS = [[/\b(a4|sulfite|oficio|chamex)\b/, "papel para impressao formatado"], [/^caneta$/, "caneta esferografica"]];
function selecionarPdms(registros, termo, limite = MAX_PDMS) {
  const completo = semAcento(textoSeguro(termo));
  const apelido = APELIDOS.find(([re]) => re.test(completo))?.[1];
  // "caneta esferográfica azul": "azul" não está no nome de PDM nenhum; sem tirá-lo, entram caneta odontológica e afins.
  const busca = separarEspecificacao(termo).produto || completo;
  const termos = palavras(busca);
  const unicos = new Map();
  for (const registro of registros || []) {
    const codigo = Number(registro.codigoPdm ?? registro.codigoPDM);
    const descricao = textoSeguro(registro.descricaoPDM || registro.nomePdm || registro.descricao);
    if (!Number.isInteger(codigo) || codigo <= 0 || !descricao) continue;
    if (!unicos.has(codigo)) unicos.set(codigo, { codigo, descricao, posicao: unicos.size });
  }
  const nota = (pdm) => {
    const nome = semAcento(pdm.descricao);
    const doNome = new Set(palavras(nome));
    // Produto principal: o nome do PDM começa pela 1ª palavra do termo ("Notebook" sim, "Bateria notebook" não).
    return [nome === apelido ? 1 : 0, nome === busca ? 1 : 0, termos.filter((p) => doNome.has(p)).length, palavras(nome)[0] === termos[0] ? 1 : 0, nome.startsWith(busca) ? 1 : 0];
  };
  const notas = [...unicos.values()].map((pdm) => ({ pdm, n: nota(pdm) }));
  // Havendo PDM do apelido ou com todas as palavras do termo, os parciais ("Caneta - indicador" para "caneta esferográfica",
  // "Dobradeira papel" para "papel A4") só gastam consulta e dividem as 200 linhas com o produto certo.
  // "papel A4": sem o "A4" sobra "papel", que casaria papel alumínio, almaço…; com especificação no termo, o apelido manda.
  const doApelido = busca !== completo ? notas.filter((x) => x.n[0]) : [];
  const completos = doApelido.length ? doApelido : notas.filter((x) => x.n[0] || x.n[2] === termos.length);
  return (completos.length ? completos : notas)
    // Empate: vale a ordem do próprio catálogo (relevância dele), não a alfabética ("Cadeira escritório" antes de "Cadeira alimentação").
    .sort((a, b) => b.n[0] - a.n[0] || b.n[1] - a.n[1] || b.n[2] - a.n[2] || b.n[3] - a.n[3] || b.n[4] - a.n[4] || a.pdm.posicao - b.pdm.posicao)
    .slice(0, limite)
    .map(({ pdm: { posicao, ...pdm }, n }, ordem) => ({ ...pdm, ordem, principal: n[0] || n[1] || n[3] ? 1 : 0 }));
}

// Depois da consulta: produto principal (apelido, nome igual ou começando pelo termo) antes de acessório, e entre eles
// o mais comprado. Medido em 19/11/2026: "notebook" -> Notebook (6.666) antes de Bateria notebook (362);
// "pneu" -> Pneu veículo automotivo (30.878) antes de Pneu bicicleta (46); "cadeira giratória" -> Cadeira escritório (12.112).
function ordenarPorVolume(pdms) {
  return [...pdms].sort((a, b) => b.principal - a.principal || (b.total || 0) - (a.total || 0) || a.ordem - b.ordem);
}

// Nº do item na compra: numeroItemCompra da fonte; sem ele, os 5 últimos dígitos do idCompraItem (17 da compra + 5 do item).
function numeroDoItem(numero, itemCompra) {
  const n = Number(numero);
  if (Number.isSafeInteger(n) && n > 0) return n;
  return /^\d{22}$/.test(itemCompra) && Number(itemCompra.slice(-5)) > 0 ? Number(itemCompra.slice(-5)) : null;
}

function normalizarResultado(linha, pdm) {
  const descricaoItem = textoSeguro(linha.descricaoItem || linha.descricaoDetalhadaItem, 500);
  // "Notebook ASUS Vivobook 15": o fornecedor pôs o nome do produto antes da marca e do modelo; tira o nome e fica o resto.
  // Só com 2+ palavras depois do nome: "DETERGENTE DESINCRUS" é descrição, não marca.
  const nomeProduto = palavras(pdm.descricao);
  const textoMarca = textoSeguro(linha.marca, 120);
  const palavrasMarca = textoMarca.split(" ");
  const repeteProduto = nomeProduto.length && palavrasMarca.length >= nomeProduto.length + 2 && palavras(palavrasMarca.slice(0, nomeProduto.length).join(" ")).join(" ") === nomeProduto.join(" ");
  const util = marcaUtil(repeteProduto ? palavrasMarca.slice(nomeProduto.length).join(" ") : textoMarca, descricaoItem);
  // "DETERGENTE DESINCRUS" ou a própria categoria: o fornecedor repetiu o nome do produto no campo marca.
  const declarada = util && semAcento(util) !== semAcento(pdm.descricao) && palavras(util)[0] !== nomeProduto[0] ? util : null;
  // Sem marca aproveitável a compra continua (preço e órgão valem), no grupo "marca não informada".
  const { marca, modelo, fabricante } = declarada ? separarMarcaModelo(declarada) : { marca: null, modelo: null, fabricante: null };
  // idCompra vem como número JSON de 17 dígitos (> 2^53): o JSON.parse arredonda (…025 vira …024). O idCompraItem vem
  // como texto = idCompra + 5 dígitos do item; dele sai o número exato. Sem ele, só aceita o número se ainda for exato.
  const itemCompra = textoSeguro(linha.idCompraItem || linha.idItemCompra, 30);
  const compra = /^\d{13,25}$/.test(String(linha.idCompraItem || "")) ? String(linha.idCompraItem).slice(0, -5)
    : typeof linha.idCompra === "string" || Number.isSafeInteger(linha.idCompra) ? textoSeguro(linha.idCompra, 30) : "";
  return {
    marca,
    modelo,
    fabricante,
    produtoCatalogo: pdm.descricao,
    codigoPdm: pdm.codigo,
    ordemCatalogo: pdm.ordem,
    descricaoItem,
    fornecedor: textoSeguro(linha.nomeFornecedor || linha.niFornecedor, 240),
    documentoFornecedor: textoSeguro(linha.niFornecedor, 30),
    valorUnitario: Number(linha.precoUnitario) || null,
    valorUnitarioCentavos: centavosDoPreco(linha.precoUnitario),
    quantidade: Number(linha.quantidade) || null,
    // F/E/M: federal, estadual, municipal (filtro "esfera" da tela).
    esfera: /^[FEMD]$/.test(String(linha.esfera || "")) ? linha.esfera : null,
    unidade: textoSeguro(linha.siglaUnidadeFornecimento, 20).toUpperCase(),
    unidadeNome: textoSeguro(linha.nomeUnidadeFornecimento, 60),
    // "FR" sozinho não diz o tamanho; a fonte informa a capacidade à parte (FR 500 ML, EMB 5 L).
    embalagem: Number(linha.capacidadeUnidadeFornecimento) > 0 && linha.siglaUnidadeMedida ? textoSeguro(`${linha.capacidadeUnidadeFornecimento} ${linha.siglaUnidadeMedida}`, 30).toUpperCase() : null,
    dataResultado: textoSeguro(linha.dataResultado || linha.dataCompra, 20),
    uf: textoSeguro(linha.estado, 2).toUpperCase(),
    municipio: textoSeguro(linha.municipio, 120),
    orgao: textoSeguro(linha.nomeUasg || linha.nomeOrgao, 240),
    compra,
    itemCompra,
    // Nº do item na compra: a tela mostra ao lado do "Ver compra" (a página da compra pode ter centenas de itens).
    numeroItem: numeroDoItem(linha.numeroItemCompra, itemCompra),
    catalogoCodigo: textoSeguro(linha.codigoItemCatalogo, 20),
    link: /^\d{8,25}$/.test(compra) ? LINK_COMPRA + compra : null,
  };
}

// especificacao: true = a descrição tem todos os atributos do termo; false = diferente; null = termo sem atributo.
// Muitas linhas repetem a descrição: uma conferência por descrição (teto de CPU do Cloudflare).
function marcarEspecificacao(itens, termo) {
  const { atributos } = separarEspecificacao(termo);
  const memo = new Map();
  return itens.map((item) => {
    if (!atributos.length) return { ...item, especificacao: null };
    const texto = `${item.descricaoItem} ${item.embalagem || ""}`;
    if (!memo.has(texto)) memo.set(texto, atributos.every((a) => a.confere(texto)));
    return { ...item, especificacao: memo.get(texto) };
  });
}

async function buscarJson(url, signal) {
  const resposta = await fetch(url, { headers: { Accept: "application/json" }, signal });
  if (!resposta.ok) {
    // status e Retry-After seguem no erro: o robô da pré-consulta (scripts/pre_consultar_precos.js) respeita o 429.
    const erro = new Error(`fonte-${resposta.status}`);
    erro.status = resposta.status;
    // Retry-After vem em segundos ou como data HTTP (RFC 9110); a data vira segundos a partir de agora.
    const retry = resposta.headers?.get?.("retry-after");
    erro.esperarS = Number(retry) || (retry && Math.ceil((Date.parse(retry) - Date.now()) / 1000)) || null;
    if (erro.esperarS !== null && !(erro.esperarS > 0)) erro.esperarS = null;
    throw erro;
  }
  return resposta.json();
}

// Uma página de compras de um PDM. tamanhoPagina mínimo da fonte é 10 (1 devolve 400).
async function paginaDoPdm(pdm, { pagina = 1, tamanhoPagina, uf, signal }) {
  const params = new URLSearchParams({ pagina: String(pagina), tamanhoPagina: String(tamanhoPagina), tipo: pdm.tipo || "codigoPdm", codigo: String(pdm.codigo), dataResultado: "true" });
  if (uf) params.set("estado", uf);
  const dados = await buscarJson(`${PRECO_URL}?${params}`, signal);
  const total = Number.isSafeInteger(dados.totalRegistros) ? dados.totalRegistros : null;
  return { pdm: { ...pdm, total }, paginas: Number.isSafeInteger(dados.totalPaginas) ? dados.totalPaginas : null, itens: (dados.resultado || []).map((linha) => normalizarResultado(linha, pdm)).filter(Boolean) };
}
const porData = (a, b) => String(b.dataResultado).localeCompare(String(a.dataResultado));

// Medido 23/11: a 1ª consulta de um produto leva 7-9 s na fonte e as seguintes 0,1-0,6 s; numa busca com 8-12 produtos
// do catálogo, 1 ou 2 lentos seguravam a resposta inteira. Passado o prazo, se ao menos um produto já trouxe compras,
// responde com o que chegou; os que faltam voltam como "pendente" (a tela os mostra como botão e carrega ao clicar).
const PRAZO_PARCIAL_MS = 3500;
async function consultarComPrazo(promessas, prazoMs = PRAZO_PARCIAL_MS) {
  const estados = promessas.map(() => null);
  let avisarComItens;
  const algumaComItens = new Promise((ok) => { avisarComItens = ok; });
  const acompanhadas = promessas.map((p, i) => p.then(
    (value) => { estados[i] = { status: "fulfilled", value }; if (value.itens.length) avisarComItens(); },
    (reason) => { estados[i] = { status: "rejected", reason }; }));
  let relogio;
  const prazo = new Promise((ok) => { relogio = setTimeout(ok, prazoMs); relogio.unref?.(); });
  try {
    await Promise.race([Promise.all(acompanhadas), Promise.all([algumaComItens, prazo])]);
  } finally {
    clearTimeout(relogio);
  }
  return estados.map((e) => e || { status: "pendente" });
}

// Linguagem popular -> nome do catálogo ("geladeira" -> "refrigerador domestico"), só com o produto inteiro reconhecido.
// Sem tradução automática, o termo vai como veio; as sugestões do dicionário viram "Você quis dizer" na tela.
function buscaDoCatalogo(termo) {
  const produto = separarEspecificacao(termo).produto || semAcento(textoSeguro(termo));
  const traducao = traduzirTermo(produto);
  return { busca: traducao?.automatico ? traducao.termo : termo, traducao };
}

// Nada no catálogo com o nome inteiro ("geladeira consul frost"): tenta as palavras do produto, da mais longa para a
// mais curta (até MAX_PARTES, cada uma é 1 subrequisição), cada uma também pelo dicionário ("geladeira" -> refrigerador).
const MAX_PARTES = 2;
async function catalogoPorPartes(termo, signal) {
  const produto = separarEspecificacao(termo).produto || semAcento(textoSeguro(termo));
  const partes = [...new Set(palavras(produto).filter((p) => p.length >= 4))].sort((a, b) => b.length - a.length);
  if (partes.length < 2) return null;
  for (const parte of partes.slice(0, MAX_PARTES)) {
    const { busca } = buscaDoCatalogo(parte);
    const pdms = selecionarPdms(await buscarJson(`${CATALOGO_URL}?${new URLSearchParams({ palavra: busca })}`, signal), busca);
    if (pdms.length) return { pdms, parte: busca };
  }
  return null;
}

// Busca por termo (sem produto escolhido): catálogo + 1 página de cada produto. Devolve o corpo JSON e se é parcial.
async function buscarPorTermo(termo, uf, atributos, signal, prazoParcialMs = PRAZO_PARCIAL_MS) {
  const { naFonte, filtrarAqui, daUf } = planoDeUfs(uf);
  const { busca, traducao } = buscaDoCatalogo(termo);
  const catalogo = await buscarJson(`${CATALOGO_URL}?${new URLSearchParams({ palavra: busca })}`, signal);
  let pdms = selecionarPdms(catalogo, busca === termo ? termo : busca);
  let buscaUsada = busca === termo ? null : busca;
  if (!pdms.length) {
    const porPartes = await catalogoPorPartes(termo, signal);
    if (porPartes) ({ pdms, parte: buscaUsada } = porPartes);
  }
  // "Você quis dizer": o nome do catálogo usado e as outras opções do dicionário, para a tela mostrar como botões.
  const sugestoes = traducao ? traducao.sugestoes : [];
  const extras = { ...(buscaUsada ? { buscaCatalogo: buscaUsada } : {}), ...(sugestoes.length ? { sugestoes } : {}) };
  if (!pdms.length) return { corpo: JSON.stringify({ ok: true, itens: [], catalogos: [], atributos, ...extras }), parcial: false };
  // Com vários estados, só os primeiros produtos (os mais prováveis) são consultados: produtos x estados <= MAX_PDMS.
  const consultados = pdms.slice(0, Math.max(1, Math.floor(MAX_PDMS / naFonte.length)));
  const tamanhoPagina = Math.max(10, Math.floor(MAX_LINHAS / (consultados.length * naFonte.length)));
  const consultas = await consultarComPrazo(consultados.flatMap((pdm) => naFonte.map((estado) => paginaDoPdm(pdm, { tamanhoPagina, uf: estado, signal }))), prazoParcialMs);
  // consultas vem na ordem produto x estado: cada produto fica com as respostas dos seus estados.
  const porPdm = consultados.map((pdm, k) => ({ pdm, respostas: consultas.slice(k * naFonte.length, (k + 1) * naFonte.length) }));
  // Produto com algum estado sem resposta: o total fica desconhecido (null), nunca a soma só dos que responderam.
  const grupos = porPdm.map(({ respostas }) => ({ todas: respostas.length, prontas: respostas.filter((c) => c.status === "fulfilled").map((c) => c.value) }))
    .filter((g) => g.prontas.length).map((g) => { const j = juntarPorUf(g.prontas); return g.prontas.length < g.todas ? { ...j, pdm: { ...j.pdm, total: null } } : j; });
  // Pendente entra no catálogo sem total (vai para o fim da sua faixa); a tela pagina ele ao ser escolhido.
  // Também os produtos que ficaram fora do orçamento de consultas por causa dos estados.
  const pendentes = [...porPdm.filter(({ respostas }) => respostas.every((c) => c.status !== "fulfilled") && respostas.some((c) => c.status === "pendente")).map((x) => x.pdm),
    ...pdms.slice(consultados.length)].map((pdm) => ({ ...pdm, total: null }));
  // O total de compras de cada PDM vem de graça na mesma resposta: decide qual produto aparece primeiro.
  const ordem = ordenarPorVolume([...grupos.map((g) => g.pdm), ...pendentes]).map((p, k) => ({ ...p, ordem: k }));
  const posicao = new Map(ordem.map((p) => [p.codigo, p.ordem]));
  grupos.sort((a, b) => posicao.get(a.pdm.codigo) - posicao.get(b.pdm.codigo));
  const itens = marcarEspecificacao(grupos.flatMap((grupo) => grupo.itens.filter(daUf).map((i) => ({ ...i, ordemCatalogo: posicao.get(grupo.pdm.codigo) })).sort(porData)).slice(0, MAX_LINHAS), termo);
  const falhas = consultas.filter((c) => c.status !== "fulfilled").length;
  const bloqueios = consultas.filter((c) => c.status === "rejected" && c.reason?.status === 429);
  return {
    corpo: JSON.stringify({ ok: true, fonte: "Catálogo e Pesquisa de Preços do Compras.gov", catalogos: ordem.filter((p) => p.total !== 0), atributos, itens, consultasComFalha: falhas, ...(filtrarAqui ? { ufsFiltradasNaAmostra: true } : {}), ...extras }),
    parcial: falhas > 0,
    esperarS: bloqueios.length ? Math.max(10, ...bloqueios.map((c) => c.reason.esperarS || 0)) : null,
  };
}

// Parâmetros da tela já validados -> chave do cache (a mesma da tabela cache_consultas_publicas, que o robô grava).
// Termo traduzido pelo dicionário ("geladeira>refrigerador domestico"): a resposta guardada antes do dicionário (só peças
// de geladeira, 25/11) não serve mais, e mudar a tradução troca a chave sozinho. Termo sem tradução mantém a chave antiga.
function chaveDaConsulta(p) {
  const porTermo = (p.codigoPdm ?? null) === null && (p.codigoItem ?? null) === null;
  const busca = porTermo ? buscaDoCatalogo(p.termo).busca : p.termo;
  const termo = busca === p.termo ? semAcento(p.termo) : `${semAcento(p.termo)}>${semAcento(busca)}`;
  return ["marcas-produto", termo, p.uf || "", p.codigoPdm ?? "", p.codigoItem ?? "", p.pagina || 1, p.produto || ""].join("|");
}

// Uma resposta pronta para a tela: página de um produto/CATMAT, ou a busca por termo. Usada pela função e pelo robô.
// prazoParcialMs: a tela não espera produto lento (3,5 s); o robô de madrugada espera (resposta completa para guardar).
async function montarCorpo(p, { signal, prazoParcialMs = PRAZO_PARCIAL_MS } = {}) {
  const atributos = separarEspecificacao(p.termo).atributos.map((a) => a.rotulo);
  if (p.codigoPdm !== null || p.codigoItem !== null) {
    // Paginação de um produto já escolhido (ou item CATMAT exato): o nome vem do parâmetro da tela.
    const pdm = p.codigoItem !== null ? { codigo: p.codigoItem, tipo: "codigoItemCatalogo", descricao: p.produto || p.termo, ordem: 0 }
      : { codigo: p.codigoPdm, descricao: p.produto || "Produto do catálogo", ordem: 0 };
    // Vários estados: a mesma página de cada um, com as 200 linhas divididas entre eles. A página N é pedida a todos,
    // inclusive ao estado que já acabou (tem menos páginas): a falha de um não derruba a página se outro respondeu.
    // shortcut: falha real de um estado também some em silêncio aqui; tratar à parte se a fonte passar a falhar por UF.
    const { naFonte, filtrarAqui, daUf } = planoDeUfs(p.uf);
    const tamanhoPagina = Math.max(10, Math.floor(LINHAS_POR_PAGINA / naFonte.length));
    const respostas = await Promise.allSettled(naFonte.map((estado) => paginaDoPdm(pdm, { pagina: p.pagina, tamanhoPagina, uf: estado, signal })));
    const prontas = respostas.filter((c) => c.status === "fulfilled").map((c) => c.value);
    if (!prontas.length) throw respostas[0].reason;
    const r = juntarPorUf(prontas);
    return { corpo: JSON.stringify({ ok: true, fonte: "Pesquisa de Preços do Compras.gov", catalogo: r.pdm, pagina: p.pagina, paginas: r.paginas, atributos,
      ...(filtrarAqui ? { ufsFiltradasNaAmostra: true } : {}), itens: marcarEspecificacao(r.itens.filter(daUf), p.termo) }), parcial: false };
  }
  return buscarPorTermo(p.termo, p.uf, atributos, signal, prazoParcialMs);
}

// Termo da busca para a contagem anônima dos mais buscados: minúsculo, sem acento, espaços simples. Sem letra ou com
// sequência longa de dígitos (CPF/CNPJ digitado por engano) não é contado.
function termoParaContagem(termo) {
  const t = semAcento(textoSeguro(termo)).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  // "123.456.789-01": junta os dígitos separados por ponto/traço/barra/espaço antes de procurar a sequência longa.
  const digitosJuntos = String(termo || "").replace(/(\d)[\s./-]+(?=\d)/g, "$1");
  return t.length >= 2 && /[a-z]/.test(t) && !/\d{9,}/.test(digitosJuntos) ? t : null;
}

// Pré-consulta do robô (cache_consultas_publicas), lida com a sessão do próprio usuário (RLS: só cliente aprovado).
// Vale por 26 h (o robô roda 1x/dia); falha ou demora vira null e a função segue para o cache e o ao vivo.
const VALIDADE_PRE_CONSULTA_MS = 26 * 3600 * 1000;
async function lerPreConsulta(chave, event) {
  const auth = event.headers?.authorization || event.headers?.Authorization || "";
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/cache_consultas_publicas?chave=eq.${encodeURIComponent(chave)}&select=corpo,atualizado_em`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: auth, Accept: "application/json" }, signal: globalThis.AbortSignal.timeout(1500),
    });
    if (!r.ok) return null;
    const [linha] = await r.json();
    const idade = linha ? Date.now() - Date.parse(linha.atualizado_em) : Infinity;
    return idade <= VALIDADE_PRE_CONSULTA_MS && typeof linha.corpo === "string" ? linha : null;
  } catch {
    return null;
  }
}

// Fonte complementar (25/11, dono: "mais dados, de todos os estados"): resultados homologados de contratações publicadas
// no PNCP (Lei 14.133, inclusive estados e municípios fora do Compras.gov) que scripts/coletar_comprasgov_resultados.js
// guarda em comprasgov_resultados. A API ao vivo por produto (2_consultarItensContratacoes_PNCP_14133?codigoPdm=) deu
// 504 depois de 240 s em 25/11: só a tabela própria cabe na tela. Entra só quando o Compras.gov trouxe pouco, como um
// produto à parte ("pncp"), sem marca (a fonte não informa) e sem repetir compra que o Compras.gov já trouxe.
const POUCAS_COMPRAS = 40;
const LIMITE_PNCP = 100;
const PRODUTO_PNCP = "Outras compras no PNCP (estados e municípios)";
// Uma palavra só, a mais longa do produto, como foi escrita (com acento): o índice trigram de descricao_item precisa de
// trechos literais (curinga "_" no lugar das vogais varreria os 785 MB) e o ILIKE diferencia acento ("domestico" não
// casa "DOMÉSTICO"); a mais longa é o nome do produto ("refrigerador", "condicionado", "televisor").
// shortcut: uma palavra casa também acessório ("borracha refrigerador"); por isso o PNCP aparece como produto à parte.
// Palavra curta ("pão", "sal") casaria quase tudo: sem palavra de 5+ letras, a fonte complementar não roda.
function padraoDescricao(busca) {
  const doProduto = new Set(palavras(separarEspecificacao(busca).produto));
  const p = String(busca || "").toLocaleLowerCase("pt-BR").split(/[^\p{L}\d]+/u).filter((x) => x.length >= 5 && doProduto.has(semAcento(x)))
    .sort((a, b) => b.length - a.length)[0];
  return p ? `*${p}*` : null;
}
// "00394460000141-1-000123/2025" -> página da contratação no PNCP.
function linkPncp(numeroControle) {
  const m = /^(\d{14})-\d+-(\d+)\/(\d{4})$/.exec(String(numeroControle || ""));
  return m ? `https://pncp.gov.br/app/editais/${m[1]}/${m[3]}/${Number(m[2])}` : null;
}
function normalizarPncp(linha) {
  const item = linha.item || {}, resultado = linha.resultado || {}, fornecedor = linha.fornecedor || {}, compra = linha.compra || {};
  const cnpjOrgao = textoSeguro(compra.cnpjOrgao, 14);
  return {
    marca: null, modelo: null, fabricante: null, produtoCatalogo: PRODUTO_PNCP, codigoPdm: "pncp", ordemCatalogo: 999,
    descricaoItem: textoSeguro(linha.descricao_item, 500),
    fornecedor: textoSeguro(fornecedor.nome || fornecedor.documento, 240),
    documentoFornecedor: textoSeguro(fornecedor.documento, 30),
    valorUnitario: Number(resultado.valorUnitarioHomologado) || null,
    valorUnitarioCentavos: centavosDoPreco(resultado.valorUnitarioHomologado),
    quantidade: Number(resultado.quantidadeHomologada) || null,
    esfera: null,
    unidade: textoSeguro(item.unidadeMedida, 20).toUpperCase(),
    unidadeNome: textoSeguro(item.unidadeMedida, 60),
    embalagem: null,
    dataResultado: textoSeguro(linha.data_resultado, 20),
    uf: textoSeguro(linha.uf, 2).toUpperCase(),
    municipio: "",
    orgao: /^\d{14}$/.test(cnpjOrgao) ? `Órgão CNPJ ${cnpjOrgao.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")}` : "",
    compra: textoSeguro(compra.id, 30),
    itemCompra: textoSeguro(linha.id_compra_item, 30),
    numeroItem: Number.isSafeInteger(Number(item.numero)) && Number(item.numero) > 0 ? Number(item.numero) : null,
    catalogoCodigo: textoSeguro(item.catalogoCodigo, 20),
    link: linkPncp(compra.numeroControlePncp),
    fonte: "PNCP",
  };
}
async function lerResultadosPncp(busca, uf, event) {
  const padrao = padraoDescricao(busca);
  const auth = event.headers?.authorization || event.headers?.Authorization || "";
  if (!padrao || !auth) return [];
  const q = new URLSearchParams({ select: "id_compra_item,descricao_item,uf,data_resultado,item:dado->item,resultado:dado->resultado,fornecedor:dado->fornecedor,compra:dado->compra",
    descricao_item: `ilike.${padrao}`, order: "data_resultado.desc.nullslast", limit: String(LIMITE_PNCP) });
  if (uf) q.set("uf", `in.(${uf})`); // uf já validada: siglas de 2 letras separadas por vírgula
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/comprasgov_resultados?${q}`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: auth, Accept: "application/json" }, signal: globalThis.AbortSignal.timeout(3000),
    });
    if (!r.ok) return [];
    const linhas = await r.json();
    return Array.isArray(linhas) ? linhas.map(normalizarPncp).filter((i) => i.valorUnitarioCentavos) : [];
  } catch {
    return []; // fonte complementar: fora do ar ou lenta, a tela segue só com o Compras.gov
  }
}
// Corpo da busca por termo + compras do PNCP quando o Compras.gov trouxe menos de POUCAS_COMPRAS. Sem repetir: a mesma
// compra (idCompraItem) que veio do Compras.gov fica só uma vez, com a marca que ele informa.
async function complementarComPncp(corpo, consulta, event, ler = lerResultadosPncp) {
  let dados;
  try { dados = JSON.parse(corpo); } catch { return corpo; }
  if (!dados?.ok || !Array.isArray(dados.itens) || dados.itens.length >= POUCAS_COMPRAS) return corpo;
  const vistos = new Set(dados.itens.map((i) => i.itemCompra).filter(Boolean));
  const extras = (await ler(dados.buscaCatalogo || consulta.termo, consulta.uf, event)).filter((i) => !i.itemCompra || !vistos.has(i.itemCompra));
  if (!extras.length) return corpo;
  return JSON.stringify({ ...dados, itens: [...dados.itens, ...extras], fontes: ["Compras.gov", "PNCP"],
    catalogos: [...(dados.catalogos || []), { codigo: "pncp", descricao: PRODUTO_PNCP, total: extras.length, fixo: true }] });
}

// Soma 1 no termo (só o termo; nunca quem buscou). Sem chave de serviço ou com o banco fora, não conta e não atrapalha.
async function registrarBusca(termo) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const t = termoParaContagem(termo);
  if (!chave || !t) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/rpc/registrar_busca_termo`, {
      method: "POST", body: JSON.stringify({ p_fonte: "precos", p_termo: t }), signal: globalThis.AbortSignal.timeout(1500),
      headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
    });
  } catch { /* contagem é estatística: falha não bloqueia a busca */ }
}

exports.handler = async (event) => {
  // Proxy do governo: CORS só do nosso domínio, login aprovado, teto por minuto da conta e teto diário por IP (abuso 20/11).
  const headers = cabecalhosPadrao(event);
  const q = event.queryStringParameters || {};
  const termo = textoSeguro(q.termo, 100);
  // Lista ordenada e sem repetição, unida por vírgula: um estado só mantém a chave de cache que o robô já grava.
  const ufs = lerUfs(q.uf);
  const uf = (ufs || []).join(",");
  const codigoPdm = q.codigoPdm === undefined ? null : Number(q.codigoPdm);
  const codigoItem = q.codigoItem === undefined ? null : Number(q.codigoItem);
  const pagina = q.pagina === undefined ? 1 : Number(q.pagina);
  const valido = termo.length >= 2 && ufs !== null && (codigoPdm === null || (Number.isSafeInteger(codigoPdm) && codigoPdm > 0))
    && (codigoItem === null || (Number.isSafeInteger(codigoItem) && codigoItem > 0)) && Number.isSafeInteger(pagina) && pagina >= 1 && pagina <= MAX_PAGINA;
  const consulta = { termo, uf, codigoPdm, codigoItem, pagina, produto: textoSeguro(q.produto, 120) };
  // Chave só com o que a tela pediu (dado público): o mesmo termo de outro cliente reaproveita a resposta.
  const chave = chaveDaConsulta(consulta);
  // A pré-consulta é lida junto com a checagem do login (1 ida ao banco a menos). Ela usa a sessão do próprio pedido
  // (RLS: só cliente aprovado lê) e o resultado só é usado depois que o login passou.
  const temSessao = Boolean(event.headers?.authorization || event.headers?.Authorization);
  const leituraPre = valido && temSessao ? lerPreConsulta(chave, event) : Promise.resolve(null);
  const limite = await exigirAprovadoComLimite(event, "comprasgov-marcas-produto");
  if (!limite.ok) return { statusCode: limite.status, headers, body: JSON.stringify({ erro: limite.erro }) };
  if (termo.length < 2) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, erro: "Informe ao menos 2 caracteres do produto." }) };
  if (ufs === null) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, erro: "UF inválida. Use a sigla de cada estado separada por vírgula (ex.: AM,PA)." }) };
  if (codigoPdm !== null && !(Number.isSafeInteger(codigoPdm) && codigoPdm > 0)) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, erro: "Produto do catálogo inválido." }) };
  if (codigoItem !== null && !(Number.isSafeInteger(codigoItem) && codigoItem > 0)) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, erro: "Código CATMAT inválido." }) };
  if (!(Number.isSafeInteger(pagina) && pagina >= 1 && pagina <= MAX_PAGINA)) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, erro: "Página inválida." }) };

  // Só a busca por termo entra na contagem dos mais buscados (páginas e CATMAT são desdobramentos dela).
  const contagemDaBusca = codigoPdm === null && codigoItem === null && pagina === 1;
  const contagem = contagemDaBusca ? registrarBusca(termo) : Promise.resolve();
  const controlador = new AbortController();
  const timeout = setTimeout(() => controlador.abort(), 25000);
  let parcial = false;
  try {
    // 1º a pré-consulta da madrugada (resposta na hora, com a data); depois o cache compartilhado; depois o portal.
    const pre = await leituraPre;
    // Só a busca por termo recebe o PNCP; a paginação de um produto do Compras.gov segue igual.
    const complementar = (corpo) => (contagemDaBusca ? complementarComPncp(corpo, consulta, event) : corpo);
    if (pre) {
      return { statusCode: 200, headers: { ...headers, "Cache-Control": CACHE, ...cabecalhosDoCache({ origem: "pre-consulta", guardadoEm: new Date(pre.atualizado_em).toISOString() }) }, body: await complementar(pre.corpo) };
    }
    const r = await comCache(chave, async () => {
      const busca = await montarCorpo(consulta, { signal: controlador.signal });
      parcial = busca.parcial;
      return busca.corpo;
      // A fonte muda no máximo 1 vez por dia: 6 h novo, 7 dias guardado para quando ela cair. Parcial não é guardado.
    }, { frescoS: 6 * 3600, guardar: () => !parcial });
    return {
      statusCode: 200,
      // Resposta parcial (alguma consulta falhou ou ficou pendente) não fica em cache: a próxima busca tenta de novo.
      headers: { ...headers, ...(parcial ? {} : { "Cache-Control": CACHE }), ...cabecalhosDoCache(r) },
      body: await complementar(r.valor),
    };
  } catch (erro) {
    return { statusCode: 502, headers, body: JSON.stringify({ ok: false, erro: "Não foi possível consultar as fontes públicas agora." }) };
  } finally {
    clearTimeout(timeout);
    await contagem;
  }
};

module.exports.marcaUtil = marcaUtil;
module.exports.selecionarPdms = selecionarPdms;
module.exports.normalizarResultado = normalizarResultado;
module.exports.separarMarcaModelo = separarMarcaModelo;
module.exports.centavosDoPreco = centavosDoPreco;
module.exports.separarEspecificacao = separarEspecificacao;
module.exports.marcarEspecificacao = marcarEspecificacao;
module.exports.MAX_PDMS = MAX_PDMS;
module.exports.ordenarPorVolume = ordenarPorVolume;
module.exports.consultarComPrazo = consultarComPrazo;
module.exports.montarCorpo = montarCorpo;
module.exports.chaveDaConsulta = chaveDaConsulta;
module.exports.termoParaContagem = termoParaContagem;
module.exports.buscaDoCatalogo = buscaDoCatalogo;
module.exports.complementarComPncp = complementarComPncp;
module.exports.normalizarPncp = normalizarPncp;
module.exports.padraoDescricao = padraoDescricao;
module.exports.linkPncp = linkPncp;
module.exports.lerUfs = lerUfs;
module.exports.juntarPorUf = juntarPorUf;
module.exports.MAX_UFS = MAX_UFS;
