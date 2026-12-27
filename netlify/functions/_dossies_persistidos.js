// O Blob mantém a leitura extremamente rápida; o Supabase é a fonte durável e
// consultável do dossiê (status, versão e conteúdo), inclusive para auditoria.
// Compartilhado entre a rota do resumo e o processamento de segundo plano do Gateway:
// qualquer caminho que conclua um dossiê precisa gravá-lo aqui.
const SUPABASE_URL = "https://lsqjamqvmrcyrvowndiu.supabase.co";
const { conferirEvidenciasDoResumo } = require("./_resumo_evidencias");

// Dossiê não expira por idade: o edital publicado não muda. Só a versão do formato
// (conferida por quem lê) ou o status invalidam um dossiê.
// conferir: false devolve o dossiê como gravado (o Pergunte ao Edital só precisa do texto oficial).
async function buscarDossiePersistido(numeroControlePNCP, { conferir = true } = {}) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!chave || !numeroControlePNCP) return null;
  try {
    const url = `${SUPABASE_URL}/rest/v1/dossies_editais?numero_controle_pncp=eq.${encodeURIComponent(numeroControlePNCP)}&select=dossie,versao`;
    const resposta = await fetch(url, { headers: { apikey: chave, Authorization: `Bearer ${chave}` } });
    if (!resposta.ok) return null;
    const linha = (await resposta.json())[0];
    if (!linha || !linha.dossie) return null;
    const dossie = { ...linha.dossie, versao: linha.versao || linha.dossie.versao };
    return conferir ? conferirEvidenciasDoResumo(dossie) : dossie;
  } catch (e) {
    return null;
  }
}

async function salvarDossiePersistido(numeroControlePNCP, dossie) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!chave || !numeroControlePNCP || !dossie) return false;
  dossie = conferirEvidenciasDoResumo(dossie);
  try {
    const resposta = await fetch(`${SUPABASE_URL}/rest/v1/dossies_editais?on_conflict=numero_controle_pncp`, {
      method: "POST",
      headers: {
        apikey: chave,
        Authorization: `Bearer ${chave}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify([{
        numero_controle_pncp: numeroControlePNCP,
        versao: dossie.versao,
        status: dossie.modoDegradado || dossie.metadadosIndisponiveis || dossie.estrutura?.coberturaLeitura?.parcial || dossie.estrutura?.coberturaSintese?.parcial ? "parcial" : "pronto",
        fonte_lida: Boolean(dossie.fonteLida),
        dossie,
        atualizado_em: new Date().toISOString(),
        gerado_em: dossie.geradoEm || new Date().toISOString(),
      }]),
    });
    // fetch não lança em 4xx/5xx: sem esta checagem uma gravação recusada passava em silêncio.
    if (!resposta.ok) console.error(`dossies_editais: gravação recusada HTTP ${resposta.status} ${numeroControlePNCP}: ${(await resposta.text().catch(() => "")).slice(0, 300)}`);
    return resposta.ok;
  } catch (e) {
    // O resumo atual continua válido mesmo se a camada de auditoria estiver indisponível.
    console.error(`dossies_editais: gravação falhou ${numeroControlePNCP}: ${e.message}`);
    return false;
  }
}

// Pedido de dossiê feito por um clique sem resumo pronto. Só zera a conclusão: as
// tentativas anteriores continuam valendo, para um edital que sempre falha não voltar
// a ser processado a cada clique. Quem gera é scripts/gerar_dossies_gemini.js.
// novaLeitura (botão do resumo parcial): zera as tentativas para o robô ler o edital outra vez.
// usuario: pedido de cliente conta no teto diário por pessoa (limitarFilaDossies); edital que já está na fila
// esperando não conta de novo (reabrir o mesmo resumo não gasta). Devolve { ok:false, status:429 } acima do teto.
// Falha de infraestrutura (sem chave, POST recusado, exceção) devolve { ok:false, motivo } SEM status: quem chama
// não bloqueia o cliente por isso (só o teto 429 bloqueia), mas também não promete que o robô vai ler.
async function enfileirarDossie(numeroControlePNCP, { novaLeitura = false, usuario = null } = {}) {
  const chave = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!chave || !numeroControlePNCP) return { ok: false, motivo: !chave ? "fila sem chave de serviço" : "edital sem número PNCP" };
  const pedidoNovo = Boolean(usuario) && (novaLeitura || !(await jaNaFila(numeroControlePNCP, chave)));
  if (pedidoNovo) {
    const teto = await require("./_auth").limitarFilaDossies(usuario);
    if (!teto.ok) return teto;
  }
  try {
    const resposta = await fetch(`${SUPABASE_URL}/rest/v1/fila_dossies?on_conflict=numero_controle_pncp`, {
      method: "POST",
      headers: {
        apikey: chave,
        Authorization: `Bearer ${chave}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify([{ numero_controle_pncp: numeroControlePNCP, concluido_em: null, ...(novaLeitura ? { tentativas: 0 } : {}) }]),
    });
    if (!resposta.ok) {
      console.error(`fila_dossies: pedido recusado HTTP ${resposta.status} ${numeroControlePNCP}`);
      return { ok: false, motivo: `fila recusou o pedido (HTTP ${resposta.status})` };
    }
    // Pedido novo do cliente não espera o cron do GitHub (incidente 23/11); sem token configurado, não faz nada.
    if (pedidoNovo) await require("./_disparo_robos").dispararWorkflows(["gerar-dossies.yml"]);
  } catch (e) {
    // A ficha oficial continua sendo exibida; o boletim ainda alimenta a fila.
    console.error(`fila_dossies: pedido falhou ${numeroControlePNCP}: ${e.message}`);
    return { ok: false, motivo: "falha ao gravar na fila" };
  }
  return { ok: true };
}

// Falha na leitura conta como "não está na fila": na dúvida o pedido entra no teto (protege a fila de todos).
async function jaNaFila(numeroControlePNCP, chave) {
  try {
    const url = `${SUPABASE_URL}/rest/v1/fila_dossies?numero_controle_pncp=eq.${encodeURIComponent(numeroControlePNCP)}&concluido_em=is.null&select=numero_controle_pncp`;
    const resposta = await fetch(url, { headers: { apikey: chave, Authorization: `Bearer ${chave}` }, signal: globalThis.AbortSignal.timeout(3000) });
    return resposta.ok && (await resposta.json()).length > 0;
  } catch {
    return false;
  }
}

module.exports = { buscarDossiePersistido, salvarDossiePersistido, enfileirarDossie };
