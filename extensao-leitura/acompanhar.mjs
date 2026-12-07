// Popup, seção "Acompanhar chat". Injeta vigiarChat na aba ativa (clique do usuário) ou para o acompanhamento.
// Empresa/opções ficam no localStorage do popup (só no navegador). A permissão de site do LicitaPlena só é pedida se
// o usuário deixar marcado "avisar também no celular e no e-mail" (padrão: marcado, é o que faz o aviso chegar na hora).
import { pararChat, vigiarChat } from './acompanhar-chat.mjs';
import { PREFIXO_ABA, estadoVigia } from './acompanhar-estado.mjs';
import { PLATAFORMAS, STATUS, origensPlataforma, plataformaDe, vigiarChatPlataforma } from './chat-plataformas.mjs';
import { PORTAL, ehPortal, origensLicitaPlena } from './diagnostico.mjs';
import { oferecerDiagnostico } from './diagnostico-popup.mjs';

const $ = id => document.getElementById(id);
const status = $('acompanharStatus');
const CHAVE = 'lp-acompanhar-config';
const MSG = {
  pagina_nao_suportada: 'Abra a página do pregão (Compras.gov, BLL, BNC, Licitações-e, Licitanet, Licitar Digital, BBMNET, Compras RJ/MG, BEC SP, e-Compras AM ou Petronect) e clique de novo.',
  nao_estava: 'Esta aba não estava sendo acompanhada.',
};
const cnpjValido = d => {
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const dv = n => { let s = 0, p = n - 7; for (let i = 0; i < n; i++) { s += Number(d[i]) * p--; if (p < 2) p = 9; } return (s % 11 < 2 ? 0 : 11 - (s % 11)); };
  return dv(12) === Number(d[12]) && dv(13) === Number(d[13]);
};
const guardado = () => { try { return JSON.parse(globalThis.localStorage.getItem(CHAVE)) || {}; } catch { return {}; } };
const g = guardado();
$('acompanharCnpj').value = g.cnpj || '';
$('acompanharNome').value = g.nome || '';
$('acompanharSom').checked = g.som !== false;
$('acompanharGravar').checked = g.gravar !== false;

// URL da aba ativa lida ao abrir o popup (activeTab), para o pedido de permissão sair síncrono no clique.
let abaAtual = null;
void chrome.tabs.query({ active: true, currentWindow: true }).then(([a]) => { abaAtual = a; }).catch(() => {});
// Estado ao vivo ("Vigiando o chat de X — última leitura há N s"): lê o registro que o service worker guarda. Mostra a
// aba atual; se ela não está sendo vigiada, mostra outra aba que esteja (o usuário abriu o popup fora da sala).
const mostrarEstado = async () => {
  const tudo = await chrome.storage.session.get(null);
  const abas = Object.entries(tudo).filter(([k]) => k.startsWith(PREFIXO_ABA));
  const daqui = abas.find(([k]) => k === PREFIXO_ABA + abaAtual?.id) || abas[0];
  $('acompanharEstado').textContent = estadoVigia(daqui?.[1]).texto;
};
const atualizarEstado = () => { void mostrarEstado().catch(() => {}); };
atualizarEstado();
globalThis.setInterval(atualizarEstado, 1000);
// Sem aba do LicitaPlena aberta a mensagem não tem por onde sair (a extensão não faz rede): abre uma em segundo plano.
const garantirLicitaPlena = async () => {
  const origens = origensLicitaPlena(chrome.runtime.getManifest());
  if ((await chrome.tabs.query({ url: origens })).length) return '';
  await chrome.tabs.create({ url: origens[0].replace('*', 'sistema'), active: false });
  return '\nAbri o LicitaPlena em outra aba: entre na sua conta e deixe essa aba aberta, é por ela que o aviso vai para o celular e o e-mail.';
};
const executar = async (tabId, func, args = []) => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args }))?.[0]?.result;

$('acompanharIniciar').addEventListener('click', () => {
  const cnpj = $('acompanharCnpj').value.replace(/\D/g, '');
  const cfg = { cnpj, nome: $('acompanharNome').value.trim(), som: $('acompanharSom').checked, gravar: $('acompanharGravar').checked };
  if (cnpj && !cnpjValido(cnpj)) { status.textContent = 'CNPJ inválido: confira os dígitos (ou deixe em branco).'; return; }
  try { globalThis.localStorage.setItem(CHAVE, JSON.stringify(cfg)); } catch { /* sem armazenamento */ }
  // Pedido de permissão precisa ser a primeira coisa do clique (gesto do usuário). Um pedido só: o portal (para voltar a
  // acompanhar sozinho se a página recarregar) e, se "gravar", o LicitaPlena. Recusar só o portal não impede acompanhar.
  // Plataforma da aba (lida ao abrir o popup): pede só as origens dela; senão, as do Compras.gov.
  const plataforma = plataformaDe(abaAtual?.url);
  const origens = plataforma ? origensPlataforma(plataforma) : [PORTAL];
  const pedido = chrome.permissions.request({ origins: [...origens, ...(cfg.gravar ? origensLicitaPlena(chrome.runtime.getManifest()) : [])] });
  (async () => {
    const aceito = await pedido.catch(() => false);
    if (!aceito && cfg.gravar) { status.textContent = 'Sem a permissão do LicitaPlena não consigo avisar no celular e no e-mail. Aceite o pedido do Chrome ou desmarque essa opção.'; return; }
    const [aba] = await chrome.tabs.query({ active: true, currentWindow: true });
    const r = await executar(aba.id, plataforma ? vigiarChatPlataforma : vigiarChat, [{ empresaCnpj: cnpj, empresaNome: cfg.nome, som: cfg.som, gravar: cfg.gravar }]);
    const lp = cfg.gravar && r?.status === 'iniciado' ? await garantirLicitaPlena().catch(() => '') : '';
    atualizarEstado();
    if (plataforma && r?.status === 'iniciado') {
      status.textContent = `${PLATAFORMAS[plataforma].nome} (${STATUS[plataforma]}): acompanhando esta aba (${r.jaNaTela} mensagens do órgão já na tela, não alertam). Mantenha a aba aberta e o computador ligado.`;
      if (!r.jaNaTela) { status.textContent += '\nNão reconheci nenhuma mensagem do pregoeiro na tela. Abra o chat/mensagens da sessão; se elas aparecem e mesmo assim nada é lido, avise a equipe.'; }
      status.textContent += lp;
      return;
    }
    status.textContent = r?.status === 'iniciado'
      ? `Acompanhando esta aba (${r.jaNaTela} mensagens já na tela, não alertam). Mantenha a aba aberta e o computador ligado.${aceito ? ' Se a página recarregar ou a sessão cair, volto a vigiar sozinho quando a sala reabrir.' : ' Sem a permissão do portal: se a página recarregar, clique "Acompanhar" de novo.'}`
      : MSG[r?.status] || 'Não foi possível iniciar nesta aba.';
    status.textContent += lp;
    // Chat visível mas 0 mensagens lidas = seletor diferente (sala de disputa ainda não mapeada).
    if (r?.status === 'iniciado' && r.jaNaTela === 0) status.textContent += '\nNão achei nenhuma mensagem na tela. Se o chat está aberto e tem mensagens, envie o diagnóstico abaixo.';
    if ((r?.status === 'iniciado' && r.jaNaTela === 0) || (r?.status === 'pagina_nao_suportada' && ehPortal(aba.url))) oferecerDiagnostico('acompanhar', r.jaNaTela === 0 ? 'chat_vazio' : r.status);
  })().catch(() => { status.textContent = 'Falha ao iniciar. Reabra a extensão na página do pregão.'; });
});

$('acompanharParar').addEventListener('click', () => {
  (async () => {
    const [aba] = await chrome.tabs.query({ active: true, currentWindow: true });
    const r = await executar(aba.id, pararChat);
    atualizarEstado();
    status.textContent = r?.status === 'parado' ? 'Parei de acompanhar esta aba.' : MSG[r?.status] || 'Não foi possível parar.';
  })().catch(() => { status.textContent = 'Falha ao parar. Feche ou recarregue a aba do pregão.'; });
});
