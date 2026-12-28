const test = require("node:test");
const assert = require("node:assert/strict");
const V = require("./visualizador-pdf-ui.js");

test("Ler aqui: só o proxy do próprio site, sempre com ver=1", () => {
  assert.equal(V.linkParaVer("/api/pncp-baixar?cnpj=1&ano=2026&sequencial=2&documento=3&nome=edital"), "/api/pncp-baixar?cnpj=1&ano=2026&sequencial=2&documento=3&nome=edital&ver=1");
  assert.equal(V.linkParaVer("/api/pncp-baixar?cnpj=1&ver=1"), "/api/pncp-baixar?cnpj=1&ver=1");
  for (const fora of ["https://evil.com/x.pdf", "//evil.com/api/pncp-baixar?x", "javascript:alert(1)", "/api/outra?x", "", null]) assert.equal(V.linkParaVer(fora), null, String(fora));
});

test("arquivo que já diz outro formato não ganha Ler aqui", () => {
  assert.equal(V.pareceNaoPdf("Planilha.xlsx"), true);
  assert.equal(V.pareceNaoPdf("anexos.ZIP"), true);
  assert.equal(V.pareceNaoPdf("Edital"), false);
  assert.equal(V.pareceNaoPdf("edital.pdf"), false);
});

test("Ler aqui confere o tipo antes de mostrar: ZIP sem extensão vira aviso para Baixar", async () => {
  const resp = (status, h) => async () => ({ ok: status < 400, status, headers: { get: (k) => h[k.toLowerCase()] || null } });
  assert.deepEqual(await V.tipoDoArquivo("/x", resp(200, { "content-type": "application/pdf", "content-disposition": 'inline; filename="e.pdf"' })), { pdf: true });
  // PNCP rotulou ZIP como PDF: sem "inline" (assinatura %PDF- não confirmada) não abre no quadro.
  assert.equal((await V.tipoDoArquivo("/x", resp(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Edital.zip"' }))).pdf, false);
  const zip = await V.tipoDoArquivo("/x", resp(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="Edital.zip"' }));
  assert.deepEqual(zip, { pdf: false, ext: "zip" });
  assert.equal(V.avisoNaoPdf(zip), "Este arquivo é .zip, não PDF: use Baixar.");
  const erro = await V.tipoDoArquivo("/x", resp(429, {}));
  assert.match(V.avisoNaoPdf(erro), /Tente Baixar/);
  assert.match(V.avisoNaoPdf(await V.tipoDoArquivo("/x", async () => { throw new Error("rede"); })), /Tente Baixar/);
});

test("assinar: pede o link com &assinar=1 e só aceita link do próprio proxy", async () => {
  let pedido;
  const resp = (status, corpo) => async (u) => { pedido = u; return { ok: status < 400, status, json: async () => corpo }; };
  assert.equal(await V.assinar("/api/pncp-baixar?cnpj=1", resp(200, { link: "/api/pncp-baixar?cnpj=1&exp=9&sig=ab" })), "/api/pncp-baixar?cnpj=1&exp=9&sig=ab");
  assert.equal(pedido, "/api/pncp-baixar?cnpj=1&assinar=1");
  await assert.rejects(V.assinar("/api/pncp-baixar?cnpj=1", resp(401, { erro: "É preciso estar logado pra usar esta ferramenta." })), /logado/);
  await assert.rejects(V.assinar("/api/pncp-baixar?cnpj=1", resp(200, { link: "https://evil.com/x" })), /Não foi possível/);
});
