// Netlify Function: baixa (proxy) um documento anexado a uma contratação no PNCP e devolve
// com Content-Disposition: attachment, pra forçar o download de verdade no navegador do
// cliente (em vez de abrir a página do PNCP e o cliente ter que procurar o botão de baixar
// lá dentro). Usado pelo botão "📥 Baixar Edital" nos cards do Boletim.
//
// Uso: GET /.netlify/functions/pncp-baixar?cnpj=...&ano=...&sequencial=...&documento=...&nome=...[&ver=1]
// ver=1 (visualizador-pdf-ui.js, "Ler aqui"): se o arquivo for PDF, devolve inline para abrir dentro da tela do
// LicitaPlena (iframe do mesmo site). Nada fica guardado no servidor: o arquivo só passa pela função.
//
// Login (27/12, pedido do dono: nada funcional aberto sem login). Três jeitos de chamar:
//  - Authorization: Bearer <token> de cliente aprovado: baixa direto (fetch do front, testes).
//  - &assinar=1 com Bearer: não baixa nada; devolve JSON { link } com &exp=&sig= válido por 5 minutos.
//  - &exp=&sig= (link assinado): baixa sem cabeçalho. É o que o href, o iframe do leitor de PDF e a aba do celular
//    usam, já que navegação do navegador não leva o Authorization. Por isso a CSP do site não precisou de blob:.
// A assinatura é HMAC-SHA256 com chave derivada de SUPABASE_SERVICE_ROLE_KEY (segredo que já existe; nada novo).
const crypto = require("node:crypto");
const { limitarPorIp, exigirUsuarioAprovado, cabecalhosPadrao } = require("./_auth");
const BASE_URL = "https://pncp.gov.br/pncp-api/v1/orgaos";

// Ver nota em pncp-proxy.js: alguns endpoints do PNCP resetam a conexão sem User-Agent de
// navegador. Manda em todo fetch pro PNCP por segurança.
const USER_AGENT_NAVEGADOR =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const VALIDADE_LINK_S = 300;
function chaveLink() {
  const segredo = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return segredo ? crypto.createHmac("sha256", segredo).update("pncp-baixar-link-v1").digest() : null;
}
function assinatura(chave, cnpj, ano, sequencial, documento, nome, exp, ver) {
  return crypto.createHmac("sha256", chave).update([cnpj, ano, sequencial, documento, nome, exp, ver ? "1" : "0"].join("|")).digest("hex");
}
function linkAssinadoValido(q, cnpj, ano, sequencial, documento, nome) {
  const chave = chaveLink();
  const exp = parseInt(q.exp, 10);
  const agora = Math.floor(Date.now() / 1000);
  // Vencido, ou com validade maior que a que o servidor dá (folga de 60 s para relógio), não vale.
  if (!chave || !exp || exp < agora || exp > agora + VALIDADE_LINK_S + 60 || typeof q.sig !== "string") return false;
  const esperado = assinatura(chave, cnpj, ano, sequencial, documento, nome, exp, q.ver === "1");
  if (q.sig.length !== esperado.length) return false;
  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(q.sig));
}

exports.handler = async (event) => {
  const cors = cabecalhosPadrao(event);
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };
  const json = (statusCode, obj) => ({ statusCode, headers: cors, body: JSON.stringify(obj) });
  const q = event.queryStringParameters || {};
  const cnpj = (q.cnpj || "").replace(/\D/g, "");
  const ano = parseInt(q.ano, 10);
  const sequencial = parseInt(q.sequencial, 10);
  const documento = parseInt(q.documento, 10);
  const nomeArquivo = (q.nome || "edital.pdf").replace(/[^\w.\- ]/g, "_");

  if (cnpj.length !== 14 || !ano || !sequencial || !documento) {
    return json(400, { erro: "Parâmetros inválidos." });
  }

  if (!(q.sig && linkAssinadoValido(q, cnpj, ano, sequencial, documento, nomeArquivo))) {
    // Link assinado vencido cai aqui também: sem Bearer, 401 (a tela pede de novo um link novo ao clicar).
    const usuario = await exigirUsuarioAprovado(event);
    if (!usuario.ok) return json(usuario.status, { erro: usuario.erro });
    if (q.assinar === "1") {
      // Teto próprio para pedir link: cada pedido consulta o Supabase Auth (revisão 27/12).
      const limAssinar = await limitarPorIp(event, "pncp-baixar-assinar", 600, 30);
      if (!limAssinar.ok) return json(limAssinar.status, { erro: limAssinar.erro });
      const chave = chaveLink();
      if (!chave) return json(503, { erro: "Não foi possível preparar o arquivo agora. Tente de novo em instantes." });
      const exp = Math.floor(Date.now() / 1000) + VALIDADE_LINK_S;
      const sig = assinatura(chave, cnpj, ano, sequencial, documento, nomeArquivo, exp, q.ver === "1");
      const nome = encodeURIComponent(q.nome || "edital.pdf");
      const link = `/api/pncp-baixar?cnpj=${cnpj}&ano=${ano}&sequencial=${sequencial}&documento=${documento}&nome=${nome}&exp=${exp}&sig=${sig}${q.ver === "1" ? "&ver=1" : ""}`;
      return json(200, { link });
    }
  }

  // Teto curto por IP mantido mesmo com login: 10 por minuto e 300 por dia (teste de ataque 19/11, M5).
  const limite = await limitarPorIp(event, "pncp-baixar", 300, 10);
  if (!limite.ok) return { statusCode: limite.status, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: limite.erro };

  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 25000);
    const resp = await fetch(`${BASE_URL}/${cnpj}/compras/${ano}/${sequencial}/arquivos/${documento}`, {
      headers: { "User-Agent": USER_AGENT_NAVEGADOR },
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!resp.ok) {
      return { statusCode: 502, headers: { "Content-Type": "text/plain" }, body: "Não foi possível baixar o arquivo no PNCP." };
    }
    const buffer = Buffer.from(await resp.arrayBuffer());
    const tipo = resp.headers.get("content-type") || "application/octet-stream";

    // O PNCP costuma nomear o arquivo só "Edital" (sem extensão nenhuma), então o Windows
    // não sabe abrir/reconhecer o tipo do arquivo baixado. Em vez de confiar no nome que veio
    // do PNCP, detecta o formato de verdade pela assinatura binária e garante que o arquivo
    // baixado sempre tenha a extensão certa (.pdf, .zip, .docx etc.), igual o pncp-arquivos.js
    // já faz pro resumo por IA.
    function detectarExtensao(buf) {
      if (buf.slice(0, 5).toString("latin1") === "%PDF-") return ".pdf";
      const b = buf.slice(0, 4);
      const ehZip = b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07);
      if (ehZip) {
        try {
          const AdmZip = require("adm-zip");
          const zip = new AdmZip(buf);
          const nomes = zip.getEntries().map((e) => e.entryName);
          if (nomes.includes("word/document.xml")) return ".docx";
          if (nomes.includes("xl/workbook.xml")) return ".xlsx";
          if (nomes.includes("ppt/presentation.xml")) return ".pptx";
        } catch (e) {
          // não deu pra abrir como zip — segue como .zip mesmo
        }
        return ".zip";
      }
      if (buf.slice(0, 4).toString("latin1") === "Rar!") return ".rar";
      if (buf.slice(0, 2).toString("latin1") === "PK") return ".zip";
      return ""; // desconhecido — mantém sem extensão em vez de arriscar errado
    }

    const extensaoCorreta = detectarExtensao(buffer);
    let nomeFinal = nomeArquivo;
    if (extensaoCorreta) {
      const jaTemExtensao = new RegExp(`\\${extensaoCorreta}$`, "i").test(nomeFinal);
      if (!jaTemExtensao) {
        // remove qualquer extensão errada que já esteja no nome antes de acrescentar a certa
        nomeFinal = nomeFinal.replace(/\.[a-zA-Z0-9]{1,5}$/, "") + extensaoCorreta;
      }
    }

    // Só PDF abre na tela; o resto continua baixando. frame-ancestors 'self': só o próprio site emoldura.
    const verNaTela = q.ver === "1" && extensaoCorreta === ".pdf";
    return {
      statusCode: 200,
      headers: verNaTela
        ? { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${nomeFinal}"`, "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "frame-ancestors 'self'", "Cache-Control": "private, max-age=600" }
        : {
          "Content-Type": tipo,
          "Content-Disposition": `attachment; filename="${nomeFinal}"`,
        },
      body: buffer.toString("base64"),
      isBase64Encoded: true,
    };
  } catch (e) {
    // Detalhe técnico só no log: a mensagem da exceção (rede, PNCP, memória) não vai para o visitante.
    console.warn(`pncp-baixar: falha (${(e && e.name) || "erro"})`);
    return { statusCode: 502, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: "Não foi possível baixar o arquivo agora. Tente de novo em instantes." };
  }
};
