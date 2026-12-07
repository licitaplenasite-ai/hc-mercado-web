// Gera um .docx real para o checklist do edital. O Word abria o antigo HTML
// renomeado como .doc, mas isso fazia cada cliente renderizar de um jeito e
// deixava o documento com aparência improvisada.
const AdmZip = require("adm-zip");
const { cabecalhosPadrao, exigirUsuarioAprovado } = require("./_auth");


const ResumoModelo = require("../../resumo-modelo");

function responder(event, statusCode, corpo, extra = {}) {
  return { statusCode, headers: { ...cabecalhosPadrao(event), ...extra }, body: corpo };
}

function xml(valor) {
  return String(valor ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function texto(valor) {
  if (valor === null || valor === undefined) return "";
  if (typeof valor !== "object") return String(valor).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return texto(valor.titulo || valor.pergunta || valor.texto || valor.descricao || valor.item || "");
}

function util(valor) {
  const resultado = texto(valor);
  return resultado && !/^(?:n[ãa]o (informado|localizado)|nenhum(?:a)?\b)/i.test(resultado) ? resultado : "";
}


function podeGerarChecklist(resumo) {
  return resumo.fonteLida === true && ["documentosCredenciamento", "requisitosProposta", "documentosHabilitacao", "declaracoesExigidas"]
    .some((chave) => Array.isArray(resumo[chave]) && resumo[chave].some(util));
}

function coberturaDocumento(resumo) {
  const cobertura = resumo.coberturaLeitura || {};
  const lidos = Array.isArray(cobertura.documentosLidos) ? cobertura.documentosLidos.map(texto).filter(Boolean) : [];
  const naoLidos = Array.isArray(cobertura.documentosNaoLidos) ? cobertura.documentosNaoLidos.map(texto).filter(Boolean) : [];
  const parcial = cobertura.parcial !== false || naoLidos.length > 0 || resumo.modoDegradado || resumo.coberturaSintese?.parcial;
  const partes = [parcial ? "Leitura parcial: este checklist não confirma a totalidade das exigências." : "Requisitos extraídos dos documentos analisados. Confira a referência de cada item no edital."];
  if (lidos.length) partes.push(`Documentos lidos: ${lidos.join("; ")}.`);
  if (naoLidos.length) partes.push(`Documentos não lidos: ${naoLidos.join("; ")}.`);
  if (Array.isArray(cobertura.motivos)) partes.push(...cobertura.motivos.map(texto).filter(Boolean));
  return partes.join("\n");
}

function paragrafo(conteudo, { negrito = false, tamanho = 21, cor = "17243A", antes = 0, depois = 120, alinhamento = "left", preservarLinhas = false } = {}) {
  const linhas = String(conteudo || "").split(/\r?\n/);
  const partes = preservarLinhas ? linhas : linhas.filter(Boolean);
  const propriedades = `<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="${cor}"/><w:sz w:val="${tamanho}"/>${negrito ? '<w:b/>' : ""}</w:rPr>`;
  const textoXml = (partes.length ? partes : [""]).map((parte, indice) => `<w:r>${propriedades}${indice ? '<w:br/>' : ""}<w:t xml:space="preserve">${xml(parte)}</w:t></w:r>`).join("");
  const jc = alinhamento === "center" ? '<w:jc w:val="center"/>' : alinhamento === "right" ? '<w:jc w:val="right"/>' : "";
  return `<w:p><w:pPr><w:spacing w:before="${antes}" w:after="${depois}"/>${jc}</w:pPr>${textoXml}</w:p>`;
}

function tituloSecao(titulo) {
  return `<w:p><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="90"/><w:shd w:val="clear" w:fill="EEF3F8"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="1F75DF"/></w:pBdr></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:color w:val="193A63"/><w:sz w:val="22"/></w:rPr><w:t>${xml(titulo)}</w:t></w:r></w:p>`;
}

function linhaChecklist(textoLinha) {
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="420"/><w:gridCol w:w="8700"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="420" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p><w:r><w:rPr><w:color w:val="1F75DF"/><w:sz w:val="24"/></w:rPr><w:t>☐</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="8700" w:type="dxa"/></w:tcPr>${paragrafo(textoLinha, { tamanho: 20, depois: 70 })}</w:tc></w:tr></w:tbl>`;
}

function linhaDados(rotulo, valor) {
  return `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:shd w:val="clear" w:fill="F8FAFC"/></w:tcPr>${paragrafo(rotulo, { negrito: true, tamanho: 18, cor: "637085", antes: 60, depois: 60 })}</w:tc><w:tc><w:tcPr><w:tcW w:w="6120" w:type="dxa"/></w:tcPr>${paragrafo(valor, { tamanho: 19, antes: 60, depois: 60 })}</w:tc></w:tr>`;
}

function tabelaDados(linhas) {
  const uteis = linhas.filter(([, valor]) => util(valor));
  if (!uteis.length) return "";
  return `<w:tbl><w:tblPr><w:tblW w:w="9120" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="DCE5EF"/><w:left w:val="single" w:sz="4" w:color="DCE5EF"/><w:bottom w:val="single" w:sz="4" w:color="DCE5EF"/><w:right w:val="single" w:sz="4" w:color="DCE5EF"/><w:insideH w:val="single" w:sz="4" w:color="DCE5EF"/><w:insideV w:val="single" w:sz="4" w:color="DCE5EF"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6120"/></w:tblGrid>${uteis.map(([rotulo, valor]) => linhaDados(rotulo, util(valor))).join("")}</w:tbl>`;
}

function conteudoDocumento(edital, resumo) {
  resumo = {
    ...resumo,
    identificacao: {
      ...resumo.identificacao,
      numero: util(resumo.identificacao?.numero) || util(edital?.numero) || util(edital?.numeroControlePNCP),
      modalidade: util(resumo.identificacao?.modalidade) || util(edital?.modalidade),
    },
    orgao: { ...resumo.orgao, nome: util(resumo.orgao?.nome) || util(edital?.orgao) },
    dadosOficiais: {
      ...resumo.dadosOficiais,
      publicacao: util(resumo.dadosOficiais?.publicacao) || util(edital?.publicacao),
      inicioRecebimento: util(resumo.dadosOficiais?.inicioRecebimento) || util(edital?.inicioRecebimento),
      prazoFinal: util(resumo.dadosOficiais?.prazoFinal) || util(edital?.encerramento),
    },
  };
  const identificacao = resumo.identificacao || {};
  // Mesma ordem de seções da gaveta do painel (estrutura ConLicitação); o e-mail segue em montar().
  const modelo = ResumoModelo.montarFicha(resumo, edital, resumo.consideracoes);
  const numero = modelo.numero || "Não informado";
  const rotuloNumero = /^\d{14}-\d-\d+\/\d{4}$/.test(numero) ? "Controle PNCP" : "Número da licitação";
  const objeto = util(identificacao.objeto) || util(edital.objeto) || "Não informado";
  const dataEmissao = new Date().toLocaleDateString("pt-BR");
  const cabecalho = `<w:tbl><w:tblPr><w:tblW w:w="9120" w:type="dxa"/><w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="single" w:sz="18" w:color="1F75DF"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="6500"/><w:gridCol w:w="2620"/></w:tblGrid><w:tr><w:tc>${paragrafo("LicitaPlena", { negrito: true, tamanho: 34, cor: "102D56", depois: 120 })}</w:tc><w:tc>${paragrafo("Checklist operacional", { tamanho: 17, cor: "637085", depois: 20, alinhamento: "right" })}${paragrafo(`Emitido em ${dataEmissao}`, { tamanho: 16, cor: "637085", depois: 120, alinhamento: "right" })}</w:tc></w:tr></w:tbl>`;
  const destaque = `<w:tbl><w:tblPr><w:tblW w:w="9120" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="DCE5EF"/><w:left w:val="single" w:sz="4" w:color="DCE5EF"/><w:bottom w:val="single" w:sz="4" w:color="DCE5EF"/><w:right w:val="single" w:sz="4" w:color="DCE5EF"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders><w:shd w:val="clear" w:fill="F3F7FC"/></w:tblPr><w:tblGrid><w:gridCol w:w="9120"/></w:tblGrid><w:tr><w:tc>${paragrafo("Objeto", { negrito: true, tamanho: 17, cor: "637085", antes: 110, depois: 30 })}${paragrafo(objeto, { negrito: true, tamanho: 24, cor: "132F56", depois: 110 })}</w:tc></w:tr></w:tbl>`;
  const secoes = modelo.secoes.map(secao => {
    const campos = secao.campos.map(campo => Array.isArray(campo.valor)
      ? paragrafo(campo.rotulo, { negrito: true }) + campo.valor.map(linhaChecklist).join("")
      : tabelaDados([[campo.rotulo, campo.valor]])).join("");
    return tituloSecao(secao.titulo) + (campos || paragrafo("Não informado", { cor: "637085" }));
  }).join("");
  return `${cabecalho}${paragrafo("Resumo do Edital", {negrito:true,tamanho:36,antes:240})}${paragrafo(`${rotuloNumero}: ${numero}`)}${destaque}${paragrafo(coberturaDocumento(resumo), {cor:"637085",tamanho:18})}${secoes}${paragrafo("Resumo elaborado pelo LicitaPlena com base nos documentos disponíveis. Confira as referências e pendências indicadas.", {tamanho:16,cor:"637085"})}`;
}

// Proposta formato 2: uma linha por item, colunas fixas (soma 9120 = largura útil já usada nas tabelas acima).
const COLUNAS_PROPOSTA = [["Item", 700], ["Descrição", 3220], ["Qtd.", 800], ["Unid.", 700], ["Marca / modelo", 1500], ["Unitário (R$)", 1100], ["Total (R$)", 1100]];
function tabelaProposta(linhas) {
  const borda = '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="DCE5EF"/><w:left w:val="single" w:sz="4" w:color="DCE5EF"/><w:bottom w:val="single" w:sz="4" w:color="DCE5EF"/><w:right w:val="single" w:sz="4" w:color="DCE5EF"/><w:insideH w:val="single" w:sz="4" w:color="DCE5EF"/><w:insideV w:val="single" w:sz="4" w:color="DCE5EF"/></w:tblBorders>';
  const celula = (valor, largura, negrito) => `<w:tc><w:tcPr><w:tcW w:w="${largura}" w:type="dxa"/>${negrito ? '<w:shd w:val="clear" w:fill="EEF3F8"/>' : ""}</w:tcPr>${paragrafo(valor, { negrito, tamanho: 17, antes: 40, depois: 40 })}</w:tc>`;
  const linha = (valores, negrito) => `<w:tr>${negrito ? '<w:trPr><w:tblHeader/></w:trPr>' : ""}${valores.map((v, i) => celula(v, COLUNAS_PROPOSTA[i][1], negrito)).join("")}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="9120" w:type="dxa"/>${borda}</w:tblPr><w:tblGrid>${COLUNAS_PROPOSTA.map(([, w]) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${linha(COLUNAS_PROPOSTA.map(([n]) => n), true)}${linhas.map((l) => linha(l, false)).join("")}</w:tbl>`;
}

function corpoMinuta(minuta, { tabela, paginas } = {}) {
  const linhas = (t) => paragrafo(t, { preservarLinhas: minuta.preservarLinhas === true });
  // Kit: a 1ª linha de cada bloco é o título da peça; sai em negrito, centralizado, e a linha vazia que o separa vira espaçamento.
  const p = minuta.tituloNegrito !== true ? linhas : (t) => {
    const [titulo, ...resto] = String(t).split("\n");
    return paragrafo(titulo, { negrito: true, tamanho: 28, alinhamento: "center", depois: 240 }) + (resto.length ? linhas(resto.join("\n").replace(/^\n/, "")) : "");
  };
  if (Array.isArray(paginas)) return paginas.map(p).join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  if (tabela) return p(tabela.antes) + tabelaProposta(tabela.linhas) + linhas(tabela.depois);
  return p(minuta.texto);
}

// Logo no cabeçalho, escalada para caber em 4 x 1,5 cm (EMU) sem distorcer.
function cabecalhoLogo(logo) {
  const escala = Math.min(1440000 / logo.largura, 540000 / logo.altura);
  const cx = Math.max(1, Math.round(logo.largura * escala)), cy = Math.max(1, Math.round(logo.altura * escala));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Logo"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="logo"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>`;
}

// extras (só kit): logo {bytes,tipo,largura,altura} já validada; tabela da proposta formato 2; paginas = uma declaração por página.
// Sem extras, o pacote sai byte a byte igual ao anterior (fora as datas).
function montarDocx(edital, resumo, minuta = null, titulo = "Checklist de Licitação", extras = {}) {
  const zip = new AdmZip();
  const logo = extras.logo || null;
  const ext = logo?.tipo === "image/png" ? "png" : "jpeg";
  zip.addFile("[Content_Types].xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${logo ? `<Default Extension="${ext}" ContentType="image/${ext}"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` : ""}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`));
  zip.addFile("_rels/.rels", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`));
  zip.addFile("word/_rels/document.xml.rels", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${logo ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>' : ""}</Relationships>`));
  if (logo) {
    zip.addFile("word/header1.xml", Buffer.from(cabecalhoLogo(logo)));
    zip.addFile("word/_rels/header1.xml.rels", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.${ext}"/></Relationships>`));
    zip.addFile(`word/media/logo.${ext}`, logo.bytes);
  }
  zip.addFile("word/styles.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`));
  // Sem settings.xml com compatibilityMode 15 o Word abre a peça em "Modo de Compatibilidade" (auditoria Word 16, 20/11).
  zip.addFile("word/settings.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`));
  zip.addFile("docProps/core.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:title>${xml(titulo)}</dc:title><dc:creator>LicitaPlena</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${new Date().toISOString()}</dcterms:created></cp:coreProperties>`));
  zip.addFile("docProps/app.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>LicitaPlena</Application></Properties>`));
  zip.addFile("word/document.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"${logo ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : ""}><w:body>${minuta ? corpoMinuta(minuta, extras) : conteudoDocumento(edital, resumo)}<w:sectPr>${logo ? '<w:headerReference w:type="default" r:id="rId2"/>' : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="900" w:right="900" w:bottom="900" w:left="900"/></w:sectPr></w:body></w:document>`));
  return zip.toBuffer();
}

function textoXmlValido(texto) {
  return Array.from(texto).every((caractere) => {
    const codigo = caractere.codePointAt(0);
    return codigo === 9 || codigo === 10 || codigo === 13 || (codigo >= 0x20 && codigo <= 0xD7FF) || (codigo >= 0xE000 && codigo <= 0xFFFD) || codigo >= 0x10000;
  });
}

// Tipos de peça do Jurídico (juridico-base.js MODELOS) e da Central de Defesa. O teste scripts/juridico-modelos.test.js
// confere que todo modelo da tela está aqui.
const TIPOS_MINUTA = ["esclarecimento", "impugnacao", "intencao_recurso", "recurso", "contrarrazao", "recurso_sancao", "reequilibrio",
  "prorrogacao_entrega", "diligencia", "exequibilidade", "declaracoes"];

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return responder(event, 204, "");
  if (event.httpMethod !== "POST") return responder(event, 405, JSON.stringify({ erro: "Método não permitido." }));
  const usuario = await exigirUsuarioAprovado(event);
  if (!usuario.ok) return responder(event, usuario.status, JSON.stringify({ erro: usuario.erro }));
  let dados;
  try { dados = JSON.parse(event.body || "{}"); } catch (e) { return responder(event, 400, JSON.stringify({ erro: "Dados do checklist inválidos." })); }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return responder(event, 400, JSON.stringify({ erro: "Corpo inválido." }));
  const edital = dados.edital && typeof dados.edital === "object" ? dados.edital : {};
  const resumo = dados.resumoEstruturado && typeof dados.resumoEstruturado === "object" ? dados.resumoEstruturado : {};
  const minuta = dados.minuta;
  if (minuta && (!TIPOS_MINUTA.includes(minuta.tipo) || minuta.revisado !== true || typeof minuta.texto !== "string" || !minuta.texto.trim() || minuta.texto.length > 50000 || !textoXmlValido(minuta.texto))) return responder(event, 422, JSON.stringify({ erro: "Revise a minuta e informe um texto válido de até 50000 caracteres e um tipo válido." }));
  if (!minuta && !podeGerarChecklist(resumo)) return responder(event, 422, JSON.stringify({ erro: "O checklist requer a leitura do edital e requisitos identificados. Gere o Resumo do Edital antes de exportar." }));
  const arquivo = montarDocx(edital, resumo, minuta);
  return { ...responder(event, 200, arquivo.toString("base64"), {
    "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "Content-Disposition": `attachment; filename="${minuta ? "minuta-licitacao" : "checklist-licitacao"}.docx"`,
    "Content-Transfer-Encoding": "base64",
  }), isBase64Encoded: true };
};

exports.__test = { montarDocx, conteudoDocumento, util, podeGerarChecklist, coberturaDocumento, TIPOS_MINUTA };
exports.montarDocx = montarDocx;
