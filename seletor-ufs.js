/* global module */
// Seletor de estados (UF) com várias marcações, para as páginas fora do painel (prospeccao.html, orgao.html, index.html).
// Pedido do dono (07/12): todo filtro de estado aceita 1, 2, 3... ou todos; nenhum marcado = todos. Mesmo comportamento e
// aparência do componente inline do painel.html (criarSeletorUfs), mas sem depender de nada do painel: o <select> nativo
// vira múltiplo e continua sendo a fonte do filtro (dispara "change"); a interação é pelo menu de caixas com busca,
// "Selecionar todos" e "Limpar seleção". Regras sem tela no topo (testadas em seletor-ufs.test.js). Estilo: seletor-ufs.css.
(function (raiz) {
  'use strict';
  const ESTADOS = [['AC', 'Acre'], ['AL', 'Alagoas'], ['AP', 'Amapá'], ['AM', 'Amazonas'], ['BA', 'Bahia'], ['CE', 'Ceará'], ['DF', 'Distrito Federal'],
    ['ES', 'Espírito Santo'], ['GO', 'Goiás'], ['MA', 'Maranhão'], ['MT', 'Mato Grosso'], ['MS', 'Mato Grosso do Sul'], ['MG', 'Minas Gerais'],
    ['PA', 'Pará'], ['PB', 'Paraíba'], ['PR', 'Paraná'], ['PE', 'Pernambuco'], ['PI', 'Piauí'], ['RJ', 'Rio de Janeiro'], ['RN', 'Rio Grande do Norte'],
    ['RS', 'Rio Grande do Sul'], ['RO', 'Rondônia'], ['RR', 'Roraima'], ['SC', 'Santa Catarina'], ['SP', 'São Paulo'], ['SE', 'Sergipe'], ['TO', 'Tocantins']];
  const SIGLAS = new Set(ESTADOS.map(([sigla]) => sigla));

  // Aceita o formato antigo (uma sigla ou "AM,PA") e o novo (lista): só siglas válidas, sem repetir, na ordem recebida.
  function normalizarUfs(valor) {
    const valores = Array.isArray(valor) ? valor : String(valor || '').split(',');
    return [...new Set(valores.map((uf) => String(uf || '').trim().toUpperCase()).filter((uf) => SIGLAS.has(uf)))];
  }
  // Texto curto do campo fechado: vazio ou os 27 = "Todos os estados"; até 2 siglas por extenso; depois "+N".
  function resumoUfs(ufs) {
    const lista = normalizarUfs(ufs);
    if (!lista.length || lista.length >= ESTADOS.length) return 'Todos os estados';
    return lista.length <= 2 ? lista.join(', ') : `${lista.slice(0, 2).join(', ')} +${lista.length - 2}`;
  }
  // O que vai para a consulta: nenhum ou os 27 marcados = sem filtro (lista vazia).
  function ufsDoFiltro(valor) {
    const lista = normalizarUfs(valor);
    return lista.length >= ESTADOS.length ? [] : lista;
  }
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function ufsDoSelect(select) {
    if (!select) return [];
    return ufsDoFiltro(select.multiple ? Array.from(select.selectedOptions).map((o) => o.value) : select.value);
  }
  function definirUfs(select, ufs) {
    const marcadas = new Set(normalizarUfs(ufs));
    Array.from(select.options).forEach((o) => { o.selected = marcadas.has(o.value); });
    atualizar(select);
  }

  function atualizar(select) {
    const componente = select && select._seletorUfs;
    if (!componente) return;
    const marcadas = normalizarUfs(Array.from(select.selectedOptions).map((o) => o.value));
    componente.querySelectorAll('input[type=checkbox]').forEach((caixa) => { caixa.checked = marcadas.includes(caixa.value); });
    const controle = componente.querySelector('.seletor-ufs-controle');
    const porExtenso = marcadas.length && marcadas.length < ESTADOS.length ? marcadas.join(', ') : 'todos os estados';
    controle.querySelector('.seletor-ufs-valor').textContent = resumoUfs(marcadas);
    controle.title = porExtenso.charAt(0).toUpperCase() + porExtenso.slice(1);
    controle.setAttribute('aria-label', `${componente.dataset.rotulo}: ${porExtenso}`);
  }

  // Transforma o <select> (de uma UF só, com ou sem a opção "Todas") no seletor de várias. Chamar uma vez por campo.
  function criar(select) {
    if (!select || select._seletorUfs) return;
    const inicial = normalizarUfs(select.value);
    const rotulo = select.labels && select.labels[0];
    select.multiple = true;
    select.innerHTML = ESTADOS.map(([sigla, nome]) => `<option value="${sigla}">${sigla} — ${nome}</option>`).join('');
    // O nativo some da tela e do teclado; o rótulo passa a apontar para o botão do componente.
    select.classList.add('seletor-ufs-nativo');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    const id = (select.id || 'uf') + '-seletor';
    const componente = document.createElement('div');
    componente.className = 'seletor-ufs';
    componente.dataset.rotulo = (rotulo && rotulo.textContent.trim()) || 'Estados';
    componente.innerHTML = `
      <button type="button" class="seletor-ufs-controle" id="${id}" aria-haspopup="true" aria-expanded="false"><span class="seletor-ufs-valor"></span></button>
      <span class="seletor-ufs-icone" aria-hidden="true"></span>
      <div class="seletor-ufs-menu">
        <input type="search" class="seletor-ufs-busca" placeholder="Buscar estado" aria-label="Buscar estado" autocomplete="off">
        ${ESTADOS.map(([sigla, nome]) => `<label class="seletor-ufs-opcao"><input type="checkbox" value="${sigla}"><span>${sigla} — ${nome}</span></label>`).join('')}
        <div class="seletor-ufs-acoes"><button type="button" data-ufs="todos">Selecionar todos</button><button type="button" data-ufs="limpar">Limpar seleção</button></div>
      </div>`;
    select.insertAdjacentElement('afterend', componente);
    select._seletorUfs = componente;
    if (rotulo) rotulo.htmlFor = id;

    const controle = componente.querySelector('.seletor-ufs-controle');
    const busca = componente.querySelector('.seletor-ufs-busca');
    const abrir = (aberto) => {
      if (aberto === componente.classList.contains('aberto')) return;
      componente.classList.toggle('aberto', aberto);
      controle.setAttribute('aria-expanded', String(aberto));
      if (aberto) busca.focus();
    };
    const avisar = () => { atualizar(select); select.dispatchEvent(new Event('change', { bubbles: true })); };
    controle.addEventListener('click', () => abrir(!componente.classList.contains('aberto')));
    busca.addEventListener('input', () => {
      const termo = semAcento(busca.value.trim());
      componente.querySelectorAll('.seletor-ufs-opcao').forEach((opcao) => { opcao.hidden = !!termo && !semAcento(opcao.textContent).includes(termo); });
    });
    // Enter na busca do menu não pode enviar o formulário da página.
    busca.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.preventDefault(); });
    componente.querySelectorAll('input[type=checkbox]').forEach((caixa) => {
      caixa.addEventListener('change', (ev) => {
        ev.stopPropagation(); // o "change" que a página ouve é o do <select>, disparado abaixo
        const opcao = Array.from(select.options).find((o) => o.value === caixa.value);
        if (opcao) opcao.selected = caixa.checked;
        avisar();
      });
    });
    componente.querySelector('.seletor-ufs-acoes').addEventListener('click', (ev) => {
      const acao = ev.target && ev.target.dataset && ev.target.dataset.ufs;
      if (!acao) return;
      Array.from(select.options).forEach((o) => { o.selected = acao === 'todos'; });
      avisar();
    });
    document.addEventListener('click', (ev) => { if (!componente.contains(ev.target)) abrir(false); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !componente.classList.contains('aberto')) return;
      abrir(false);
      controle.focus();
    });
    definirUfs(select, inicial);
  }

  const api = { ESTADOS, normalizarUfs, resumoUfs, ufsDoFiltro, ufsDoSelect, definirUfs, criar };
  raiz.SeletorUfs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
