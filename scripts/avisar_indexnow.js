// Avisa o Bing (e os outros buscadores do IndexNow: Yandex, Seznam, Naver) que as páginas públicas mudaram.
//
//   node scripts/avisar_indexnow.js
//
// Roda no fim de .github/workflows/publicar-cloudflare.yml, depois do deploy. Lê as URLs do sitemap.xml e manda
// todas numa chamada só para https://api.indexnow.org/indexnow. Sem env vars: a chave do IndexNow não é segredo, ela
// precisa estar publicada no próprio site (arquivo <chave>.txt na raiz) para o buscador conferir que o site é nosso.
// O Google não usa IndexNow: para ele valem o sitemap e o Search Console (passo a passo em _historico).
// Falha de rede não derruba a publicação: o passo do workflow tem continue-on-error.

const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const HOST = "licitaplena.com.br";
const CHAVE = "f32d27f287858c2f0669aee21224266b";

function urlsDoSitemap(xml) {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

function corpoDoAviso(urls) {
  return { host: HOST, key: CHAVE, keyLocation: `https://${HOST}/${CHAVE}.txt`, urlList: urls };
}

async function main() {
  const urls = urlsDoSitemap(fs.readFileSync(path.join(RAIZ, "sitemap.xml"), "utf8"));
  const resposta = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(corpoDoAviso(urls)),
  });
  // 200 e 202 são sucesso (202 = recebido, chave ainda em validação).
  console.log(`IndexNow: ${urls.length} URLs, resposta ${resposta.status}`);
  if (resposta.status !== 200 && resposta.status !== 202) process.exitCode = 1;
}

if (require.main === module) main().catch((e) => { console.error(`IndexNow falhou: ${e.message}`); process.exitCode = 1; });

module.exports = { urlsDoSitemap, corpoDoAviso, CHAVE, HOST };
