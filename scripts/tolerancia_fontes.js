// Tolerância comum dos robôs de fonte externa (usada em coletar_fontes_extras.js, coletar_bases_oficiais.js,
// estudo_obras.js e vigia_normas_obra.js).
//   contarFalha: portal que cai numa rodada (500, 403, rede) costuma voltar na seguinte. O robô guarda por fonte,
//     no blob de status que já grava em dados_robo, quantas rodadas seguidas ela falhou (falhasSeguidas) e só reprova
//     a rodada quando a MESMA fonte chega a FALHAS_SEGUIDAS_ALERTA (ou quando todas falham, regra de cada robô).
//   buscar: fetch com uma nova tentativa depois de uma espera curta quando a rede falha sem resposta HTTP
//     ("fetch failed"), e erro que diz a URL e a causa (ECONNRESET, ETIMEDOUT...). Antes o log dizia só "fetch failed".
//
// Variáveis:
//   FALHAS_SEGUIDAS_ALERTA  3
//   REDE_ESPERA_MS          5000 — espera antes da nova tentativa de rede
const FALHAS_SEGUIDAS_ALERTA = Number(process.env.FALHAS_SEGUIDAS_ALERTA) || 3;
const REDE_ESPERA_MS = Number(process.env.REDE_ESPERA_MS) || 5000;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// anterior = o registro desta fonte na rodada passada ({ falhasSeguidas, ... }) ou null.
function contarFalha(anterior) {
  const seguidas = (Number(anterior?.falhasSeguidas) || 0) + 1;
  return { seguidas, alerta: seguidas >= FALHAS_SEGUIDAS_ALERTA };
}

// Rodada reprova (exit 1) quando alguma fonte chegou ao alerta ou quando todas as fontes pedidas falharam.
const deveReprovar = ({ alertas, falhas, total }) => alertas > 0 || (falhas > 0 && falhas === total);

// "fetch failed" do Node esconde a causa em e.cause; tempo esgotado vem como TimeoutError.
function erroDeRede(e, url) {
  const detalhe = e?.cause?.code || e?.cause?.message;
  const texto = e?.name === "TimeoutError" ? "tempo esgotado" : detalhe ? `${e.message} (${detalhe})` : e?.message || String(e);
  return Object.assign(new Error(`${texto} em ${url}`), { rede: true, cause: e });
}

// fetch(url, opcoes) com timeoutMs por tentativa (o sinal de timeout não pode ser reaproveitado). Só repete erro de
// rede sem resposta; HTTP 4xx/5xx volta como resposta para quem chamou decidir. Tempo esgotado não repete (dobraria
// downloads longos).
async function buscar(url, { timeoutMs = 60000, esperaMs = REDE_ESPERA_MS, fetchFn = fetch, ...opcoes } = {}) {
  for (let tentativa = 0; ; tentativa++) {
    try {
      return await fetchFn(url, { ...opcoes, signal: globalThis.AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if (tentativa >= 1 || e?.name === "TimeoutError" || e?.name === "AbortError") throw erroDeRede(e, url);
      await dormir(esperaMs);
    }
  }
}

module.exports = { FALHAS_SEGUIDAS_ALERTA, contarFalha, deveReprovar, erroDeRede, buscar };
