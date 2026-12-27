const test = require("node:test");
const assert = require("node:assert/strict");
const { nomePortal, linkDisputa, portalDe, htmlPortal, rotuloFonte } = require("./portal-origem.js");

test("nomePortal normaliza as variações vistas no PNCP", () => {
  const casos = {
    "Compras.gov.br": "Compras.gov.br", "comprasnet": "Compras.gov.br", "SIASG": "Compras.gov.br",
    "ECustomize Consultoria em Software S.A": "Portal de Compras Públicas", "Portal de Compras Públicas": "Portal de Compras Públicas",
    "Licitanet Licitações Eletrônicas LTDA": "Licitanet", "BLL Compras": "BLL", "Bolsa Nacional De Compras - BNC": "BNC",
    "Novo BBMNET Licitações": "BBMNET", "BR Conectado": "BR Conectado", "Licitações-E BB": "Licitações-e (BB)",
    "Licitar Digital - Plataforma de Licitações Online": "Licitar Digital", "Licita + Brasil": "Licita+Brasil",
    "LicitaCon - TCE-RS": "LicitaCon (TCE-RS)",
  };
  for (const [bruto, esperado] of Object.entries(casos)) assert.equal(nomePortal(bruto), esperado, bruto);
});

test("nomePortal devolve o nome como veio quando não conhece e nada quando vazio", () => {
  assert.equal(nomePortal("  IPM   Sistemas "), "IPM Sistemas");
  assert.equal(nomePortal("Contratosgov Sistemas"), "Contratosgov Sistemas"); // não é o Compras.gov
  for (const v of [undefined, null, "", "   ", 42]) assert.equal(nomePortal(v), null);
});

test("linkDisputa aceita só http(s)", () => {
  assert.equal(linkDisputa("https://bllcompras.com/Process/ProcessView?param1=x"), "https://bllcompras.com/Process/ProcessView?param1=x");
  assert.equal(linkDisputa(" http://www.licitacoari.com.br/ "), "http://www.licitacoari.com.br/");
  for (const v of ["javascript:alert(1)", "data:text/html,x", "texto solto", "#", " ", "", null, undefined, {}]) assert.equal(linkDisputa(v), null, String(v));
});

// Auditoria 26/12 (L1): o PNCP traz link sem esquema; o boletim em Python já prefixava https://.
test("linkDisputa prefixa https:// quando o link vem sem esquema e começa por um domínio", () => {
  assert.equal(linkDisputa("app2.licitardigital.com.br/pesquisa/22994"), "https://app2.licitardigital.com.br/pesquisa/22994");
  assert.equal(linkDisputa(" www.semprotocolo.com.br "), "https://www.semprotocolo.com.br/");
  assert.equal(linkDisputa("javascript.com:alert(1)"), null);
  assert.equal(linkDisputa("host.com.br:8080/x"), "https://host.com.br:8080/x");
  assert.equal(linkDisputa("www.portal.io/p/1"), "https://www.portal.io/p/1");
  for (const v of ["edital.pdf", "processo.zip", "video.mov", "edital.pdf/x"]) assert.equal(linkDisputa(v), null, v);
});

// Auditoria 26/12 (L2): edital do PNCP sem link útil não pode ficar sem botão nem levar a uma home errada.
test("htmlPortal no PNCP: sem link útil usa a pesquisa do portal, a home com nota ou o PNCP; nunca botão morto", () => {
  const href = (html) => (/href="([^"]+)"/.exec(html) || [])[1];
  const base = { numeroControlePNCP: "07954480000179-1-000123/2026", numeroCompra: "45", anoCompra: 2026 };
  // Link do processo: vai direto.
  assert.equal(href(htmlPortal({ ...base, usuarioNome: "BLL Compras", linkSistemaOrigem: "https://bllcompras.com/Process/ProcessView?param1=x" })),
    "https://bllcompras.com/Process/ProcessView?param1=x");
  // Compras.gov com a home antiga do CE: pesquisa da compra pela UASG.
  const cg = htmlPortal({ ...base, usuarioNome: "Compras.gov.br", linkSistemaOrigem: "http://comprasgovernamentais.gov.br/", codigoUnidade: "926001", modalidadeNome: "Pregão - Eletrônico" });
  assert.match(href(cg), /compra=92600105000452026$/);
  assert.match(cg, /Procure no Compras\.gov\.br pelo número 45\/2026/);
  // Vazio, " " ou "#" de portal conhecido sem pesquisa por link: a home cadastrada, com a nota.
  for (const vazio of [undefined, " ", "#"]) {
    const html = htmlPortal({ ...base, usuarioNome: "Licitanet", linkSistemaOrigem: vazio });
    assert.equal(href(html), "https://www.licitanet.com.br/", String(vazio));
    assert.match(html, /Procure no Licitanet pelo número 45\/2026/);
  }
  // Portal desconhecido só com a home: a home, com a nota.
  assert.equal(href(htmlPortal({ ...base, usuarioNome: "Sigep", linkSistemaOrigem: "https://sigep.exemplo.gov.br" })), "https://sigep.exemplo.gov.br/");
  // Nada útil: a página do edital no PNCP.
  const pncp = htmlPortal({ ...base, usuarioNome: "Governança Brasil", linkSistemaOrigem: "#" });
  assert.equal(href(pncp), "https://pncp.gov.br/app/editais/07954480000179/2026/123");
  assert.match(pncp, /veja os dados da disputa no PNCP/);
});

test("portalDe lê usuarioNome, plataforma (detalhe) ou sistema (CRM)", () => {
  assert.deepEqual(portalDe({ usuarioNome: "BLL Compras", linkSistemaOrigem: "https://bllcompras.com/x" }), { nome: "BLL", link: "https://bllcompras.com/x" });
  assert.deepEqual(portalDe({ plataforma: "Compras.gov.br" }), { nome: "Compras.gov.br", link: null });
  assert.deepEqual(portalDe({ sistema: "Licitanet" }), { nome: "Licitanet", link: null });
  assert.deepEqual(portalDe(null), { nome: null, link: null });
});

test("htmlPortal: vazio sem dados, escapa o nome e abre em nova aba", () => {
  assert.equal(htmlPortal({ objeto: "registro antigo" }), "");
  const html = htmlPortal({ usuarioNome: "<b>Portal X</b>", linkSistemaOrigem: "https://x.gov.br/?a=1&b=2" });
  assert.match(html, /Portal: &lt;b&gt;Portal X&lt;\/b&gt;/);
  assert.match(html, /href="https:\/\/x\.gov\.br\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /undefined|null/);
  // Link perigoso nunca vira href; com o portal conhecido, o botão leva à vitrine dele (L2, 26/12).
  const perigoso = htmlPortal({ usuarioNome: "BNC", linkSistemaOrigem: "javascript:alert(1)" });
  assert.doesNotMatch(perigoso, /javascript/);
  assert.match(perigoso, /href="https:\/\/bnccompras\.com\//);
  assert.doesNotMatch(perigoso, /pelo órgão|portal-nota/, "sem número nem órgão, sem nota vazia");
  assert.match(htmlPortal({ usuarioNome: "BNC", orgao: "Prefeitura de X" }), /Procure no BNC pelo órgão Prefeitura de X\./);
});

test("rotuloFonte: selo curto da fonte fora do PNCP pelo fonteId ou pela chave", () => {
  const generico = "Portal do órgão, fora do PNCP";
  assert.equal(rotuloFonte({ fonte: generico, fonteId: "faepi_cotacoes" }), "FAEPI");
  assert.equal(rotuloFonte({ fonte: generico, numeroControlePNCP: "fonte:aadc:PP-014/2026" }), "AADC");
  assert.equal(rotuloFonte({ fonte: generico, numeroControlePNCP: "fonte:sebrae:123" }), "SEBRAE");
  assert.equal(rotuloFonte({ fonte: generico, fonteId: "diario-doe-am" }), "Diário Oficial");
  assert.equal(rotuloFonte({ fonte: generico, fonteId: "qd" }), "Diário Oficial");
  assert.equal(rotuloFonte({ fonte: generico, fonteId: "dou" }), "Diário Oficial da União");
  assert.equal(rotuloFonte({ fonte: generico, fonteId: "nova" }), generico); // fonte nova ainda sem selo curto
  assert.equal(rotuloFonte({ fonte: "SENAC/AM", numeroControlePNCP: "123/2026" }), "SENAC/AM");
  assert.equal(rotuloFonte({ numeroControlePNCP: "04312401000110-1-000123/2026" }), null);
  assert.equal(rotuloFonte(null), null);
});

test("linkDisputa: guarda para id de compra do Compras.gov fora dos 17 dígitos", () => {
  const base = "https://cnetmobile.estaleiro.serpro.gov.br/comprasnet-web/public/compras/acompanhamento-compra?compra=";
  for (const id of ["16000803", "25702905", "", "1930280590008202x"]) assert.equal(linkDisputa(base + id), null, id);
  assert.equal(linkDisputa(base + "19302805900082025"), base + "19302805900082025");
  // Edital do Compras.gov com id inválido cai na pesquisa montada dos dados (UASG + modalidade + número + ano).
  const html = htmlPortal({ usuarioNome: "Compras.gov.br", linkSistemaOrigem: base + "16000803", codigoUnidade: "160008", modalidadeNome: "Pregão - Eletrônico", numeroCompra: "90003/2026", anoCompra: 2026 });
  assert.match(html, /landing\?destino=acompanhamento-compra&amp;compra=16000805900032026/);
  assert.doesNotMatch(html, /compra=16000803"/);
});

test("htmlPortal: link do PNCP vira 'Ver edital no PNCP', nunca 'Acessar local da disputa'", () => {
  const html = htmlPortal({ fonte: "Diário", vinculoRegra: 2, numeroControlePncpVinculado: "00509968000148-1-001765/2026" });
  assert.match(html, />Ver edital no PNCP</);
  assert.doesNotMatch(html, /Acessar local da disputa/);
  assert.match(htmlPortal({ usuarioNome: "Licitanet", linkSistemaOrigem: "https://licitanet.com.br/processo/1" }), />Acessar local da disputa</);
});
