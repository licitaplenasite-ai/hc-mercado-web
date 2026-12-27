// Conserva as cláusulas operacionais da fonte: a síntese da IA não pode apagar
// documentos ou condições de participação porque acabou seu orçamento de tokens.
function limparLinhas(texto) {
  const linhas = texto.split(/\r?\n/).map((linha) => linha.replace(/[ \t]+/g, " ").trim());
  const repeticoes = new Map();
  for (const linha of linhas) if (linha) repeticoes.set(linha, (repeticoes.get(linha) || 0) + 1);
  return linhas.filter((linha) => !/^(Folha:|Código verificador:|A autenticidade deste documento|https:\/\/edoc\.)/i.test(linha) &&
    !(repeticoes.get(linha) >= 4 && !/^\d+[.)]|^\[Página|^---/.test(linha)));
}

function categoriaSecao(titulo) {
  if (/habilita[cç][aã]o|regularidade fiscal|qualifica[cç][aã]o t[eé]cnica|econ[oô]mico.?financeira/i.test(titulo)) return "documentosHabilitacao";
  if (/credenciamento|representa[cç][aã]o do licitante/i.test(titulo)) return "documentosCredenciamento";
  if (/proposta|cadastramento|amostra|cat[aá]logo|an[aá]lise da ficha|ficha t[eé]cnica|apresenta[cç][aã]o.*document/i.test(titulo)) return "requisitosProposta";
  if (/declara[cç][oõ][eẽ]s|declara[cç][aã]o|formul[aá]rio/i.test(titulo)) return "declaracoesExigidas";
  return null;
}

function numeroDaClausula(linha) {
  if (/^\d{1,2}[./]\d{1,2}[./]\d{4}\b|^\d[\d.]*,\d{2}\b/.test(linha)) return null;
  return linha.match(/^(\d+(?:\.\d+)*)(?:\.\s*|\s*[-–]\s*|\s+)([A-Za-zÀ-ÿ].*)$/);
}

function clausulasDaFonte(texto) {
  const clausulas = [];
  let documento = "Documento oficial", pagina = "", atual, secao = "";
  for (const linha of limparLinhas(texto)) {
    const doc = linha.match(/^--- (.+) ---$/);
    if (doc) { documento = doc[1]; pagina = ""; atual = null; secao = ""; continue; }
    const pg = linha.match(/^\[Página (\d+)\]$/);
    if (pg) { pagina = pg[1]; continue; }
    // A quebra de página pode continuar a cláusula; um novo anexo/título não.
    if (/^(?:(?:ANEXO|AP[EÊ]NDICE)\s+[IVX\d]+\b|CL[AÁ]USULA\s+[^:–-]+[:–-]|MINUTA\s+(?:DE\s+)?CONTRATO\b|TERMO\s+DE\s+REFER[EÊ]NCIA\s*$)/i.test(linha)) {
      atual = null; secao = linha; continue;
    }
    const numero = numeroDaClausula(linha);
    if (numero) {
      if (!numero[1].includes(".") || numero[2].length < 150 && numero[2] === numero[2].toUpperCase()) secao = linha;
      atual = { numero: numero[1], documento, pagina, secao, texto: linha };
      clausulas.push(atual);
    } else if (atual && linha) atual.texto += ` ${linha}`;
  }
  return clausulas;
}

function completarDossieDaFonte(estrutura, texto) {
  estrutura.pendenciasParaConferencia ||= [];
  estrutura.entregaExecucao ||= {};
  const outrasExistentes = estrutura.outrasInformacoesRelevantes || [];
  const textoItem = (item) => typeof item === "string" ? item : item?.texto || "";
  const clausulas = clausulasDaFonte(texto);
  const formatar = (item) => `${item.texto} [${item.documento}${item.pagina ? `, página ${item.pagina}` : ""}${item.numero ? `, cláusula ${item.numero}` : ""}]`;
  const juntar = (itens) => [...new Set(itens.map(formatar))].join("\n") || "Não informado";
  const categorias = ["documentosCredenciamento", "requisitosProposta", "documentosHabilitacao", "declaracoesExigidas"];
  // A condição do caput acompanha o subitem, sem transformá-la em exigência
  // universal. As cláusulas e suas referências continuam literais.
  for (const categoria of categorias) estrutura[categoria] = (estrutura[categoria] || []).map((item) => {
    const corpo = textoItem(item);
    const numero = corpo.match(/^(\d+(?:\.\d+)+)\./)?.[1];
    const pai = numero?.split(".").slice(0, -1).join(".");
    const documento = corpo.match(/\[([^,\]]+)/)?.[1];
    const fontes = clausulas.filter((clausula) => clausula.numero === pai && clausula.documento === documento && /\b(?:se|caso|quando|vencedor|vencedora)\b/i.test(clausula.texto));
    if (fontes.length !== 1 || corpo.includes(fontes[0].texto)) return item;
    const completo = `${corpo} Condição de aplicação: ${formatar(fontes[0])}`;
    return typeof item === "string" ? completo : { ...item, texto: completo };
  });
  const temas = /quantidades? constantes|quantitativos|ades[aã]o|sess[aã]o p[uú]blica|participa[cç][aã]o|cons[oó]rcio|subcontrata|recursos?|impugna[cç]|esclarecimento|adjudica|homologa|contrata[cç][aã]o|recebimento|entrega|garantia|pagamento|ficha t[eé]cnica|fichas t[eé]cnicas|parentesco|obriga[cç][oõ]es da contratada/i;
  const existentes = categorias.flatMap((categoria) => (estrutura[categoria] || []).map(textoItem));
  const complementos = clausulas.filter((item) => temas.test(item.secao) || temas.test(item.texto))
    .filter((item) => !existentes.some((existente) => existente.includes(item.texto)));
  estrutura.outrasInformacoesRelevantes = complementos.map(formatar);
  const modelos = paginasDaFonte(texto).filter((pagina) => /parentesco/i.test(pagina.texto) && /estado civil|nacionalidade|graus de parentesco|portador|quadro\s+societ[aá]rio|consangu[ií]neo|afinidade/i.test(pagina.texto));
  if (modelos.length) estrutura.anexosDeclaracoes = modelos.map((pagina) => `Modelo/referência de parentesco: ${pagina.texto.trim()} [${pagina.documento}${pagina.pagina ? `, página ${pagina.pagina}` : ""}]`).join("\n");
  const pagamentos = clausulas.filter((item) => /pagamento/i.test(item.secao) || /pagamento ser[aá] efetuado/i.test(item.texto));
  if (pagamentos.length) estrutura.condicoesPagamento = juntar(pagamentos);
  const reposicao = clausulas.filter((item) => /substitui|substitu[iíçc]/i.test(item.texto) && /defeit|avari|inadequad|n[aã]o corresponder/i.test(item.texto) && !estrutura.entregaExecucao.condicoes?.includes(item.texto));
  if (reposicao.length) estrutura.entregaExecucao.condicoes = [estrutura.entregaExecucao.condicoes, juntar(reposicao)].filter((valor) => valor && valor !== "Não informado").join("\n");
  const garantia = clausulas.filter((item) => !/garantia contratual (?:dos? bens|do produto)|fabricante/i.test(item.texto) && /garantia (?:contratual|da contrata[cç][aã]o)|garantia de execu[cç][aã]o/i.test(item.texto));
  if (garantia.length) estrutura.garantias = { ...estrutura.garantias, contrato: juntar(garantia) };
  const subcontratacao = clausulas.filter((item) => /subcontrata/i.test(item.secao));
  if (subcontratacao.length) estrutura.analiseCritica = { ...estrutura.analiseCritica, permiteSubcontratacao: juntar(subcontratacao.map(reduzirJustificativa).filter(Boolean)) };
  const prazosIncompletos = clausulas.filter((item) => /XX\s*\/\s*XX|_{2,}\s*\//i.test(item.texto) && /prazo|dia|ficha/i.test(item.texto));
  if (prazosIncompletos.length) estrutura.pendenciasParaConferencia.push(`Há prazo sem preenchimento em documento oficial; não o utilize como data válida. Confronte com o calendário do edital: ${juntar(prazosIncompletos)}`);
  const remissoes = clausulas.filter((item) => /declara[cç][aã]o/i.test(item.texto) && /microempresa|pequeno porte|ME\s*\/\s*EPP/i.test(item.texto));
  for (const item of remissoes) {
    const alvo = item.texto.match(/subitem\s+(\d+(?:\.\d+)+)/i)?.[1];
    const destino = clausulas.find((clausula) => clausula.documento === item.documento && clausula.numero === alvo);
    if (destino && /integridade/i.test(destino.texto) && !/microempresa|pequeno porte/i.test(destino.texto)) estrutura.pendenciasParaConferencia.push(`Remissão divergente: ${formatar(item)} O subitem citado trata de integridade: ${formatar(destino)}. Solicite esclarecimento ao órgão.`);
  }
  const camposExibidos = [estrutura.condicoesPagamento, estrutura.entregaExecucao.condicoes, estrutura.garantias?.contrato, estrutura.analiseCritica?.permiteSubcontratacao, estrutura.anexosDeclaracoes].filter(Boolean);
  const unicos = new Map();
  for (const item of complementos.map(reduzirJustificativa).filter(Boolean)) {
    if (camposExibidos.some((campo) => campo.includes(item.texto))) continue;
    const chave = item.texto.replace(/^\d+(?:\.\d+)*\.\s*/, "").replace(/\s+/g, " ").trim();
    const anterior = unicos.get(chave);
    const referencia = `[${item.documento}${item.pagina ? `, página ${item.pagina}` : ""}, cláusula ${item.numero}]`;
    unicos.set(chave, anterior ? `${anterior} ${referencia}` : formatar(item));
  }
  estrutura.outrasInformacoesRelevantes = [...new Set([...outrasExistentes, ...unicos.values()])];
  estrutura.pendenciasParaConferencia = [...new Set(estrutura.pendenciasParaConferencia)];
  return estrutura;
}

function reduzirJustificativa(item) {
  // Seções jurídicas explicativas não são tarefas do licitante. Conservamos a
  // decisão específica deste certame, com a sentença inteira e suas condições.
  if (/^\d+\s+de\s+\w+\s+de\s+\d{4}|^\d+\.\s*AUTORIZADO POR:/i.test(item.texto)) return null;
  if (/justificativa|fundamenta[cç][aã]o da contrata[cç][aã]o/i.test(item.secao)) return null;
  if (/cons[oó]rcio|subcontrata[cç][aã]o/i.test(item.secao) && /doutrinador|ac[oó]rd[aã]o|de acordo com o art|sobre o tema/i.test(item.texto)) {
    const sentencas = item.texto.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ý])/u);
    const decisao = sentencas.filter((sentenca) => /(?:presente|esse|este) (?:procedimento|certame|licita[cç][aã]o)|fica vedad[oa]/i.test(sentenca));
    if (decisao.length) return { ...item, texto: `${item.numero}. ${decisao.join(" ")}` };
  }
  return item;
}

function paginasDaFonte(texto) {
  const paginas = [];
  const semPaginas = new Set(texto.split(/(?=^--- .+ ---$)/m).filter((parte) => !/^\[Página \d+\]$/m.test(parte)).map((parte) => parte.match(/^--- (.+) ---$/m)?.[1]));
  let documento = "Documento oficial", atual, minuta = false;
  for (const linha of texto.split(/\r?\n/)) {
    const limpa = linha.trim();
    const doc = limpa.match(/^--- (.+) ---$/);
    if (doc) { documento = doc[1]; atual = null; minuta = false; continue; }
    const pg = limpa.match(/^\[Página (\d+)\]$/);
    if (pg) { atual = { documento, pagina: pg[1], minuta, texto: "" }; paginas.push(atual); continue; }
    if (/^ANEXO\s+[IVX\d]+\b/i.test(limpa)) minuta = /MINUTA\s+(?:DE\s+)?CONTRATO/i.test(limpa);
    else if (/^MINUTA\s+(?:DE\s+)?CONTRATO/i.test(limpa)) minuta = true;
    if (semPaginas.has(documento)) {
      const numero = numeroDaClausula(limpa)?.[1];
      if (numero) { atual = { documento, pagina: "", numero, minuta, texto: "" }; paginas.push(atual); }
      else if (/^(?:ANEXO\s+[IVX\d]+\b|MINUTA\s+(?:DE\s+)?CONTRATO)/i.test(limpa)) atual = null;
    }
    if (atual) { atual.minuta = minuta; atual.texto += ` ${limpa}`; }
  }
  return paginas;
}

function fontesDoDocumento(referencia, fontes) {
  const normalizar = (valor) => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const ref = normalizar(referencia);
  const exatos = fontes.filter((pagina) => ref.includes(normalizar(pagina.documento)));
  if (exatos.length) return exatos;
  if (/\(#\d+\)/.test(referencia)) return [];
  const semSequencial = fontes.filter((pagina) => ref.includes(normalizar(pagina.documento.replace(/\s*\(#\d+\)\s*$/, ""))));
  if (semSequencial.length) return semSequencial;
  return fontes.filter((pagina) => (
    (/edital/i.test(pagina.documento) && /edital/i.test(referencia)) ||
    (/termo.?de.?refer[eê]ncia|^TR\d/i.test(pagina.documento) && /termo.?de.?refer[eê]ncia|\bTR\b/i.test(referencia))
  ));
}

function localizarReferencia(referencia, paginas) {
  const pg = referencia.match(/(?:p[aá]ginas?|p[aá]g\.?|p\.)\s*(\d+)\b/i)?.[1];
  const numero = referencia.match(/(?:cl[aá]usula|item)\s+(\d+(?:\.\d+)*)/i)?.[1];
  if (!pg && !numero) return null;
  const local = (pagina) => pg ? pagina.pagina === pg : !pagina.pagina && pagina.numero === numero;
  const candidatos = fontesDoDocumento(referencia, paginas.filter(local));
  return candidatos.length === 1 ? candidatos[0] : null;
}

function validarNarrativasContratuais(estrutura, texto) {
  if (!Array.isArray(estrutura.outrasInformacoesRelevantes)) return estrutura;
  const paginas = paginasDaFonte(texto);
  const secoes = [];
  let documento = "Documento oficial", pagina = "", atual;
  for (const linha of limparLinhas(texto)) {
    const doc = linha.match(/^--- (.+) ---$/);
    if (doc) { documento = doc[1]; pagina = ""; atual = null; continue; }
    const pg = linha.match(/^\[Página (\d+)\]$/);
    if (pg) { pagina = pg[1]; continue; }
    if (/^ANEXO\s+[IVX\d]+\b/i.test(linha)) { atual = null; continue; }
    const titulo = linha.match(/^CLÁUSULA\s+([^:–-]+)\s*[:–-]/i)?.[1].trim();
    if (titulo) { atual = { documento, pagina, titulo, texto: linha }; secoes.push(atual); }
    else if (atual && linha) atual.texto += ` ${linha}`;
  }
  const normalizar = (valor) => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const formatar = (secao) => `Minuta contratual — ${secao.texto} [${secao.documento}${secao.pagina ? `, página ${secao.pagina}` : ""}, Cláusula ${secao.titulo}]`;
  estrutura.outrasInformacoesRelevantes = [...new Set(estrutura.outrasInformacoesRelevantes.flatMap((item) => {
    if (typeof item !== "string") return [];
    const referencia = item.match(/\[([^\]]+)\]\s*$/)?.[1];
    if (!referencia) return [item];
    const titulo = referencia.match(/cl[aá]usula\s+([\p{L}]+(?:\s+[\p{L}]+)*)/iu)?.[1];
    const numero = referencia.match(/(?:cl[aá]usula|item)\s+(\d+(?:\.\d+)*)/i)?.[1];
    if (!titulo && !numero) return [item];
    if (!titulo && !localizarReferencia(referencia, paginas)?.minuta) return [item];
    const documentos = fontesDoDocumento(referencia, secoes);
    if (!documentos.length) return [];
    const candidatas = documentos.filter((secao) => titulo ? normalizar(secao.titulo) === normalizar(titulo) : new RegExp(`(?:^|\\s)${numero.replace(/\./g, "\\.")}\\.?\\s`).test(secao.texto));
    if (candidatas.length !== 1 || new Set(documentos.map((secao) => secao.documento)).size !== 1) return candidatas.map(formatar);
    const secao = candidatas[0];
    const resumo = item.replace(/\s*\[[^\]]+\]\s*$/, "");
    return preservarCondicoesQuantificadas([secao], resumo)
      ? [`${resumo} [${secao.documento}${secao.pagina ? `, página ${secao.pagina}` : ""}, Cláusula ${secao.titulo}]`]
      : [formatar(secao)];
  }))];
  return estrutura;
}

function validarFatosDaFonte(estrutura, texto, { campos: camposSelecionados } = {}) {
  const paginas = paginasDaFonte(texto);
  const clausulas = clausulasDaFonte(texto);
  const normalizarAtomico = valor => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const conceitos = { "detalhes.exigeAmostra": /amostra/i, "detalhes.exigeVisitaTecnica": /visita|vistoria/i,
    "detalhes.garantia": /garantia|cau[cç][aã]o|seguro.?garantia/i, "detalhes.regimeExecucao": /regime|empreitada|pre[cç]o (?:global|unit[aá]rio)/i };
  const narrativas = [];
  for (const [chave, valor] of Object.entries(estrutura)) {
    if (Array.isArray(valor)) continue;
    const objeto = valor && typeof valor === "object" ? valor : estrutura;
    const campos = objeto === estrutura ? [chave] : Object.keys(objeto);
    for (const campo of campos) {
      if (typeof objeto[campo] !== "string") continue;
      const caminho = objeto === estrutura ? campo : `${chave}.${campo}`;
      if (camposSelecionados && !camposSelecionados.includes(caminho)) continue;
      const partes = objeto[campo].split(/\n(?=Referência \d+:)/).map((parte) => parte.replace(/^Referência \d+:\s*/, ""));
      const validas = partes.filter((parte) => {
        if (/_{3,}|\.{4,}/.test(parte)) return false;
        const referencia = parte.match(/\[([^\]]+)\]\s*$/)?.[1];
        if (!referencia) return !conceitos[caminho];
        const pagina = localizarReferencia(referencia, paginas);
        if (!pagina) return false;
        const numeroClausula = referencia.match(/(?:cl[aá]usula|item)\s+(\d+(?:\.\d+)*)/i)?.[1];
        if (numeroClausula && !fontesDoDocumento(referencia, clausulas).some(c => c.numero === numeroClausula && (!pagina.pagina || c.pagina === pagina.pagina))) return false;
        const atomico = parte.replace(/\[[^\]]+\]/g, "").trim();
        if (caminho === "detalhes.valorEstimado") {
          const valor = atomico.replace(/^R\$\s*/, "").replace(/\s/g, "");
          const numero = n => Number(n.replace(/[.,]+$/, "").replace(/\.(?=\d{3}(?:[.,]|$))/g, "").replace(",", "."));
          if (!/^\d[\d.,]*$/.test(valor) || !(pagina.texto.match(/\d[\d.,]*/g) || []).some(n => numero(n) === numero(valor))) return false;
        }
        if (["identificacao.numero", "identificacao.modalidade"].includes(caminho)) {
          const valor = normalizarAtomico(atomico), fonte = normalizarAtomico(pagina.texto);
          if (caminho === "identificacao.modalidade" && !/^(?:(?:pregao|concorrencia|leilao)(?: eletronico| eletronica| presencial)?|dispensa(?: de licitacao| eletronica| presencial)?|inexigibilidade(?: de licitacao)?|credenciamento|concurso|dialogo competitivo|tomada de precos|convite|pre qualificacao|manifestacao de interesse|licitacao dispensada)$/.test(valor)) return false;
          if (caminho === "identificacao.numero" && !/^[A-Z\d][A-Z\d./_-]*$/i.test(atomico)) return false;
          const numeroSimples = caminho === "identificacao.numero" && /^\d+$/.test(valor);
          if (numeroSimples ? !(pagina.texto.match(/\d+/g) || []).some(n => Number(n) === Number(valor)) : !(` ${fonte} `).includes(` ${valor} `)) return false;
        }
        if (pagina.minuta) { narrativas.push(`Minuta contratual: ${parte}`); return false; }
        return !conceitos[caminho] || (conceitos[caminho].test(parte.replace(/\[[^\]]+\]/g, "")) && conceitos[caminho].test(pagina.texto));
      });
      objeto[campo] = validas.join("\n") || "Não informado";
    }
  }
  if (narrativas.length) estrutura.outrasInformacoesRelevantes = [...new Set([...(estrutura.outrasInformacoesRelevantes || []), ...narrativas])];
  if (!camposSelecionados) validarNarrativasContratuais(estrutura, texto);
  return estrutura;
}

function aplicarPrazosDaFonte(estrutura, texto) {
  const clausulas = clausulasDaFonte(texto);
  const formatar = (item) => `${item.texto} [${item.documento}${item.pagina ? `, página ${item.pagina}` : ""}]`;
  const juntar = (itens) => [...new Set(itens.map(formatar))].join("\n") || "Não informado";
  const esclarecimentos = clausulas.filter((item) => /solicitar esclarecimentos|pedidos? de esclarecimento/i.test(item.texto) &&
    /\b(?:at[eé]|anteced[eê]ncia|antes)\b.*\b(?:dias?|abertura|sess[aã]o)|\b\d+\s*\([^)]*\)\s*dias?\b/i.test(item.texto) &&
    !/responder[aá]|resposta\s+(?:aos?\s+pedidos?|[àa]\s+impugna[cç][aã]o)|desconsiderar[aá]/i.test(item.texto));
  const impugnacoes = clausulas.filter((item) => /impugnar|impugna[cç][oõ]es dever[aã]o ser enviadas/i.test(item.texto) &&
    /dias? [uú]teis antes|exclusivamente atrav[eé]s/i.test(item.texto) && !/resposta|decidir/i.test(item.texto));
  estrutura.prazos = { ...estrutura.prazos, limiteEsclarecimentos: juntar(esclarecimentos), limiteImpugnacao: juntar(impugnacoes) };
  // A entrega contratual tem objeto material/serviço explícito. Fichas, amostras
  // e propostas são etapas do certame, mesmo quando usam a palavra "entrega".
  const entregas = clausulas.filter((item) => /prazo de entrega (?:do objeto|dos materiais|dos bens|dos produtos)|(?:bens|materiais|produtos) (?:dever[aã]o ser|ser[aã]o) entregues|a entrega (?:do objeto|dos materiais|dos bens|dos produtos) (?:ser[aá]|dar-se-[aá])|execu[cç][aã]o dos servi[cç]os (?:ser[aá]|dever[aá])/i.test(item.texto) &&
    !/fichas? t[eé]cnicas?|amostras?|propostas?|infra[cç][oõ]es|retardamento/i.test(item.texto));
  const contexto = clausulas.filter((item) => entregas.some((origem) => item.documento === origem.documento &&
    item.secao === origem.secao && (item === origem || item.numero.startsWith(`${origem.numero}.`))));
  const prazo = entregas.filter((item) => /prazo|\bdias?\b|\bmeses\b|assinatura|ordem de/i.test(item.texto));
  const local = contexto.filter((item) => /local de entrega|endere[cç]o|(?:Rua|Avenida|Av\.)\s/i.test(item.texto));
  estrutura.entregaExecucao = { prazo: juntar(prazo), local: juntar(local), condicoes: juntar(contexto) };
  estrutura.detalhes = { ...estrutura.detalhes, prazoEntrega: juntar(prazo) };
  return estrutura;
}

// Auditoria 27/12/2026 (textos reais). Seção de sanções descreve punição, não pedido à empresa ("deixar de apresentar
// amostra"). Disputa/lances/julgamento NÃO entram: "7.5. O primeiro colocado deverá apresentar amostra" mora lá.
// Negação ("Não será exigida amostra") não é exigência.
const SECAO_SEM_EXIGENCIA = /san[cç](?:[aã]o|[oõ]es)|infra[cç](?:[aã]o|[oõ]es)|penalidade/i;
const NEGACAO_EXIGENCIA = /\bn[aã]o\s+(?:ser[aá]o?|h[aá]ver[aá]|[eé]|s[aã]o|constituir[aá])\s+(?:exig|necess[aá]ri|obrigat[oó]ri|solicitad|requerid|requisito)/i;
// ME/EPP exclusiva por item e cota reservada decidem quem pode disputar o item: viram exigência mesmo fora da habilitação.
// Só com itens/lotes numerados, "licitação exclusiva" ou cota: "no item exclusivo para…" sem número é texto padrão.
// "exclusivamente" não conta; "não for exclusiva" também não. Usado também por _exigencias.js.
const ME_EPP_CONTEXTO = String.raw`exclusiv[ao]s?\s+(?:para\s+|[àa]\s+|de\s+)?(?:a\s+)?(?:participa[cç][aã]o\s+(?:de\s+|d[ao]s?\s+)?)?(?:\bme\b|epp\b|microempresas?|empresas?\s+de\s+pequeno\s+porte|pequeno\s+porte)`;
const ITENS_NUMERADOS = String.raw`(?:ite(?:m|ns)|lotes?)\s+(?:n[º°o.]*\s*)?\d[\d\s,e]*`;
const ME_EPP_EXCLUSIVA_RE = new RegExp(`${ITENS_NUMERADOS}[^.;]{0,60}${ME_EPP_CONTEXTO}|${ME_EPP_CONTEXTO}[^.;]{0,40}${ITENS_NUMERADOS}|licita[cç][aã]o\\s+(?:[eé]\\s+)?${ME_EPP_CONTEXTO}|cota\\s+(?:reservada|de\\s+at[eé]\\s+25\\s*%)`, "i");
const ME_EPP_EXCLUSIVA = { source: ME_EPP_EXCLUSIVA_RE.source,
  test: (t) => ME_EPP_EXCLUSIVA_RE.test(t) && !/\bn[aã]o\s+(?:for\s+|forem\s+|ser[aá]o?\s+|[eé]\s+)?exclusiv/i.test(t) };
// Tema forte fora da seção de habilitação (visita, garantia, atestado, índice contábil) também é pedido à empresa,
// desde que a mesma frase peça algo e não fale de custo, rescisão, foro ou multa (cláusulas da minuta).
const TEMA_FORTE = /amostra|visita\s+t[eé]cnica|vistoria|garantia\s+(?:contratual|de\s+execu|da\s+proposta|de\s+proposta|de\s+participa)|atestado|[ií]ndices?\s+(?:cont[aá]be|de\s+liquidez|financeir)|liquidez\s+(?:geral|corrente)|solv[eê]ncia|patrim[oô]nio\s+l[ií]quido/i;
// Negação total = "não será exigid…" até a vírgula, continuando por ", nem …". Negação com restrição ("para ME",
// "das ME e EPP", "do item 3") não é total: a exigência continua para os demais.
const RESTRICAO_NEGACAO = /(?:para|das|dos|do|da|de|aos|[àa]s)\s+(?:as\s+|os\s+|a\s+|o\s+)?(?:\bme\b|epp\b|microempresas?|empresas?\s+de\s+pequeno|pequeno\s+porte|ite(?:m|ns)\b|lotes?\b)/i;
const NEGACAO_ATE_VIRGULA = new RegExp(`${NEGACAO_EXIGENCIA.source}[^.;,]*(?:,\\s*nem\\b[^.;,]*)*`, "gi");
const semNegacoesTotais = (texto) => texto.replace(NEGACAO_ATE_VIRGULA, (trecho) => (RESTRICAO_NEGACAO.test(trecho) ? trecho : " "));
// "Não serão aceitas propostas sem amostra" e "sob pena de desclassificação" pedem algo, mesmo sem "deverá".
const AFIRMACAO = /dever[aá]|dever[aã]o|devendo|exigid|obrigat[oó]ri|comprova|no\s+m[ií]nimo|sob\s+pena|n[aã]o\s+ser[aã]o?\s+aceit[ao]s?\b[^.;]{0,80}\bsem\b/i;
function extrairRequisitosOperacionais(texto, identidadeLegada = false) {
  const resultado = { documentosHabilitacao: [], documentosCredenciamento: [], requisitosProposta: [], declaracoesExigidas: [] };
  let documento = "Documento oficial", pagina = "", categoria = null, raiz = "", bloco = null, excluida = false;
  const guardar = () => {
    if (!bloco) return;
    const conteudo = bloco.linhas.join(" ").replace(/\s+/g, " ").trim();
    if (!identidadeLegada && bloco.excluida) return;
    // Negação que é a cláusula inteira ("Não será exigida amostra") some mesmo dentro de seção com categoria;
    // se a cláusula pede outra coisa depois ("…; deverá apresentar"), fica.
    // A negação vale só até a vírgula: "Não será exigida visita técnica, sendo obrigatória amostra" fica (pela amostra).
    const primeira = conteudo.replace(/^\d+(?:\.\d+)*[.)]?\s*/, "").split(/[.;](?:\s|$)/)[0];
    if (!identidadeLegada && semNegacoesTotais(primeira) !== primeira && !/dever[aá]|dever[aã]o|devendo|obrigat[oó]ri|sob pena|exigid/i.test(semNegacoesTotais(conteudo))) return;
    if (!bloco.categoria && /dever[aá]|dever[aã]o|exigid|apresenta[cç][aã]o|obrigat/i.test(conteudo)) {
      if (/declara[cç][aã]o|declara[cç][oõ]es/i.test(conteudo)) bloco.categoria = "declaracoesExigidas";
      else if (/ficha t[eé]cnica|cat[aá]logo|amostra|proposta reformulada|documentos de habilita[cç][aã]o/i.test(conteudo)) bloco.categoria = "requisitosProposta";
      else if (!identidadeLegada && /dilig[eê]ncia/i.test(conteudo) && /dever[aá] ser atendida/i.test(conteudo)) bloco.categoria = "requisitosProposta";
    }
    if (!identidadeLegada && !bloco.categoria) {
      if (ME_EPP_EXCLUSIVA.test(conteudo)) bloco.categoria = "requisitosProposta";
      // Só as 3 primeiras frases: o bloco sem numeração seguinte (ex.: ETP depois da minuta) não é a cláusula.
      else if (conteudo.replace(/^\d+(?:\.\d+)*[.)]?\s*/, "").split(/[.;](?:\s|$)/).slice(0, 3).some((frase) => TEMA_FORTE.test(frase) && AFIRMACAO.test(frase)
        && !NEGACAO_EXIGENCIA.test(frase) && !/custos?\b|despesas?|[oô]nus|rescis|\bforo\b|multa|penalidade|ap[oó]s a contrata/i.test(frase))) {
        bloco.categoria = /atestado|[ií]ndice|liquidez|solv[eê]ncia|patrim[oô]nio/i.test(conteudo) ? "documentosHabilitacao" : "requisitosProposta";
      }
    }
    if (!bloco.categoria) return;
    if (conteudo.length < 6) return;
    const item = `${conteudo} [${bloco.documento}${bloco.pagina ? `, página ${bloco.pagina}` : ""}]`;
    resultado[bloco.categoria].push(item);
    if (bloco.categoria !== "declaracoesExigidas" && !/^\d+(?:\.\d+)*\.\s*Habilita[cç][aã]o Jur[ií]dica\s*:/i.test(conteudo) && /declara(?:ção|ções|r|m)|\bdeclaro\b/i.test(conteudo)) resultado.declaracoesExigidas.push(item);
  };
  for (const linha of limparLinhas(texto)) {
    const doc = linha.match(/^--- (.+) ---$/);
    if (doc) { guardar(); bloco = null; documento = doc[1]; categoria = null; raiz = ""; excluida = false; continue; }
    const pg = linha.match(/^\[Página (\d+)\]$/);
    if (pg) { pagina = pg[1]; continue; }
    const tituloSemNumero = identidadeLegada ? linha.length < 100 && /^(Habilita[cç][aã]o|Qualifica[cç][aã]o|Regularidade fiscal|Credenciamento|Documentos de habilita[cç][aã]o|Declara[cç][oõ]es exigidas)/i.test(linha) && !/[.;]$/.test(linha) : /^(?:Habilita[cç][aã]o(?:\s+(?:Jur[ií]dica|T[eé]cnica|Econ[oô]mico\s*[-–]?\s*Financeira))?|Qualifica[cç][aã]o(?:\s+(?:T[eé]cnica|Econ[oô]mico\s*[-–]?\s*Financeira))?|Regularidade fiscal(?:,\s*social)?(?:\s+e\s+trabalhista)?|Credenciamento|Documentos de habilita[cç][aã]o|Declara[cç][oõ]es exigidas)\s*:?$/i.test(linha);
    if (tituloSemNumero && categoriaSecao(linha)) {
      guardar(); bloco = null; categoria = categoriaSecao(linha); raiz = ""; excluida = false; continue;
    }
    const numero = identidadeLegada ? linha.match(/^(\d+(?:\.\d+)*)(?:\.|\s*[-–])\s+(.+)/) : numeroDaClausula(linha);
    const anexo = /^ANEXO\s+[IVX\d]+/i.test(linha);
    const cabecalho = numero && numero[2].length < 150 && numero[2] === numero[2].toUpperCase() && /[A-ZÀ-Ú]/.test(numero[2]);
    if (numero || anexo) {
      guardar(); bloco = null;
      if (anexo) { categoria = categoriaSecao(linha); raiz = ""; excluida = false; }
      else if ((cabecalho && categoriaSecao(numero[2])) || !numero[1].includes(".")) {
        categoria = categoriaSecao(numero[2]); raiz = numero[1].split(".")[0];
        excluida = !categoria && numero[2].length < 150 && SECAO_SEM_EXIGENCIA.test(numero[2]);
      }
      else if (raiz && numero[1].split(".")[0] !== raiz) { categoria = null; excluida = false; }
      bloco = { categoria, documento, pagina, linhas: [linha], excluida };
    } else if (bloco && linha) bloco.linhas.push(linha);
  }
  guardar();
  for (const chave of Object.keys(resultado)) resultado[chave] = [...new Set(resultado[chave])];
  return resultado;
}

function selecionarAcoesChecklist(requisitos) {
  const saida = Object.fromEntries(Object.keys(requisitos).map((chave) => [chave, []]));
  const vistos = new Map();
  const normalizar = (texto) => texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const chave of ["declaracoesExigidas", "documentosCredenciamento", "documentosHabilitacao", "requisitosProposta"]) {
    for (const item of requisitos[chave] || []) {
      const semReferencia = item.replace(/\s*\[[^\]]+\]$/, "");
      const corpo = semReferencia.replace(/^\d+(?:\.\d+)*\.\s*/, "");
      // Títulos, consequências e atos do órgão não são tarefas a marcar como
      // documentos preparados pelo licitante. Continuam acessíveis no edital.
      const documentoConcreto = /licen[cç]a|alvar[aá]|certid[aã]o|atestado|inscri[cç][aã]o|comprovante|certificado|dever|exigid/i.test(corpo);
      if ((corpo === corpo.toUpperCase() && categoriaSecao(corpo) && !documentoConcreto) || /^(Regularidade Fiscal|Habilitação Econômico|Disposições Gerais)/i.test(corpo)) continue;
      if (/declaração ou documentação falsa|informações inverídicas|comportamento inidôneo|A não.regularização|A ausência de apresentação|A não observância|DA JUSTIFICATIVA|PLANO DE CONTRATAÇÃO/i.test(corpo)) continue;
      if (/^(A aceitação|Após análise|Caberá ao pregoeiro|O CSC|A Comissão|Considera-se|Recebida a Proposta|Durante a análise|Examinada a proposta|No final da sessão|As fichas técnicas aprovadas|Serão considerados|Para efeito de avaliação|A indicação do lance|O desatendimento|Informações complementares|Qualquer dúvida|O credenciamento junto|O credenciamento é o nível básico|O licitante responsabiliza)/i.test(corpo)) continue;
      if (/^(?:A análise de que|Havendo necessidade de avaliação|As fichas técnicas poderão ser abertas|Será classificada|Caso as fichas técnicas não sejam aprovadas|Constatada a existência|O licitante que não encaminhar|Se a documentação de habilitação|Quando ocorrer o fracassado|Havendo licitantes inabilitados|Após a análise da aceitabilidade|Caso a proposta de preços reformulada|O erro no preço total)/i.test(corpo)) continue;
      if (/^(?:O descumprimento|Havendo necessidade de analisar|Será inabilitado|Constatado o atendimento|Na hipótese de o fornecedor não atender|Em qualquer caso, concluída|A consulta (?:aos|no)|Para fins de análise da proposta|Se a proposta ou lance|Encerrada a análise quanto|Havendo necessidade, a sessão|Será desclassificada a proposta|contiver vícios|apresentar preços inexequíveis)/i.test(corpo)) continue;
      if (/(?:gestor|pregoeiro) (?:verificará|examinará)|o órgão diligenciará/i.test(corpo) && !/envio|prazo de|apresenta[cç][aã]o/.test(corpo)) continue;
      if (chave === "requisitosProposta" && /^(Tempo de disputa|Término diário|Para o julgamento e classificação|Os critérios objetivos que ensejarão|Serão desclassificadas|A inexequibilidade|Cadastro Nacional de Empresas|Apresentar fichas técnicas em desconformidade|Apresentar fichas técnicas que reproduzam|Ofertar produto com|Deixar de apresentar|Ofertar a ficha técnica|Não se considerará qualquer oferta)/i.test(corpo)) continue;
      if (/às seguintes declarações\s*:/i.test(corpo)) continue;
      const identidade = normalizar(corpo);
      // Iguais nas duas fontes ou repetidos em categorias aparecem uma vez,
      // acumulando referências. Não fundimos requisitos apenas semelhantes.
      if (vistos.has(identidade)) {
        const anterior = vistos.get(identidade);
        const referencia = item.match(/\[[^\]]+\]$/)?.[0];
        if (referencia && !saida[anterior.chave][anterior.indice].includes(referencia)) saida[anterior.chave][anterior.indice] += ` ${referencia}`;
        continue;
      }
      vistos.set(identidade, { chave, indice: saida[chave].length });
      saida[chave].push(item);
    }
  }
  // Subitens que apenas detalham o mesmo requisito ficam junto dele. Evita
  // transformar cada condição de um atestado ou assinatura em documento novo.
  for (const [chave, itens] of Object.entries(saida)) {
    const agrupados = [];
    for (const item of itens) {
      const numero = item.match(/^(\d+(?:\.\d+)+)\./)?.[1];
      const documento = item.match(/\[([^,\]]+)/)?.[1];
      const pai = numero && agrupados.findLast((anterior) => {
        const numeroPai = anterior.match(/^(\d+(?:\.\d+)+)\./)?.[1];
        const profundidade = chave === "documentosHabilitacao" ? 4 : 2;
        return numeroPai && numeroPai.split(".").length >= profundidade && numero.startsWith(`${numeroPai}.`) &&
          anterior.includes(`[${documento},`) && anterior.length + item.length < 1800;
      });
      if (pai) agrupados[agrupados.indexOf(pai)] += ` Condição: ${item}`;
      else agrupados.push(item);
    }
    saida[chave] = agrupados;
  }
  return saida;
}

function catalogarRequisitos(texto) {
  const requisitos = selecionarAcoesChecklist(extrairRequisitosOperacionais(texto));
  // Jobs já anotados usam a numeração anterior. O parser legado fornece somente
  // identidades: seu conteúdo truncado nunca volta ao checklist. IDs removidos
  // ficam reservados; uma origem ambígua recebe um ID novo, sem herdar sínteses.
  const legado = Object.values(selecionarAcoesChecklist(extrairRequisitosOperacionais(texto, true))).flat();
  const origem = (item) => JSON.stringify([
    item.match(/\[[^\]]+\]/)?.[0] || "",
    item.match(/^(\d+(?:\.\d+)*)(?:\.|\s*[-–])\s/)?.[1] || item,
  ]);
  const anteriores = new Map();
  legado.forEach((item, indice) => {
    const chave = origem(item);
    anteriores.set(chave, anteriores.has(chave) ? null : indice + 1);
  });
  const atuais = Object.entries(requisitos).flatMap(([categoria, itens]) => itens.map((textoItem) => ({ categoria, texto: textoItem })));
  const contagens = new Map();
  for (const item of atuais) contagens.set(origem(item.texto), (contagens.get(origem(item.texto)) || 0) + 1);
  let sequencia = legado.length;
  return atuais.map((item) => {
    const chave = origem(item.texto);
    const numero = contagens.get(chave) === 1 && anteriores.get(chave) || ++sequencia;
    return { id: `R${String(numero).padStart(4, "0")}`, ...item };
  });
}

function marcarRequisitosNaFonte(texto) {
  const identidade = (valor) => valor.replace(/\[[^\]]+\]/g, "").replace(/^\d+(?:\.\d+)*\.\s*/, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const catalogo = catalogarRequisitos(texto);
  const porConteudo = new Map();
  for (const requisito of catalogo) {
    for (const parte of requisito.texto.split(" Condição: ")) {
      const chave = identidade(parte);
      if (!porConteudo.has(chave)) porConteudo.set(chave, []);
      porConteudo.get(chave).push(`${requisito.id} ${requisito.categoria}`);
    }
  }
  const candidatos = new Map();
  for (const item of Object.values(extrairRequisitosOperacionais(texto)).flat()) {
    const marcadores = porConteudo.get(identidade(item));
    if (!marcadores) continue;
    const referencia = item.match(/\[([^\]]+)\]$/)?.[1];
    if (!candidatos.has(referencia)) candidatos.set(referencia, []);
    candidatos.get(referencia).push({ corpo: item.replace(/\s*\[[^\]]+\]$/, "").replace(/\s+/g, " "), marcadores });
  }
  let documento = "Documento oficial", pagina = "";
  // Insere metadados antes da cláusula, sem reescrever sequer um caractere
  // da fonte. O mesmo ID acompanha equivalentes e condições em outras páginas.
  return texto.split(/(?<=\n)/).map((linha) => {
    const limpa = linha.trim().replace(/\s+/g, " ");
    const doc = limpa.match(/^--- (.+) ---$/);
    if (doc) documento = doc[1];
    const pg = limpa.match(/^\[Página (\d+)\]$/);
    if (pg) pagina = pg[1];
    if (!numeroDaClausula(limpa) && !/^ANEXO\s+[IVX\d]+/i.test(limpa)) return linha;
    const referencia = `${documento}${pagina ? `, página ${pagina}` : ""}`;
    const correspondentes = (candidatos.get(referencia) || []).filter((item) => item.corpo.startsWith(limpa));
    const marcadores = [...new Set(correspondentes.flatMap((item) => item.marcadores))];
    return marcadores.length ? `[EXIGÊNCIA ${marcadores.join("; ")}]\n${linha}` : linha;
  }).join("");
}

function preservarCondicoesQuantificadas(fontes, resumo) {
  const normalizar = (valor) => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ");
  const destino = normalizar(resumo);
  for (const fonte of fontes) {
    const origem = normalizar(fonte.texto.replace(/\[[^\]]+\]/g, ""));
    const limites = origem.match(/\b\d{2}\/\d{2}\/\d{4}\b|\b\d+(?:[.,]\d+)?\s*%|\b\d+\s+(?:dias?|horas?|meses|anos?|exercicios?)\b|\b(?:fgts|cndt|inss|cnpj|crc|mei|matriz|filial)\b/g) || [];
    if (limites.some((limite) => !destino.includes(limite))) return false;
    // Uma referência correta não prova que a IA conservou a aplicabilidade.
    // Sem equivalência semântica verificável, conservamos literalmente a oração
    // condicional (ou a cláusula inteira quando oferece alternativas).
    const literal = (valor) => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
    const corpo = literal(fonte.texto.replace(/\[[^\]]+\]/g, "").replace(/^\d+(?:\.\d+)*\.\s*/, ""));
    const condicao = corpo.match(/\b(?:se|salvo|exceto|caso|quando|desde que|em se tratando|na hipotese|somente|apenas|exclusivamente)\b[\s\S]*/)?.[0];
    const alternativa = /\b(?:ou|alternativamente)\b/.test(corpo);
    const exigenciaLiteral = alternativa ? corpo : condicao;
    if (exigenciaLiteral && !literal(resumo).includes(exigenciaLiteral.replace(/[.;\s]+$/, ""))) return false;
  }
  return true;
}

function complementarRequisitos(estrutura, texto) {
  const catalogo = catalogarRequisitos(texto);
  const requisitos = selecionarAcoesChecklist(extrairRequisitosOperacionais(texto));
  let sintetizados = 0;
  for (const [chave, itens] of Object.entries(requisitos)) {
    const fontes = catalogo.filter((fonte) => fonte.categoria === chave);
    const cobertos = new Set();
    const sinteticos = [];
    for (const item of Array.isArray(estrutura[chave]) ? estrutura[chave] : []) {
      if (typeof item !== "string") continue;
      const ids = [...new Set(item.match(/\bR\d{4}\b/g) || [])];
      if (!ids.length || ids.some((id) => !fontes.some((fonte) => fonte.id === id))) continue;
      const citadas = fontes.filter((fonte) => ids.includes(fonte.id));
      if (/^divulgar\s+(?:o\s+)?resultado/i.test(item) && citadas.some((fonte) => /sess[aã]o[\s\S]*para divulgar o resultado/i.test(fonte.texto))) continue;
      const referencias = citadas.map((fonte) => {
        const clausulas = [...fonte.texto.matchAll(/(?:^|Condição: )(\d+(?:\.\d+)+)\./g)].map((m) => m[1]);
        const documentos = [...new Set(fonte.texto.match(/\[[^\]]+\]/g) || [])].join("; ");
        return `${documentos}${clausulas.length ? `, cláusulas ${clausulas.join(", ")}` : ""}`;
      });
      const resumo = item.replace(/\[?R\d{4}(?:\s*[,;]\s*R\d{4})*\]?/g, "").trim();
      let conteudo = resumo.replace(/\[[^\]]+\]/g, "");
      for (const fonte of citadas) {
        for (const referencia of fonte.texto.match(/\[[^\]]+\]/g) || []) {
          const documento = referencia.slice(1, -1).replace(/, página \d+$/, "");
          conteudo = conteudo.split(documento).join("");
        }
      }
      conteudo = conteudo.replace(/(?:páginas?|cláusulas?)\s*[\d.,\s]+/gi, "").replace(/[\s\d.,;:()—-]/g, "");
      // IDs e referências localizam a prova, mas não substituem a exigência.
      // Siglas documentais curtas (CNDT, FGTS) continuam sendo conteúdo útil.
      const siglaDocumental = /^(?:CNDT|FGTS|CPF|CNPJ|CRC)$/i.test(conteudo) && citadas.every((fonte) => new RegExp(`\\b${conteudo}\\b`, "i").test(fonte.texto));
      if ((conteudo.length < 15 && !siglaDocumental) || !preservarCondicoesQuantificadas(citadas, resumo)) continue;
      sinteticos.push(`${resumo} — ${referencias.join("; ")}`);
      for (const id of ids) cobertos.add(id);
    }
    sintetizados += cobertos.size;
    if (itens.length) estrutura[chave] = [...sinteticos, ...fontes.filter((fonte) => !cobertos.has(fonte.id)).map((fonte) => fonte.texto)];
    else estrutura[chave] = [];
  }
  estrutura.coberturaSintese = { requisitosIdentificados: catalogo.length, requisitosSintetizados: sintetizados, requisitosComplementados: catalogo.length - sintetizados };
  const quantitativos = catalogo.filter((item) => item.categoria === "documentosHabilitacao" && /forneceu|fornecido/i.test(item.texto))
    .flatMap((item) => [...item.texto.matchAll(/(\d+(?:[.,]\d+)?)\s*%\s+das\s+quantidades/gi)].map((m) => ({ percentual: m[1], fonte: item.texto })));
  if (new Set(quantitativos.map((item) => item.percentual)).size > 1) {
    const referencias = quantitativos.map((item) => `${item.percentual}% — ${item.fonte.match(/\[[^\]]+\]/)?.[0] || "fonte extraída"}, cláusula ${item.fonte.match(/^\d+(?:\.\d+)*/)?.[0] || "sem número"}`);
    estrutura.pendenciasParaConferencia = [...(estrutura.pendenciasParaConferencia || []),
      `Possível divergência nos quantitativos de fornecimento anterior para habilitação: ${referencias.join("; ")}. Conferir o alcance das cláusulas e esclarecer com o órgão antes de adotar um percentual. Ambos os requisitos foram preservados.`];
  }
  const faltantes = Object.keys(requisitos).filter((chave) => !requisitos[chave].length);
  if (faltantes.length) {
    estrutura.pendenciasParaConferencia = [...(estrutura.pendenciasParaConferencia || []),
      `A extração de cláusulas não identificou todas as etapas (${faltantes.join(", ")}). A ausência de uma lista não confirma dispensa de requisitos.`];
  }
  return estrutura;
}

function prepararContextoResumo(texto, limite = 260000) {
  const fontes = catalogarRequisitos(texto);
  const catalogo = fontes.map((fonte) => `[${fonte.id}] ${fonte.categoria}: ${fonte.texto}`);
  const cabecalho = "CATÁLOGO DE REQUISITOS: cite os IDs entre colchetes nas listas de síntese; preserve condições, alternativas e prazos.\n";
  // O índice aponta para as cláusulas da fonte abaixo, sem reenviar cada uma
  // duas vezes. Requisitos sem número conservam seu texto para identificação.
  const indice = fontes.map((fonte) => {
    const clausulas = [...fonte.texto.matchAll(/(?:^|Condição: )(\d+(?:\.\d+)+)\./g)].map((m) => m[1]);
    const documentos = [...new Set(fonte.texto.match(/\[[^\]]+\]/g) || [])];
    const referencia = clausulas.length ? `${documentos.join("; ")}, cláusulas ${clausulas.join(", ")}` : fonte.texto;
    return `[${fonte.id}] ${fonte.categoria}: ${referencia}`;
  });
  const integral = `${cabecalho}ÍNDICE: leia o conteúdo de cada cláusula na fonte integral; as referências não substituem a leitura.\n${indice.join("\n")}\nFONTE INTEGRAL EXTRAÍDA:\n${texto}`;
  if (integral.length <= limite) return { texto: integral, parcial: false };

  const partes = ["CONTEXTO PARCIAL: nem todas as seções da fonte couberam. Não deduza ausência de exigências; registre esta limitação nas pendências.", cabecalho];
  let ocupado = partes.join("\n").length;
  const adicionar = (parte) => {
    if (ocupado + parte.length + 1 > limite) return;
    partes.push(parte); ocupado += parte.length + 1;
  };
  for (const item of catalogo) adicionar(item);
  // Para fontes acima do orçamento, seleciona seções inteiras. Não corta uma
  // cláusula no último caractere nem escolhe apenas a última menção de um tema.
  const secoes = texto.split(/(?=^--- .+ ---$|^\d+\.\s+[A-ZÀ-Ú][A-ZÀ-Ú /,-]{2,}\s*$|^ANEXO\s+[IVX\d]+)/m);
  const temas = /pagamento|liquida[cç][aã]o|entrega|execu[cç][aã]o|penalidade|san[cç][oõ]es|multa|impugna[cç][aã]o|recurso|garantia|subcontrata[cç][aã]o/i;
  let documento = "";
  const ordenadas = secoes.map((secao, indice) => {
    const marcador = secao.match(/^--- .+ ---$/m)?.[0];
    if (marcador) documento = marcador;
    return { secao: marcador ? secao : `${documento}\n${secao}`, indice, prioridade: Number(temas.test(secao.slice(0, 250))) };
  });
  ordenadas.sort((a, b) => b.prioridade - a.prioridade || a.indice - b.indice);
  for (const { secao } of ordenadas) adicionar(secao);
  return { texto: partes.join("\n"), parcial: true };
}

function selecionarContexto(texto, limite = 22000, pergunta = "") {
  if (texto.length <= limite && pergunta) return texto;
  if (pergunta) {
    const normalizar = (valor) => valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const termos = normalizar(pergunta).match(/[a-z]{4,}/g)?.filter((termo) => !/^(qual|quais|como|para|esse|este|edital|preciso|sobre)$/.test(termo)) || [];
    const trechos = Array.from({ length: Math.ceil(texto.length / 3000) }, (_, indice) => {
      const trecho = texto.slice(Math.max(0, indice * 3000 - 300), (indice + 1) * 3000);
      return { trecho, indice, pontos: termos.reduce((soma, termo) => soma + Number(normalizar(trecho).includes(termo)), 0) };
    });
    return trechos.sort((a, b) => b.pontos - a.pontos || a.indice - b.indice).slice(0, 6).sort((a, b) => a.indice - b.indice).map((parte) => parte.trecho).join("\n[Trecho selecionado]\n").slice(0, limite);
  }
  return prepararContextoResumo(texto, limite).texto;
}

module.exports = { clausulasDaFonte, extrairRequisitosOperacionais, complementarRequisitos, selecionarContexto, selecionarAcoesChecklist, catalogarRequisitos, prepararContextoResumo, marcarRequisitosNaFonte, aplicarPrazosDaFonte, paginasDaFonte, localizarReferencia, validarFatosDaFonte, completarDossieDaFonte, ME_EPP_EXCLUSIVA };
