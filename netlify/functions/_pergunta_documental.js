const { paginasDaFonte, clausulasDaFonte } = require('./_edital_operacional');
const normalizar = (v) => v.normalize('NFC').replace(/\s+/g, ' ').trim();

const semAcento = (v) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Palavras da pergunta que aparecem em quase toda página e só empatavam a seleção (QA 02/12/2026:
// "qual" e "precisa" levavam páginas de capa no lugar do prazo de execução do TR).
const PALAVRAS_VAZIAS = new Set('qual quais quanto quantos quantas como onde quando sobre esse essa este esta isso precisa preciso precisam existe existem exige exigida exigido exigidas exigidos deve devem pode podem edital licitacao gostaria saber tenho temos fazer favor'.split(' '));
// O licitante pergunta com a palavra dele; o órgão escreve com a do edital.
const SINONIMOS = { entrega: ['execucao', 'fornecimento', 'entregues'], atestado: ['atestados', 'capacidade tecnica', 'qualificacao tecnica', 'acervo tecnico'],
  garantia: ['garantias', 'caucao', 'seguro-garantia'], pagamento: ['liquidacao'], multa: ['multas', 'sancoes', 'penalidades'], visita: ['vistoria'], amostra: ['amostras', 'prova de conceito'] };
const escaparRegex = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Palavras de instrução da pergunta (e da pergunta pronta "Comparar com o TR") que aparecem em quase todo
// edital e não dizem o assunto: entravam como termo e empurravam a página certa para fora.
const PALAVRAS_DE_INSTRUCAO = new Set('para deste desta empresa apresentar alguma alguns algum coisa participar cada item itens compare abaixo termo referencia cite trecho informe aponte toda todo divergencia estiver responda encontrado invente dados aparecem sistema fala minha nosso nossa'.split(' '));
const NOMES_DE_ITENS = /^Itens:\s*(.+)$/m;

// Conta todos os termos numa só passada por página: uma regex com alternância (o mais longo primeiro).
// Antes era uma varredura por termo e página: a pergunta "Comparar com o TR" (~35 termos) gastou 32 ms de CPU
// no edital de Tabatinga 026/2026 (92 páginas) e o Cloudflare grátis (10 ms) devolvia 502 (27/12/2026).
function contagemPorPagina(busca, termos) {
  const ordem = new Map(termos.map(([t], k) => [t, k]));
  // Nome de 3 letras (SAL, OVO) só como palavra inteira: dentro de "salário" não é o item.
  const padrao = (t) => (t.length <= 3 ? `(?<![a-z])${escaparRegex(t)}(?![a-z])` : escaparRegex(t));
  const alternancia = new RegExp([...ordem.keys()].sort((a, b) => b.length - a.length).map(padrao).join('|'), 'g');
  // A alternância consome o mais longo ("seguro-garantia", "garantias"): o termo contido nele ("garantia") também conta.
  const contidos = termos.map(([t]) => termos.map(([u], j) => (u !== t && u.length > 3 && t.includes(u) ? j : -1)).filter((j) => j >= 0));
  return busca.map((b) => {
    const contagem = new Array(termos.length).fill(0);
    for (const [achado] of b.matchAll(alternancia)) {
      const k = ordem.get(achado);
      for (const j of [k, ...contidos[k]]) if (contagem[j] < 5) contagem[j] += 1;
    }
    return contagem;
  });
}

// Teto de termos distintos (CPU do Cloudflare grátis): primeiro os nomes da linha "Itens:", depois os temas
// que decidem a participação, depois o resto na ordem da pergunta.
const MAX_TERMOS_DISTINTOS = 40;
const TERMOS_FORTES = /^(?:garantia|caucao|visita|vistoria|amostra|atestad|indice|liquidez|solvencia|microempresa|pequeno|epp$|exclusiv|cota|habilitac|prazo|entrega|pagamento|multa)/;

// Pontua cada página por termo raro (IDF), frequência e termos vizinhos da pergunta ("prazo de entrega").
function pontuarPaginas(paginas, pergunta) {
  const busca = paginas.map((p) => semAcento(p.texto));
  // Nomes de itens da comparação com o TR ("Itens: SAL; OVO; KIT") valem mesmo com 3 letras.
  const nomes = (semAcento(pergunta.match(NOMES_DE_ITENS)?.[1] || '').match(/[\p{L}-]{3,}/gu) || []);
  const todos = [...nomes, ...(semAcento(pergunta.replace(NOMES_DE_ITENS, '')).match(/[\p{L}-]{4,}/gu) || [])]
    .filter((t) => !PALAVRAS_VAZIAS.has(t) && !PALAVRAS_DE_INSTRUCAO.has(t));
  const pesos = new Map();
  // Nome do item pesa 3x: a descrição do item repete "casca, polpa, qualidade…", que está em toda página do TR,
  // e o ACHOCOLATADO da pág. 2 do TR de Tabatinga ficava de fora (medido no texto real em 27/12/2026).
  const nomesDoItem = new Set(nomes);
  const distintos = [...new Set(todos)];
  const escolhidos = new Set([...new Set([...nomes.filter((t) => distintos.includes(t)), ...distintos.filter((t) => TERMOS_FORTES.test(t)), ...distintos])].slice(0, MAX_TERMOS_DISTINTOS));
  for (const t of todos) { if (!escolhidos.has(t)) continue; if (!pesos.has(t)) pesos.set(t, nomesDoItem.has(t) ? 3 : 1); for (const s of SINONIMOS[t] || []) if (!pesos.has(s)) pesos.set(s, 0.6); }
  const termos = [...pesos];
  if (!termos.length) return paginas.map((p) => ({ ...p, pontos: 0, ancora: -1 }));
  const contagens = contagemPorPagina(busca, termos);
  const idf = termos.map((_, k) => Math.log((paginas.length + 1) / (contagens.filter((c) => c[k] > 0).length + 1)) + 0.1);
  // Expressão exata ("prazo de entrega") pesa mais que os mesmos termos espalhados pela página; vem por
  // último para a âncora do recorte ficar nela. O texto já está sem acento, então [a-z] basta (e é mais barato).
  // Só vizinhos na pergunta original, sem repetir par, e a regex só roda na página que tem os dois termos.
  const vistos = new Set();
  const pares = todos.slice(1).flatMap((b, i) => [b, ...(SINONIMOS[b] || [])].map((alt) => [todos[i], alt]))
    .filter(([a, alt]) => a !== alt && pesos.has(a) && pesos.has(alt) && !vistos.has(`${a} ${alt}`) && vistos.add(`${a} ${alt}`))
    .flatMap(([a, alt]) => [
      [a, alt, new RegExp(`${escaparRegex(a)}\\W+(?:[a-z0-9]+\\W+){1,2}${escaparRegex(alt)}`, 'g'), 1.5],
      [a, alt, new RegExp(`${escaparRegex(a)}\\W+(?:(?:de|da|do|das|dos|para|a|o)\\W+)?${escaparRegex(alt)}`, 'g'), 6]]);
  return paginas.map((p, i) => {
    let pontos = 0, ancora = -1, melhor = 0;
    const presentes = new Set();
    termos.forEach(([t, peso], k) => {
      const n = contagens[i][k];
      if (!n) return;
      presentes.add(t);
      const valor = peso * idf[k] * (1 + Math.log(n));
      pontos += valor;
      if (valor > melhor) { melhor = valor; ancora = busca[i].indexOf(t); }
    });
    for (const [a, alt, par, bonus] of pares) {
      if (!presentes.has(a) || !presentes.has(alt)) continue;
      const achados = busca[i].match(par);
      if (!achados) continue;
      pontos += bonus * Math.min(3, achados.length);
      ancora = busca[i].search(par);
    }
    return { ...p, pontos, ancora };
  });
}

function prepararFontesPergunta(texto, pergunta, limite = 22000) {
  const paginas = texto.split(/(?=^--- .+ ---$)/m).filter((parte) => parte.trim()).flatMap((parte) => {
    // Formato do robô: uma página por cabeçalho ("--- anexo.zip/tr.pdf, página 2 ---"), sem [Página n]. Vai
    // inteira: o recorte por cláusula descartava o que não estava sob cláusula numerada — a tabela de itens
    // do TR de Tabatinga (ACHOCOLATADO, pág. 2) sumia da busca — e ainda gastava CPU (27/12/2026).
    const doRobo = parte.match(/^--- (.+), página (\d+) ---$/m);
    if (doRobo && !/^\[Página \d+\]$/m.test(parte)) return [{ documento: doRobo[1], pagina: doRobo[2], texto: parte.replace(/^--- .+ ---$/m, '') }];
    const lidas = paginasDaFonte(parte);
    return lidas.length ? lidas : [{ documento: parte.match(/^--- (.+) ---$/m)?.[1] || 'Documento oficial', pagina: '', texto: parte.replace(/^--- .+ ---$/m, '') }];
  }).map((p, i) => ({ ...p, id: `F${i + 1}`, ordem: i })).filter((p) => p.texto.trim());
  // Pontua no texto cru e só normaliza as páginas escolhidas: normalizar as 140 páginas custava ~5 ms de CPU à toa.
  const candidatas = pontuarPaginas(paginas, pergunta);
  let restante = limite, cortou = false;
  const fontes = [];
  for (const p of candidatas.sort((a, b) => b.pontos - a.pontos || a.ordem - b.ordem)) {
    if (restante < 200) break;
    const texto = normalizar(p.texto);
    if (!texto) continue;
    // Página maior que o espaço que sobra: recorta em volta do trecho que casou, não do começo (âncora levada
    // do texto cru para o normalizado; semAcento preserva o comprimento na grande maioria dos editais).
    const ancora = p.ancora > 0 ? normalizar(p.texto.slice(0, p.ancora)).length : -1;
    const inicio = texto.length > restante && ancora > 0 ? Math.max(0, Math.min(ancora - 800, texto.length - restante)) : 0;
    const trecho = texto.slice(inicio, inicio + restante);
    if (trecho.length < texto.length) cortou = true;
    fontes.push({ ...p, texto: trecho }); restante -= trecho.length;
  }
  fontes.sort((a, b) => a.ordem - b.ordem);
  return { fontes, selecaoParcial: cortou || fontes.length < paginas.length };
}

function clausulasPagamento(texto, pergunta) {
  if (!/pagamento|liquida[cç][aã]o/i.test(pergunta) || /banco|ag[eê]ncia|conta (?:banc[aá]ria|corrente)/i.test(pergunta)) return null;
  const clausulas = clausulasDaFonte(texto);
  const ancoras = clausulas.filter((c) => /pagamento ser[aá] efetuado|prazo de \d+(?:\s*\([^)]*\))? dias [uú]teis para (?:fins de )?liquida[cç][aã]o/i.test(c.texto));
  if (!ancoras.length) return null;
  // Inclui o capítulo inteiro para conservar condições e exceções junto dos prazos.
  const grupos = new Set(ancoras.map((c) => JSON.stringify([c.documento, c.numero.split('.')[0]])));
  return clausulas.filter((c) => grupos.has(JSON.stringify([c.documento, c.numero.split('.')[0]])));
}

function responderPagamento(texto, pergunta) {
  const trechos = clausulasPagamento(texto, pergunta);
  if (!trechos) return null;
  return 'Trechos das regras de pagamento, separados por fonte. Confira com o órgão o alcance de cada regra; não foi escolhida uma regra de prevalência.\n\n' +
    trechos.map((c) => `${c.texto}\n[${c.documento}${c.pagina ? `, página ${c.pagina}` : ''}, cláusula ${c.numero}]`).join('\n\n');
}

// Mesmas cláusulas de responderPagamento, como citações da Plena (resposta sem IA: o texto é o da própria fonte).
function citacoesPagamento(texto, pergunta, numeroControlePNCP) {
  return (clausulasPagamento(texto, pergunta) || []).map((c) => ({ trecho: c.texto, documento: c.documento, pagina: c.pagina || '', clausula: c.numero || '', url: urlDocumentoPncp(numeroControlePNCP, c.documento) }));
}

const NAO_LOCALIZADO = 'Não encontrei no edital a resposta para esta pergunta (nos trechos analisados). Isso não comprova que ela inexista no edital. Confira os documentos oficiais.';

// Confere a saída da IA contra as fontes: null = inválida; [] = não localizado; senão os trechos literais, cada um
// com documento/página/cláusula da FONTE (nunca do texto da IA). Base da resposta em texto e das citações da Plena.
// Forma canônica para comparar a cópia da IA com a fonte: aspas/travessões tipográficos, caixa, espaços e a
// hifenização de quebra de linha ("contra- tação") não mudam o sentido. mapa[i] = posição no texto original.
const EQUIVALENTES = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '´': "'", '`': "'", '–': '-', '—': '-', '‑': '-', '−': '-' };
function canonico(texto) {
  let saida = '';
  const mapa = [];
  for (let i = 0; i < texto.length; i += 1) {
    const original = EQUIVALENTES[texto[i]] || texto[i];
    let c = original.toLowerCase();
    if (c.length !== 1) c = original;
    if (/\s/.test(c)) {
      if (!saida || saida.endsWith(' ')) continue;
      if (saida.endsWith('-') && /\p{L}/u.test(saida.at(-2) || '')) { saida = saida.slice(0, -1); mapa.pop(); continue; }
      c = ' ';
    }
    saida += c; mapa.push(i);
  }
  return { texto: saida, mapa };
}

// Omissão que esconde negação ou ressalva inverte o sentido: "Não será exigida garantia" citado como
// "... não ... exigida garantia" exibiria "exigida garantia" (QA 02/12/2026).
const RESSALVA = /(?<!\p{L})(?:n[aã]o|nem|salvo|exceto|vedad[oa]s?|proibid[oa]s?|sem)(?!\p{L})/u;
// Antes do trecho, na mesma frase, só a negação direta: "sem prejuízo de..." antes do prazo não o inverte.
const NEGACAO = /(?<!\p{L})(?:n[aã]o|nem|vedad[oa]s?|proibid[oa]s?)(?!\p{L})/u;
const MAX_OMISSAO = 300;

// Localiza o trecho da IA na fonte e devolve o texto ORIGINAL da fonte (nunca a redação da IA). Reticências
// separam partes, que precisam aparecer na ordem, a no máximo MAX_OMISSAO caracteres uma da outra; as
// omissões ficam marcadas com […].
function trechoNaFonte(trecho, fonte, base = canonico(fonte)) {
  const pedacos = trecho.split(/\s*(?:\(\s*\.\.\.\s*\)|\[\s*(?:\.\.\.|…)\s*\]|\.\.\.|…)\s*/).map((p) => canonico(p).texto.trim());
  const cortaInicio = pedacos[0] === '', cortaFim = pedacos.length > 1 && pedacos.at(-1) === '';
  const partes = pedacos.filter((p, i) => p || (i > 0 && i < pedacos.length - 1));
  // Parte curta ("não", "salvo") não é conferível sozinha e é justamente a que muda o sentido.
  if (!partes.length || partes.some((p) => p.length < 15)) return null;
  const achados = [];
  let desde = -1;
  for (let parte of partes) {
    let inicio = base.texto.indexOf(parte, Math.max(desde, 0));
    // Pontuação da borda trocada pelo modelo ("dias." onde a fonte tem "dias;") não muda o trecho.
    if (inicio < 0) { parte = parte.replace(/^[.,;:"'-]+\s*|\s*[.,;:"'-]+$/g, ''); inicio = parte.length >= 15 ? base.texto.indexOf(parte, Math.max(desde, 0)) : -1; }
    if (inicio < 0) return null;
    if (desde < 0) {
      const frase = base.texto.slice(Math.max(0, inicio - 150), inicio).split(/[.;!?]\s/).at(-1);
      if (NEGACAO.test(frase)) return null;
    } else {
      const omitido = base.texto.slice(desde, inicio);
      if (omitido.length > MAX_OMISSAO || RESSALVA.test(omitido)) return null;
    }
    achados.push(fonte.slice(base.mapa[inicio], base.mapa[inicio + parte.length - 1] + 1));
    desde = inicio + parte.length;
  }
  return `${cortaInicio ? '[…] ' : ''}${achados.join(' […] ')}${cortaFim ? ' […]' : ''}`;
}

function lerJson(texto) {
  const limpo = texto.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(limpo); } catch (_) { /* Modelos às vezes cercam o JSON de uma frase. */ }
  try { return JSON.parse(limpo.slice(limpo.indexOf('{'), limpo.lastIndexOf('}') + 1)); } catch (_) { return null; }
}

// A mesma resposta é conferida três vezes (validar do provedor, texto e citações): a forma canônica de cada
// fonte é calculada uma vez só. Percorrer a fonte letra a letra pesa na CPU do Cloudflare grátis.
const CANONICOS = new WeakMap();
function evidenciasValidadas(texto, fontes) {
  if (typeof texto !== 'string' || texto.length > 30000) return null;
  const dados = lerJson(texto);
  if (!dados || typeof dados.naoLocalizado !== 'boolean' || !Array.isArray(dados.evidencias)) return null;
  if (dados.naoLocalizado) return dados.evidencias.length ? null : [];
  // Um trecho mal copiado não derruba os demais: só os conferidos na própria fonte citada aparecem.
  const itens = [];
  for (const e of dados.evidencias.slice(0, 6)) {
    const fonte = fontes.find((f) => f.id === e?.id);
    if (!fonte || typeof e.trecho !== 'string' || e.trecho.length > 3500) continue;
    if (!CANONICOS.has(fonte)) CANONICOS.set(fonte, canonico(fonte.texto));
    const trecho = trechoNaFonte(normalizar(e.trecho), fonte.texto, CANONICOS.get(fonte));
    if (trecho) itens.push({ trecho, documento: fonte.documento, pagina: fonte.pagina || '', clausula: fonte.numero || '' });
  }
  return itens.length ? itens : null;
}
const rotuloFonte = (c) => `${c.documento}${c.pagina ? `, página ${c.pagina}` : ''}${c.clausula ? `, cláusula ${c.clausula}` : ''}`;

function formatarRespostaDocumental(texto, fontes) {
  const itens = evidenciasValidadas(texto, fontes);
  if (!itens) return null;
  if (!itens.length) return NAO_LOCALIZADO;
  return `Trechos localizados para sua pergunta:\n\n${[...new Set(itens.map((c) => `${c.trecho}\n[${rotuloFonte(c)}]`))].join('\n\n')}`;
}

// Link oficial do arquivo no PNCP a partir do rótulo "Título (#3)" que buscarTextoEdital grava na fonte.
function urlDocumentoPncp(numeroControlePNCP, documento) {
  const id = /^(\d{14})-\d+-(\d+)\/(\d{4})$/.exec(String(numeroControlePNCP || ''));
  const seq = /\(#(\d{1,4})\)/.exec(String(documento || ''));
  return id && seq ? `https://pncp.gov.br/pncp-api/v1/orgaos/${id[1]}/compras/${id[3]}/${Number(id[2])}/arquivos/${seq[1]}` : null;
}

// Citações estruturadas para a Plena: montadas aqui, no servidor, a partir das fontes validadas.
function citacoesDocumentais(texto, fontes, numeroControlePNCP) {
  const itens = evidenciasValidadas(texto, fontes) || [];
  const vistos = new Set();
  return itens.filter((c) => !vistos.has(c.trecho) && vistos.add(c.trecho))
    .map((c) => ({ ...c, url: urlDocumentoPncp(numeroControlePNCP, c.documento) }));
}

// Saída sem IA da comparação com o TR. A IA não consegue copiar literal de tabela (o extrator quebra as colunas)
// e a conferência recusava toda citação: Tabatinga 026/2026, 27/12/2026, virava erro. Aqui o trecho é o texto da
// própria fonte, na página onde o nome de cada item da linha "Itens:" aparece (no máximo 1 trecho por item).
function trechosDosItens(pergunta, fontes, numeroControlePNCP) {
  const nomes = String(pergunta.match(NOMES_DE_ITENS)?.[1] || '').split(';').map((n) => semAcento(n).trim().split(/\s+/)[0]).filter((n) => n && n.length >= 3);
  const saida = [];
  for (const nome of [...new Set(nomes)].slice(0, 5)) {
    const re = new RegExp(`(?<!\\p{L})${escaparRegex(nome)}(?!\\p{L})`, 'u');
    for (const f of fontes) {
      // semAcento preserva o comprimento (letra acentuada composta vira letra + marca, e a marca sai).
      const i = semAcento(f.texto).search(re);
      if (i < 0) continue;
      const trecho = f.texto.slice(Math.max(0, i - 120), i + 900).trim();
      saida.push({ trecho: `${i > 120 ? '[…] ' : ''}${trecho}${i + 900 < f.texto.length ? ' […]' : ''}`, documento: f.documento, pagina: f.pagina || '', clausula: f.numero || '', url: urlDocumentoPncp(numeroControlePNCP, f.documento) });
      break;
    }
  }
  return saida;
}

// Aviso da saída sem IA: o motivo muda o texto. invalida = a IA respondeu mas a citação não conferiu com a fonte;
// sem isso, a IA nem respondeu (indisponível, tempo esgotado, todos os provedores falharam).
function avisoTrechosSemIa(invalida) {
  return invalida
    ? 'A IA não conseguiu copiar o texto literal do TR (tabela). Abaixo, a parte do documento onde cada item aparece: confira quantidade, unidade, descrição e marca.'
    : 'A IA não respondeu agora. Abaixo, a parte do documento onde cada item aparece: confira quantidade, unidade, descrição e marca.';
}

function avisosDeCobertura(leituraParcial, selecaoParcial, naoLidos = [], informativos = []) {
  const avisos = [];
  if (leituraParcial) avisos.push('Atenção: a leitura dos documentos é parcial. Confira também o material não lido.');
  // O nome do que não foi lido: o cliente precisa saber qual anexo abrir à mão (divergência TR × sistema).
  const lista = Array.isArray(naoLidos) ? naoLidos.map(String).filter(Boolean) : [];
  if (lista.length) avisos.push(`Não lido automaticamente: ${lista.slice(0, 5).join('; ')}${lista.length > 5 ? `; e mais ${lista.length - 5}` : ''}.`);
  const apoio = Array.isArray(informativos) ? informativos.map(String).filter(Boolean) : [];
  if (apoio.length) avisos.push(`Também havia (planilha/desenho, não lido): ${apoio.slice(0, 3).join('; ')}.`);
  if (selecaoParcial) avisos.push('Esta resposta usa uma seleção de trechos da fonte armazenada; não equivale à análise integral do edital.');
  return avisos;
}

function avisarCobertura(resposta, leituraParcial, selecaoParcial) {
  return [...avisosDeCobertura(leituraParcial, selecaoParcial), resposta].join('\n\n');
}

module.exports = { trechosDosItens, avisoTrechosSemIa, prepararFontesPergunta, responderPagamento, citacoesPagamento, formatarRespostaDocumental, citacoesDocumentais, urlDocumentoPncp, avisosDeCobertura, avisarCobertura };
