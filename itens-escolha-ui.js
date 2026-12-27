/* global module */
// Escolha dos itens do edital ("Vou participar"), dentro de Itens do processo (itens-processo-ui.js).
// Edital com centenas de itens: a empresa marca só os seus. Item não marcado fica guardado e fora da proposta
// e do arquivo para o portal (coluna participar, supabase/operacao_itens_participar.sql).
// Servidor: kit-documentos lerEscolha / salvarEscolha / salvarOferta (_itens_processo.js), que valida tudo de novo.
// Ordem de carga no navegador: precificacao-item.js, este arquivo, itens-processo-ui.js.
(function (global) {
  'use strict';
  // tipoBeneficio do PNCP: 1 exclusivo ME/EPP, 2 subcontratação ME/EPP, 3 cota reservada ME/EPP, 4 sem benefício, 5 não se aplica.
  const RESTRITOS = new Set([1, 3]);
  const restrito = (tipo) => RESTRITOS.has(tipo);
  const ehMeEpp = (porte) => ['mei', 'me', 'epp'].includes(porte);
  const classe = (tipo) => (tipo === 1 ? 'exclusivo' : tipo === 3 ? 'cota' : 'ampla');
  const ROTULO = { exclusivo: 'Exclusivo ME/EPP', cota: 'Cota reservada ME/EPP', ampla: 'Ampla concorrência' };
  const FILTROS = [['todos', 'Todos os itens'], ['selecionados', 'Só os que vou participar'], ['nao_selecionados', 'Só os que não marquei'],
    ['exclusivo', 'Exclusivos ME/EPP'], ['cota', 'Cota reservada ME/EPP'], ['ampla', 'Ampla concorrência']];

  // Valor digitado em pt-BR → texto canônico do servidor ("52,00" → "52.00", "1.500,00" → "1500.00").
  // Ponto sozinho segue valendo como decimal ("1.10"), como antes; com 2 casas, "1.500" só pode ser milhar.
  function normalizarDecimal(digitado, casas) {
    let t = String(digitado ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
    if (t.includes(',')) {
      if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(t)) t = t.replace(/\./g, '');
      t = t.replace(',', '.');
    } else if (casas < 3 && /^\d{1,3}(?:\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return t.replace(/^0+(?=\d)/, '');
  }
  // Texto canônico do banco → campo em pt-BR com milhar ("1500.00" → "1.500,00").
  function campoReais(valor) {
    if (valor === null || valor === undefined || valor === '') return '';
    const [i, f = ''] = String(valor).split('.');
    return `${i.replace(/\B(?=(\d{3})+$)/g, '.')},${f.padEnd(2, '0')}`;
  }
  // Número do item como a pessoa escreve ("007" = "7"); texto livre fica como está.
  const chaveNumero = (identificador) => { const t = String(identificador ?? '').trim(); return /^\d{1,18}$/.test(t) ? String(BigInt(t)) : t.toLowerCase(); };

  // "3, 7, 10-15" → { ok, numeros: Set de textos, erros: [pedaços que não entendi] }. Aceita vírgula, ponto e vírgula,
  // espaço, "a"/"até" e travessão nas faixas. Faixa invertida vale ("15-10"). Teto de 10.000 números por faixa.
  function lerFaixas(texto) {
    const numeros = new Set(), erros = [];
    const t = String(texto ?? '').toLowerCase().replace(/\s*(?:-|–|—|\ba\b|\baté\b)\s*/g, '-');
    for (const pedaco of t.split(/[\s,;]+/).filter(Boolean)) {
      const m = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(pedaco);
      if (!m) { erros.push(pedaco); continue; }
      let a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
      if (a > b) [a, b] = [b, a];
      if (a < 1 || b - a > 10000) { erros.push(pedaco); continue; }
      for (let n = a; n <= b; n++) numeros.add(String(n));
    }
    return { ok: numeros.size > 0 && erros.length === 0, numeros, erros };
  }

  const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  function filtrarItens(itens, { busca = '', filtro = 'todos' } = {}) {
    const b = semAcento(busca).trim(), numero = /^\d+$/.test(b) ? String(BigInt(b)) : null;
    const achados = itens.filter((i) => {
      if (filtro === 'selecionados' && !i.participar) return false;
      if (filtro === 'nao_selecionados' && i.participar) return false;
      if (['exclusivo', 'cota', 'ampla'].includes(filtro) && classe(i.tipoBeneficio) !== filtro) return false;
      if (!b) return true;
      if (numero !== null && chaveNumero(i.identificador) === numero) return true;
      // Busca por número acha o item com aquele número (o 1 não traz o 12); texto procura também no identificador.
      return semAcento(`${numero === null ? i.identificador : ''} ${i.descricao} ${i.marca || ''} ${i.modelo || ''}`).includes(b);
    });
    // Número digitado: o item com esse número vem primeiro; depois os que citam o número na descrição ("500 folhas").
    return numero === null ? achados : [...achados.filter((i) => chaveNumero(i.identificador) === numero), ...achados.filter((i) => chaveNumero(i.identificador) !== numero)];
  }
  // ---------- Licitação por lote ----------
  // O PNCP não informa o lote do item (a API de itens não tem o campo). Alguns órgãos escrevem na descrição
  // ("LOTE 01 - ...", "GRUPO 2: ..."): isso vira só SUGESTÃO, o cliente confirma. Lote "01" e "1" são o mesmo.
  function detectarLote(descricao) {
    const m = /^\s*(?:lote|grupo)\s*(?:n[º°o.]?\s*)?(\d{1,4}|[a-z])(?=$|[\s\-–—:.,;)])/i.exec(String(descricao ?? ''));
    return m ? (/^\d+$/.test(m[1]) ? String(Number(m[1])) : m[1].toUpperCase()) : null;
  }
  // Mesmo formato do servidor (normalizarLote em _itens_processo.js): "Lote 01" = "01" = "1"; letras em maiúscula.
  function normalizarLote(v) {
    const t = String(v ?? '').replace(/\s+/g, ' ').trim().replace(/^lote(?:\s+|(?=\d)|$)/i, '');
    return !t ? null : /^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, '') : t.toUpperCase();
  }
  const COLLATOR = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  const exato = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // desempate: o collator acha "01" = "1" e "a" = "A"
  // Lotes na ordem natural ("2" antes de "10"), itens sem lote no fim; a ordem dos itens dentro do lote é mantida.
  const ordenarPorLote = (lista) => [...lista].sort((a, b) => (a.lote ? 0 : 1) - (b.lote ? 0 : 1) || COLLATOR.compare(a.lote || '', b.lote || '') || exato(a.lote || '', b.lote || ''));
  // Em lote não se cota item solto: marcar/tirar um item leva o lote inteiro junto.
  function completarLotes(lista, itens) {
    const nomes = new Set(lista.map((i) => i.lote).filter(Boolean));
    if (!nomes.size) return lista;
    const ids = new Set(lista.map((i) => i.id));
    return [...lista, ...itens.filter((i) => i.lote && nomes.has(i.lote) && !ids.has(i.id))];
  }
  // "Marcar/Desmarcar todos do filtro": os do filtro mais os do mesmo lote que ainda mudam. É esta lista inteira
  // que passa pela confirmação de ME/EPP (item exclusivo que entra pelo lote também pergunta).
  const listaDoFiltro = (visiveis, itens, participar) => completarLotes(visiveis.filter((i) => i.participar !== participar), itens).filter((i) => i.participar !== participar);
  // Sugestão lida da descrição só para itens ainda sem lote: { nome: [itens] }.
  function sugestoesDeLote(itens) {
    const grupos = {};
    for (const i of itens) { const n = i.lote ? null : detectarLote(i.descricao); if (n) (grupos[n] = grupos[n] || []).push(i); }
    return grupos;
  }

  // ---------- Divergência entre sistema e Termo de Referência ----------
  // Número de controle do PNCP a partir do link do edital (pncp.gov.br/app/editais/CNPJ/ANO/SEQ), para a IA ler o edital.
  // Formato oficial com 6 dígitos ("...-1-000045/2026"): a IA acha o edital já lido pelo texto exato.
  function idPncpDaUrl(url) {
    try {
      const u = new URL(String(url || ''));
      const p = u.hostname === 'pncp.gov.br' ? /^\/app\/editais\/(\d{14})\/(\d{4})\/(\d{1,6})\/?$/.exec(u.pathname) : null;
      return p ? `${p[1]}-1-${p[3].padStart(6, '0')}/${p[2]}` : null;
    } catch { return null; }
  }
  // Caminho inverso de idPncpDaUrl: página pública do edital no PNCP, onde ficam o edital e o TR.
  function linkPncp(id) {
    const m = /^(\d{14})-\d+-(\d+)\/(\d{4})$/.exec(String(id || ''));
    return m ? `https://pncp.gov.br/app/editais/${m[1]}/${m[3]}/${Number(m[2])}` : null;
  }
  // Pergunta à IA do edital (/api/ia-edital, até 3000 letras): itens como o sistema mostra, para o TR dizer o que vale.
  // Itens que não cabem ficam de fora e são contados (a pessoa compara o resto em outra rodada).
  // shortcut: no máximo 5 itens por pergunta (a IA responde bem poucos de cada vez); o resto a tela lista para a próxima rodada.
  const MAX_COMPARAR = 5;
  const GENERICAS_ITEM = /^(material|materiais|servico|servicos|aquisicao|contratacao|fornecimento|caixa|unidade|und|tipo|item|lote|formato|marca|modelo|de|da|do|para|com)$/i;
  function perguntaComparacao(itens, limite = 3000) {
    const topo = 'Compare cada item abaixo com o Termo de Referência e o edital (não com o sistema). Para cada item, cite o trecho do TR e informe: quantidade, unidade, especificação ou descrição complementar e marca exigida ou indicada. Aponte toda divergência com a descrição abaixo. Se o item não estiver no TR, responda "não encontrado no TR". Não invente dados.\nItens (como aparecem no sistema):';
    // Linha "Itens: SAL; OVO BRANCO" no começo: o servidor busca esses nomes no edital mesmo com 3 letras
    // (as outras palavras precisam de 4). Pula código numérico e palavra genérica ("MATERIAL", "SERVIÇO").
    const nome = (i) => String(i.descricao || '').split(/[\s,;:.()/|-]+/)
      .filter((p) => /\p{L}{3,}/u.test(p) && !GENERICAS_ITEM.test(p.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))).slice(0, 2).join(' ').slice(0, 60);
    const montarTexto = (linhas, nomes) => `Itens: ${[...new Set(nomes.filter(Boolean))].join('; ')}\n${topo}${linhas.join('')}`;
    const linhas = [], nomes = [];
    for (const i of itens) {
      const q = String(i.quantidade ?? '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      const linha = `\n- ${i.lote ? `Lote ${i.lote}, ` : ''}item ${i.identificador}: ${String(i.descricao || '').replace(/\s+/g, ' ').slice(0, 220)} | quantidade ${q || '?'}${i.unidade ? ` ${i.unidade}` : ''}`;
      if (linhas.length >= MAX_COMPARAR || montarTexto([...linhas, linha], [...nomes, nome(i)]).length > limite) break;
      linhas.push(linha); nomes.push(nome(i));
    }
    const usados = linhas.length;
    return { texto: montarTexto(linhas, nomes), usados, fora: itens.length - usados, itensFora: itens.slice(usados) };
  }

  // Itens que a empresa não ME/EPP estaria marcando nos exclusivos/cota: pedem confirmação.
  const bloqueadosParaPorte = (itens, porte) => (ehMeEpp(porte) ? [] : itens.filter((i) => restrito(i.tipoBeneficio)));
  function textoConfirmacao(n, porte) {
    const quem = porte === null ? 'O porte da empresa não está informado no Perfil da empresa' : 'Sua empresa não é ME/EPP (Perfil da empresa)';
    return `${quem}. ${n === 1 ? '1 item é exclusivo' : `${n} itens são exclusivos`} para ME/EPP ou cota reservada: só microempresa e empresa de pequeno porte podem participar. Marcar mesmo assim?`;
  }
  function textoPorte(porte) {
    if (ehMeEpp(porte)) return { situacao: 'ok', texto: `Empresa ${porte === 'mei' ? 'MEI' : porte.toUpperCase()}: pode entrar nos itens exclusivos ME/EPP e na cota reservada.` };
    if (porte === 'demais') return { situacao: 'atrasado', texto: 'Sua empresa não é ME/EPP: não pode participar dos itens exclusivos ME/EPP nem da cota reservada.' };
    return { situacao: 'atencao', texto: 'Porte não informado. Informe no Perfil da empresa para saber se pode entrar nos itens exclusivos ME/EPP.' };
  }

  // Fila da escolha: a tela marca na hora (otimista) e aqui os cliques se juntam por uma espera curta e viram
  // um salvarEscolha por valor (marcar / tirar), um pedido por vez. Clique novo no mesmo item vence o anterior.
  // aoGravar(ids, valor): o banco confirmou. aoFalhar(ids, valor, erro): não gravou; ids que já têm clique mais novo ficam de fora.
  function criarFila({ chamar, espera = 250, aoGravar = () => {}, aoFalhar = () => {}, agendar = (f, ms) => setTimeout(f, ms), cancelar = (t) => clearTimeout(t) }) {
    const pendente = new Map(), emVoo = new Map();
    let timer = null, salvando = null;
    async function gravarLote(lote) {
      for (const valor of [true, false]) {
        const ids = [...lote].filter(([, v]) => v === valor).map(([id]) => id);
        if (!ids.length) continue;
        const { r, j } = await chamar({ acao: 'salvarEscolha', itemIds: ids, participar: valor });
        for (const id of ids) emVoo.delete(id);
        if (r && r.ok && Number.isInteger(j?.gravados)) aoGravar(ids, valor);
        else aoFalhar(ids.filter((id) => !pendente.has(id)), valor, j?.erro || null, ids.length);
      }
    }
    async function descarregar() {
      if (timer !== null) { cancelar(timer); timer = null; }
      if (salvando) return salvando;
      salvando = (async () => {
        while (pendente.size) {
          const lote = new Map(pendente); pendente.clear();
          for (const [id, v] of lote) emVoo.set(id, v);
          await gravarLote(lote);
        }
      })().finally(() => { salvando = null; });
      return salvando;
    }
    return {
      enfileirar(ids, valor) {
        for (const id of ids) pendente.set(id, valor);
        if (timer !== null) cancelar(timer);
        timer = agendar(() => { timer = null; void descarregar(); }, espera);
      },
      descarregar,
      pendentes: () => pendente.size + emVoo.size,
      // Valor ainda não confirmado pelo banco (undefined = nada pendente para o item).
      desejado: (id) => (pendente.has(id) ? pendente.get(id) : emVoo.get(id)),
    };
  }

  // chamar(corpo) -> { r, j } (nunca lança). total(quantidade, valor) -> centavos BigInt ou null; reais(centavos) -> texto.
  // aoMudar(item): oferta salva (a casca atualiza o cartão). aoSalvar(): avisa o kit que a proposta mudou.
  // requisitar(url, opções) + idPncp: botão "Comparar com o termo de referência" (sem eles, só o aviso fixo).
  function montar({ alvo, doc, chamar, total, reais, aoMudar = () => {}, aoSalvar = () => {}, confirmar = (t) => global.confirm(t), requisitar = null, idPncp = null }) {
    let itens = [], porte = null, vivo = true, filtro = 'todos', busca = '', pagina = 1, tamanho = 10, loteDisponivel = false;
    const PG = global.LicitaPaginacao;
    const h = (tag, attrs = {}, ...filhos) => {
      const e = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'texto') e.textContent = v; else if (k === 'classe') e.className = v; else e.setAttribute(k, v === true ? '' : String(v));
      }
      e.append(...filhos.filter((f) => f !== null && f !== undefined && f !== false));
      return e;
    };
    alvo.hidden = true;
    alvo.className = 'itens-escolha';
    alvo.setAttribute('aria-labelledby', 'itens-escolha-titulo');
    alvo.innerHTML = `<h3 id="itens-escolha-titulo">Em quais itens você vai participar?</h3>
      <p class="itens-escolha-contador" data-escolha-contador></p>
      <p class="itens-apoio" data-escolha-total></p>
      <p class="selo-porte" data-escolha-porte></p>
      <p class="itens-apoio">Só os itens marcados entram na proposta e no arquivo para o portal. Os outros ficam guardados aqui. Preço, marca e modelo salvam ao sair do campo.</p>
      <div class="itens-aviso-tr" role="note" data-escolha-aviso-tr>
        <p><strong>Confira cada item no Termo de Referência antes de cotar.</strong> A descrição que aparece aqui (PNCP) e no Compras.gov.br costuma ser a descrição padrão do catálogo (CATMAT/CATSER), porque o órgão nem sempre consegue criar uma nova. A especificação real, a quantidade, a unidade e a marca exigida podem estar só no TR, e muitas vezes são diferentes ou mais completas. <strong>Vale o que está no Termo de Referência.</strong></p>
        <div class="itens-acoes"><button type="button" data-escolha-comparar hidden>Comparar com o termo de referência</button></div>
        <div class="itens-comparacao" data-escolha-comparacao role="status" aria-live="polite"></div>
      </div>
      <details class="itens-lote" data-escolha-lote hidden>
        <summary>Licitação por lote (grupo)? Agrupe os itens aqui</summary>
        <p class="itens-apoio">O PNCP não informa o lote dos itens. Se o edital julga por lote, agrupe conforme o edital: em lote você cota <strong>todos</strong> os itens do lote, com um total por lote. Marcar ou tirar um item leva o lote inteiro.</p>
        <p class="itens-apoio" data-escolha-lote-sugestao hidden></p>
        <div class="itens-acoes"><button type="button" data-escolha-lote-aplicar hidden>Agrupar como está na descrição</button></div>
        <form class="itens-escolha-atalho" data-escolha-lote-form novalidate>
          <div class="itens-campo"><label for="itens-escolha-lote-nome">Nome do lote</label><input id="itens-escolha-lote-nome" name="nome" maxlength="40" autocomplete="off" placeholder="Ex.: 1"></div>
          <div class="itens-campo"><label for="itens-escolha-lote-itens">Itens do lote</label><input id="itens-escolha-lote-itens" name="faixas" autocomplete="off" placeholder="Ex.: 1-8, 12"></div>
          <div class="itens-acoes"><button type="submit">Agrupar em lote</button><button type="button" data-escolha-lote-soltar>Tirar estes itens do lote</button></div>
        </form>
        <p class="itens-escolha-estado" data-escolha-lote-estado role="status" aria-live="polite"></p>
      </details>
      <div class="itens-escolha-filtros">
        <div class="itens-campo"><label for="itens-escolha-busca">Buscar item (número ou texto)</label><input id="itens-escolha-busca" type="search" data-escolha-busca autocomplete="off" placeholder="Ex.: 12 ou papel A4"></div>
        <div class="itens-campo"><label for="itens-escolha-filtro">Mostrar</label><select id="itens-escolha-filtro" data-escolha-filtro></select></div>
      </div>
      <div class="itens-acoes"><button type="button" data-escolha-marcar></button><button type="button" data-escolha-desmarcar></button></div>
      <form class="itens-escolha-atalho" data-escolha-atalho novalidate>
        <div class="itens-campo"><label for="itens-escolha-faixas">Só quero os itens</label><input id="itens-escolha-faixas" name="faixas" inputmode="text" autocomplete="off" placeholder="Ex.: 3, 7, 10-15" aria-describedby="itens-escolha-faixas-ajuda"></div>
        <p class="itens-apoio" id="itens-escolha-faixas-ajuda">Marca só estes números e tira os outros da proposta.</p>
        <div class="itens-acoes"><button type="submit">Ficar só com estes itens</button></div>
      </form>
      <p class="itens-escolha-estado" data-escolha-estado role="status" aria-live="polite"></p>
      <div class="tabela-rolagem" tabindex="0" role="region" aria-label="Itens do edital para escolher"><table class="itens-escolha-tabela"><thead><tr>
        <th scope="col">Vou participar</th><th scope="col">Item</th><th scope="col">Descrição</th><th scope="col">Tipo</th><th scope="col">Quantidade</th>
        <th scope="col">Preço unitário (R$)</th><th scope="col">Marca</th><th scope="col">Modelo</th><th scope="col">Total</th></tr></thead><tbody data-escolha-linhas></tbody></table></div>
      <div data-escolha-paginas></div>`;
    const el = (s) => alvo.querySelector(s);
    el('[data-escolha-filtro]').replaceChildren(...FILTROS.map(([v, t]) => h('option', { value: v, texto: t })));
    const escrever = (sel) => (t, situacao) => { const p = el(sel); p.textContent = t || ''; p.dataset.situacao = situacao || ''; };
    const estado = escrever('[data-escolha-estado]');
    // Resultado do lote logo abaixo do formulário dele (27/12: a mensagem geral ficava ~500 px abaixo, fora da vista).
    const estadoLote = escrever('[data-escolha-lote-estado]');
    // Com lotes, a lista vem agrupada por lote (menos na busca, que põe o número digitado primeiro).
    const visiveis = () => { const v = filtrarItens(itens, { busca, filtro }); return itens.some((i) => i.lote) && !busca.trim() ? ordenarPorLote(v) : v; };
    const doLote = (nome) => itens.filter((i) => i.lote === nome);
    function somaLote(nome) {
      let soma = 0n, semPreco = 0;
      for (const i of doLote(nome)) { const t = total(i.quantidade, i.valorUnitario); if (t === null) semPreco++; else soma += t; }
      return `Total do lote: ${reais(soma)}${semPreco ? ` (${semPreco} sem preço)` : ''}`;
    }
    // Cabeçalhos de lote na tela: caixa marcada só com o lote inteiro marcado; total soma todos os itens do lote.
    function atualizarLotes() {
      for (const c of alvo.querySelectorAll('[data-escolha-lote-participar]')) c.checked = doLote(c.dataset.escolhaLoteParticipar).every((i) => i.participar);
      for (const e of alvo.querySelectorAll('[data-escolha-lote-total]')) e.textContent = somaLote(e.dataset.escolhaLoteTotal);
    }

    function resumo() {
      const marcados = itens.filter((i) => i.participar);
      el('[data-escolha-contador]').textContent = `${marcados.length} de ${itens.length} ${itens.length === 1 ? 'item selecionado' : 'itens selecionados'}`;
      let soma = 0n, semPreco = 0;
      for (const i of marcados) { const t = total(i.quantidade, i.valorUnitario); if (t === null) semPreco++; else soma += t; }
      // A casca (processo-abas.js) mostra contador e total no cabeçalho fixo do processo.
      if (typeof global.CustomEvent === 'function') alvo.dispatchEvent(new global.CustomEvent('licita:itens-resumo', { bubbles: true, detail: { marcados: marcados.length, total: itens.length, soma: reais(soma), semPreco } }));
      el('[data-escolha-total]').textContent = marcados.length ? `Total da proposta: ${reais(soma)}${semPreco ? ` (${semPreco} ${semPreco === 1 ? 'item marcado ainda sem preço' : 'itens marcados ainda sem preço'})` : ''}.` : 'Nenhum item marcado: a proposta fica vazia.';
      const v = visiveis(), marcar = v.filter((i) => !i.participar).length, tirar = v.filter((i) => i.participar).length;
      const bm = el('[data-escolha-marcar]'), bd = el('[data-escolha-desmarcar]');
      bm.textContent = `Marcar todos do filtro (${marcar})`; bm.disabled = !marcar;
      bd.textContent = `Desmarcar todos do filtro (${tirar})`; bd.disabled = !tirar;
      atualizarLotes();
    }
    function cabecalhoLote(nome) {
      const n = doLote(nome).length;
      return h('tr', { classe: 'itens-lote-cabecalho', 'data-escolha-lote-linha': nome },
        h('td', {}, h('input', { type: 'checkbox', id: `itens-escolha-lote-${nome.replace(/[^\w-]/g, '_')}`, 'data-escolha-lote-participar': nome, checked: doLote(nome).every((i) => i.participar), 'aria-label': `Vou participar do lote ${nome} inteiro (${n} ${n === 1 ? 'item' : 'itens'})` })),
        h('td', { colspan: 7 }, h('strong', { texto: `Lote ${nome}` }), ` · ${n} ${n === 1 ? 'item' : 'itens'} · em lote você cota todos os itens`),
        h('td', {}, h('strong', { 'data-escolha-lote-total': nome, texto: somaLote(nome) })));
    }
    function quantidadeTexto(i) {
      const q = String(i.quantidade ?? '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
      const [a, b] = q.split('.');
      return `${(a || '').replace(/\B(?=(\d{3})+$)/g, '.')}${b ? `,${b}` : ''}${i.unidade ? ` ${i.unidade}` : ''}`;
    }
    function linha(i) {
      const id = (s) => `itens-escolha-${s}-${i.id}`, c = classe(i.tipoBeneficio), bloqueado = !ehMeEpp(porte) && restrito(i.tipoBeneficio);
      const t = total(i.quantidade, i.valorUnitario);
      const desc = String(i.descricao || '');
      return h('tr', { 'data-escolha-item': i.id, 'data-participa': i.participar ? 'sim' : 'nao' },
        h('td', {}, h('input', { type: 'checkbox', id: id('participar'), 'data-escolha-participar': i.id, checked: i.participar, 'aria-label': `Vou participar do item ${i.identificador}` })),
        h('td', {}, h('strong', { texto: i.identificador })),
        h('td', { title: desc.length > 160 ? desc : null, texto: desc.length > 160 ? `${desc.slice(0, 157)}…` : desc }),
        h('td', {}, h('span', { classe: 'selo-beneficio', 'data-beneficio': c, texto: ROTULO[c] }),
          bloqueado ? h('span', { classe: 'itens-escolha-aviso', texto: porte === null ? 'Confira seu porte' : 'Sua empresa não pode' }) : null),
        h('td', { texto: quantidadeTexto(i) }),
        h('td', {}, h('input', { id: id('preco'), 'data-escolha-campo': 'valorUnitario', 'data-item': i.id, inputmode: 'decimal', autocomplete: 'off', placeholder: '0,00', value: campoReais(i.valorUnitario), 'aria-label': `Preço unitário ofertado do item ${i.identificador} (R$)`, 'aria-describedby': id('estado') })),
        h('td', {}, h('input', { id: id('marca'), 'data-escolha-campo': 'marca', 'data-item': i.id, maxlength: 500, autocomplete: 'off', value: i.marca || '', 'aria-label': `Marca do item ${i.identificador}` })),
        h('td', {}, h('input', { id: id('modelo'), 'data-escolha-campo': 'modelo', 'data-item': i.id, maxlength: 500, autocomplete: 'off', value: i.modelo || '', 'aria-label': `Modelo do item ${i.identificador}` })),
        h('td', {}, h('span', { 'data-escolha-total-item': i.id, texto: t === null ? '—' : reais(t) }), h('span', { id: id('estado'), classe: 'itens-campo-estado', 'data-escolha-linha-estado': i.id })));
    }
    // Só a página atual vira linha (edital de 200 itens = 20 páginas de 10); sem paginacao-ui.js, todas as linhas.
    function render() {
      const todos = visiveis(), f = PG ? PG.fatiar(todos, pagina, tamanho) : null, v = f ? f.itens : todos;
      if (f) pagina = f.pagina;
      // Cabeçalho do lote antes do 1º item dele em cada página (lote partido entre páginas repete o cabeçalho).
      const linhas = v.flatMap((i, k) => (i.lote && (k === 0 || v[k - 1].lote !== i.lote) ? [cabecalhoLote(i.lote), linha(i)] : [linha(i)]));
      el('[data-escolha-linhas]').replaceChildren(...(v.length ? linhas : [h('tr', {}, h('td', { colspan: 9, texto: 'Nenhum item neste filtro.' }))]));
      el('[data-escolha-paginas]').replaceChildren(...(f && f.total > PG.TAMANHOS[0] ? [PG.barra(doc, { fatia: f, rotulo: 'itens', id: 'itens-escolha-paginas',
        mudar: (n) => { pagina = n.pagina; tamanho = n.tamanho; render(); el('[data-escolha-linhas]').closest('.tabela-rolagem')?.scrollIntoView?.({ block: 'nearest' }); } })] : []));
      const p = textoPorte(porte), selo = el('[data-escolha-porte]');
      selo.textContent = p.texto; selo.dataset.situacao = p.situacao;
      resumo();
    }
    // Só a linha do item muda (sem refazer a tabela): o foco fica na caixa e 300 cliques seguem leves.
    function atualizarLinha(i) {
      const tr = alvo.querySelector(`[data-escolha-item="${i.id}"]`);
      if (tr) { tr.dataset.participa = i.participar ? 'sim' : 'nao'; const c = tr.querySelector('[data-escolha-participar]'); if (c) c.checked = i.participar; }
    }
    // Valor que o banco tem de cada item: volta para ele se o salvamento falhar.
    const confirmado = new Map();
    const fila = criarFila({ chamar,
      aoGravar: (ids, valor) => { for (const id of ids) confirmado.set(id, valor); if (vivo) { try { aoSalvar(); } catch { /* sem efeito na escolha */ } } },
      aoFalhar: (ids, valor, erro, total = ids.length) => {
        for (const id of ids) { const i = itens.find((x) => x.id === id); if (i && confirmado.has(id)) { i.participar = confirmado.get(id); atualizarLinha(i); } }
        if (!vivo) return;
        resumo();
        estado(erro || `Não foi possível salvar a escolha agora (${ids.length} ${ids.length === 1 ? 'item voltou' : 'itens voltaram'} como estava${ids.length === 1 ? '' : 'm'}). Tente de novo.`, 'erro');
        if (total > 100) void recarregar(); // tamanho do pedido original; lotes de 100 no servidor: parte pode ter sido gravada, mostra o que está no banco
      } });
    // Marca na tela agora e salva em segundo plano.
    function escolher(listaPedida, participar) {
      const lista = completarLotes(listaPedida, itens);
      if (!lista.length) return;
      for (const i of lista) { i.participar = participar; atualizarLinha(i); }
      fila.enfileirar(lista.map((i) => i.id), participar);
      resumo();
    }
    // Fechar a aba com escolha ainda não gravada: o navegador pergunta antes.
    const segurar = (ev) => { if (fila.pendentes()) { ev.preventDefault(); ev.returnValue = ''; } };
    global.addEventListener?.('beforeunload', segurar);

    async function recarregar() {
      // Espera a gravação em andamento: leitura que sai antes e volta depois do aoGravar mostraria o valor antigo.
      await fila.descarregar();
      const { r, j } = await chamar({ acao: 'lerEscolha' });
      if (!vivo) return;
      // Banco sem operacao_itens_participar.sql (503) ou processo sem itens: o quadro some, o resto da tela segue igual.
      // Falha ao recarregar com a lista já na tela: fica o que está (com as marcas ainda não gravadas).
      if (!r || !r.ok || !Array.isArray(j?.itens)) { if (!itens.length) alvo.hidden = true; return; }
      itens = j.itens;
      confirmado.clear();
      for (const i of itens) { confirmado.set(i.id, i.participar); const d = fila.desejado(i.id); if (d !== undefined) i.participar = d; }
      porte = ['mei', 'me', 'epp', 'demais'].includes(j.porte) ? j.porte : null;
      loteDisponivel = j.loteDisponivel === true;
      mostrarLote();
      alvo.hidden = itens.length === 0;
      render(); // render -> resumo avisa o cabeçalho, inclusive "0 itens" (falta importar)
    }
    // Confirmação só quando a empresa (não ME/EPP) marca exclusivos/cota. Cancelar não grava nada.
    const podeMarcar = (lista) => { const b = bloqueadosParaPorte(lista, porte); return !b.length || confirmar(textoConfirmacao(b.length, porte)); };

    function alternar(caixa) {
      const i = itens.find((x) => x.id === caixa.dataset.escolhaParticipar);
      if (!i) { caixa.checked = false; return; }
      const participar = caixa.checked;
      if (i.lote) { alternarLote(i.lote, participar, caixa); return; }
      if (participar && !podeMarcar([i])) { caixa.checked = false; estado(`Item ${i.identificador} continua fora da proposta.`, ''); return; }
      escolher([i], participar);
      estado(participar ? `Item ${i.identificador} entra na proposta.` : `Item ${i.identificador} saiu da proposta (continua guardado).`, 'ok');
    }
    function alternarLote(nome, participar, caixa) {
      const lista = doLote(nome);
      if (participar && !podeMarcar(lista)) { caixa.checked = !participar; estado(`Lote ${nome} continua fora da proposta.`, ''); return; }
      escolher(lista, participar);
      estado(participar ? `Lote ${nome} inteiro entra na proposta (${lista.length} ${lista.length === 1 ? 'item' : 'itens'}): em lote você cota todos os itens.` : `Lote ${nome} inteiro saiu da proposta (continua guardado).`, 'ok');
    }
    function marcarFiltro(participar) {
      // Itens que entram junto pelo lote também passam pela confirmação de ME/EPP.
      const lista = listaDoFiltro(visiveis(), itens, participar);
      if (!lista.length || (participar && !podeMarcar(lista))) return;
      escolher(lista, participar); render();
      estado(`${lista.length} ${lista.length === 1 ? 'item' : 'itens'} ${participar ? 'marcado(s) para a proposta' : 'tirado(s) da proposta'}.`, 'ok');
    }
    function ficarSo(ev) {
      ev.preventDefault();
      const campo = el('[data-escolha-atalho]').elements.faixas, f = lerFaixas(campo.value);
      if (!f.ok) { campo.setAttribute('aria-invalid', 'true'); estado(f.erros.length ? `Não entendi: ${f.erros.slice(0, 5).join(', ')}. Use números e faixas separados por vírgula. Ex.: 3, 7, 10-15` : 'Digite os números dos itens. Ex.: 3, 7, 10-15', 'erro'); campo.focus?.(); return; }
      campo.removeAttribute('aria-invalid');
      const existentes = new Set(itens.map((i) => chaveNumero(i.identificador)));
      const faltam = [...f.numeros].filter((n) => !existentes.has(n));
      // Número de item que está num lote traz o lote inteiro (em lote não se cota item solto).
      const quero = completarLotes(itens.filter((i) => f.numeros.has(chaveNumero(i.identificador))), itens);
      const doLoteJunto = new Set(quero.map((i) => i.id));
      if (!quero.length) { estado(`Nenhum destes números existe no edital (${faltam.slice(0, 10).join(', ')}).`, 'erro'); return; }
      const marcar = quero.filter((i) => !i.participar), tirar = itens.filter((i) => i.participar && !doLoteJunto.has(i.id));
      if (!podeMarcar(marcar)) { estado('Nada mudou.', ''); return; }
      escolher(marcar, true); escolher(tirar, false);
      filtro = 'selecionados'; pagina = 1; el('[data-escolha-filtro]').value = filtro; render();
      estado(`Pronto: ${quero.length} ${quero.length === 1 ? 'item ficou' : 'itens ficaram'} na proposta; os outros ${itens.length - quero.length} ficaram fora.${faltam.length ? ` Não existem no edital: ${faltam.slice(0, 10).join(', ')}${faltam.length > 10 ? '…' : ''}.` : ''}`, 'ok');
    }
    async function salvarOferta(campo) {
      const i = itens.find((x) => x.id === campo.dataset.item);
      if (!i) return;
      const linhaEl = campo.closest('tr'), aviso = linhaEl.querySelector('[data-escolha-linha-estado]');
      const valores = Object.fromEntries(['valorUnitario', 'marca', 'modelo'].map((k) => [k, linhaEl.querySelector(`[data-escolha-campo="${k}"]`).value.trim()]));
      const preco = valores.valorUnitario ? normalizarDecimal(valores.valorUnitario, 2) : null;
      const precoCampo = linhaEl.querySelector('[data-escolha-campo="valorUnitario"]');
      if (preco !== null && (!/^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/.test(preco) || /^0(?:\.0*)?$/.test(preco))) {
        precoCampo.setAttribute('aria-invalid', 'true'); aviso.textContent = 'Use reais com vírgula, maior que zero. Ex.: 52,00'; aviso.dataset.situacao = 'erro'; return;
      }
      precoCampo.removeAttribute('aria-invalid');
      const corpo = { acao: 'salvarOferta', itemId: i.id, valorUnitario: preco, marca: valores.marca || null, modelo: valores.modelo || null };
      const igual = (a, b) => (a ?? null) === (b ?? null);
      if (igual(campoReais(corpo.valorUnitario), campoReais(i.valorUnitario)) && igual(corpo.marca, i.marca) && igual(corpo.modelo, i.modelo)) { aviso.textContent = ''; return; }
      aviso.textContent = 'Salvando…'; aviso.dataset.situacao = 'carregando';
      const { r, j } = await chamar(corpo);
      if (!vivo) return;
      const atual = alvo.querySelector(`[data-escolha-linha-estado="${i.id}"]`);
      if (r && r.ok && j?.item) {
        Object.assign(i, { valorUnitario: j.item.valorUnitario, marca: j.item.marca, modelo: j.item.modelo });
        const p = alvo.querySelector(`[data-escolha-item="${i.id}"] [data-escolha-campo="valorUnitario"]`);
        if (p && doc.activeElement !== p) p.value = campoReais(i.valorUnitario);
        const t = total(i.quantidade, i.valorUnitario), cel = alvo.querySelector(`[data-escolha-total-item="${i.id}"]`);
        if (cel) cel.textContent = t === null ? '—' : reais(t);
        if (atual) { atual.textContent = 'Salvo'; atual.dataset.situacao = 'ok'; }
        resumo();
        try { aoSalvar(); } catch { /* sem efeito na oferta */ }
        try { aoMudar(j.item); } catch { /* sem efeito na oferta */ }
        return;
      }
      if (atual) { atual.textContent = j?.erro || 'Não foi possível salvar agora. Saia do campo de novo para tentar.'; atual.dataset.situacao = 'erro'; }
    }

    // ---------- Lotes: agrupar, soltar, sugestão da descrição ----------
    function mostrarLote() {
      const caixa = el('[data-escolha-lote]');
      caixa.hidden = !loteDisponivel;
      const sug = sugestoesDeLote(itens), nomes = Object.keys(sug).sort(COLLATOR.compare);
      const p = el('[data-escolha-lote-sugestao]'), b = el('[data-escolha-lote-aplicar]');
      p.hidden = b.hidden = !nomes.length;
      p.textContent = nomes.length ? `A descrição de alguns itens cita lote: ${nomes.slice(0, 8).map((n) => `Lote ${n} (${sug[n].length} ${sug[n].length === 1 ? 'item' : 'itens'})`).join(', ')}${nomes.length > 8 ? '…' : ''}. Confira com o edital antes de agrupar.` : '';
      if (nomes.length && loteDisponivel) caixa.open = true;
      el('#itens-escolha-lote-itens').placeholder = exemploLote();
    }
    // Exemplo com os números reais do edital (Tabatinga: 8318991…8319201, não 1..211).
    const exemploLote = () => (itens.length > 1 ? `Ex.: ${itens[0].identificador}-${itens[itens.length - 1].identificador}` : itens.length ? `Ex.: ${itens[0].identificador}` : 'Ex.: 1-8, 12');
    async function gravarLote(lista, nome, avisar = estado) {
      await fila.descarregar(); // escolha pendente vai antes: o recarregar abaixo mostra o banco
      const { r, j } = await chamar({ acao: 'salvarLote', itemIds: lista.map((i) => i.id), lote: nome });
      if (!vivo) return false;
      if (!r || !r.ok) { avisar(j?.erro || 'Não foi possível gravar o lote agora. Tente de novo.', 'erro'); return false; }
      return true;
    }
    async function agruparDoFormulario(soltar) {
      const form = el('[data-escolha-lote-form]'), nome = form.elements.nome.value.trim(), f = lerFaixas(form.elements.faixas.value);
      if (!f.ok) { estadoLote(`Digite os números dos itens do lote. ${exemploLote()}`, 'erro'); form.elements.faixas.focus?.(); return; }
      if (!soltar && !nome) { estadoLote('Digite o nome do lote como está no edital. Ex.: 1', 'erro'); form.elements.nome.focus?.(); return; }
      const lista = itens.filter((i) => f.numeros.has(chaveNumero(i.identificador)));
      if (!lista.length) { estadoLote(`Nenhum destes números existe no edital. Os itens deste edital vão do ${itens[0]?.identificador ?? '?'} ao ${itens[itens.length - 1]?.identificador ?? '?'}.`, 'erro'); return; }
      const loteNome = soltar ? null : normalizarLote(nome);
      if (!soltar && !loteNome) { estadoLote('Digite o nome do lote como está no edital. Ex.: 1', 'erro'); form.elements.nome.focus?.(); return; }
      if (!await gravarLote(lista, loteNome, estadoLote)) return;
      await recarregar();
      estadoLote(soltar ? `${lista.length} ${lista.length === 1 ? 'item ficou' : 'itens ficaram'} fora de lote.` : `Lote ${loteNome} com ${lista.length} ${lista.length === 1 ? 'item' : 'itens'}. Confira o total do lote na lista.`, 'ok');
    }
    async function aplicarSugestao() {
      const sug = sugestoesDeLote(itens);
      for (const [nome, lista] of Object.entries(sug)) if (!await gravarLote(lista, nome, estadoLote)) return;
      await recarregar();
      estadoLote(`Itens agrupados em ${Object.keys(sug).length} ${Object.keys(sug).length === 1 ? 'lote' : 'lotes'} pela descrição. Confira com o edital.`, 'ok');
    }
    // ---------- Comparar com o termo de referência (IA do edital) ----------
    if (typeof requisitar === 'function' && idPncp) el('[data-escolha-comparar]').hidden = false;
    async function compararComTr() {
      const botao = el('[data-escolha-comparar]'), saida = el('[data-escolha-comparacao]');
      const marcados = itens.filter((i) => i.participar), base = marcados.length ? marcados : visiveis();
      if (!base.length) { saida.textContent = 'Nenhum item para comparar.'; return; }
      const p = perguntaComparacao(base);
      botao.disabled = true; saida.dataset.situacao = 'carregando';
      saida.textContent = `Lendo o edital e o termo de referência para ${p.usados} ${p.usados === 1 ? 'item' : 'itens'}… pode levar até 1 minuto.`;
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null, relogio = global.setTimeout(() => ctrl?.abort(), 58000);
      let d = null, erro = null;
      try {
        const r = await requisitar('/api/ia-edital', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', signal: ctrl?.signal,
          body: JSON.stringify({ modo: 'pergunta', edital: { numeroControlePNCP: idPncp }, pergunta: p.texto }) });
        d = await r.json().catch(() => null);
        // 502/503 do Cloudflare vem em HTML (sem JSON): mensagem própria em vez de "não foi possível".
        if (!r.ok || !d) erro = d?.erro || 'A leitura automática do edital não respondeu agora. Tente de novo em 1 minuto ou abra o termo de referência pelo link abaixo.';
      } catch { erro = 'A leitura do edital demorou ou falhou. Tente de novo em instantes.'; }
      global.clearTimeout(relogio);
      if (!vivo) return;
      botao.disabled = false;
      const ev = Array.isArray(d?.evidencias) ? d.evidencias : [];
      saida.dataset.situacao = erro ? 'erro' : 'ok';
      const linkEdital = linkPncp(idPncp);
      // Com trechos, os avisos de cobertura (leitura parcial, anexo não lido) vêm antes da lista: sem eles o cliente
      // acha que o TR foi lido inteiro e cota pela tela do sistema.
      const avisos = !erro && ev.length && Array.isArray(d?.avisos) ? d.avisos.slice(0, 4).map((a) => h('p', { classe: 'itens-apoio', texto: String(a).slice(0, 600) })) : [];
      saida.replaceChildren(
        ...avisos,
        h('p', { texto: erro || (ev.length ? 'Trechos do edital/TR sobre estes itens. Compare com a descrição da lista:' : 'Resposta da leitura do edital:') }),
        ...(erro ? (linkEdital ? [h('p', {}, h('a', { href: linkEdital, target: '_blank', rel: 'noopener', texto: 'Abrir o edital e o termo de referência no PNCP' }))] : []) : ev.length
          ? [h('ul', {}, ...ev.slice(0, 30).map((c) => h('li', {}, h('span', { texto: String(c.trecho || '') }), ' ',
            c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener', texto: `[${c.documento || 'documento'}${c.pagina ? `, página ${c.pagina}` : ''}]` }) : h('em', { texto: `[${c.documento || 'documento'}${c.pagina ? `, página ${c.pagina}` : ''}]` }))))]
          : [h('p', { classe: 'itens-comparacao-texto', texto: String(d?.resposta || 'Não encontrado no TR.').slice(0, 8000) })]),
        h('p', { classe: 'itens-apoio', texto: `Comparados nesta rodada: ${base.slice(0, p.usados).map((i) => i.identificador).join(', ')}. Leitura automática: confira no PDF do TR antes de cotar. Item sem trecho acima: trate como "não encontrado no TR" e pergunte ao órgão.` }),
        ...(p.fora ? [h('p', { classe: 'itens-apoio', texto: `Ainda não comparados (até ${MAX_COMPARAR} por vez): itens ${p.itensFora.slice(0, 40).map((i) => i.identificador).join(', ')}${p.fora > 40 ? '…' : ''}. Deixe marcados só estes e compare de novo.` })] : []));
    }

    el('[data-escolha-busca]').addEventListener('input', (ev) => { busca = ev.target.value; pagina = 1; render(); });
    el('[data-escolha-filtro]').addEventListener('change', (ev) => { filtro = ev.target.value; pagina = 1; render(); });
    el('[data-escolha-marcar]').addEventListener('click', () => marcarFiltro(true));
    el('[data-escolha-desmarcar]').addEventListener('click', () => marcarFiltro(false));
    el('[data-escolha-atalho]').addEventListener('submit', ficarSo);
    el('[data-escolha-lote-form]').addEventListener('submit', (ev) => { ev.preventDefault(); void agruparDoFormulario(false); });
    el('[data-escolha-lote-soltar]').addEventListener('click', () => void agruparDoFormulario(true));
    el('[data-escolha-lote-aplicar]').addEventListener('click', () => void aplicarSugestao());
    el('[data-escolha-comparar]').addEventListener('click', () => void compararComTr());
    alvo.addEventListener('change', (ev) => {
      const d = ev.target?.dataset || {};
      if (d.escolhaLoteParticipar) alternarLote(d.escolhaLoteParticipar, ev.target.checked, ev.target);
      else if (d.escolhaParticipar) alternar(ev.target);
      else if (d.escolhaCampo) void salvarOferta(ev.target);
    });
    return {
      recarregar,
      // Mapa id → participar (undefined = escolha indisponível): o arquivo do portal leva só os marcados.
      participa: (id) => { const i = itens.find((x) => x.id === id); return i ? i.participar : undefined; },
      // Lote do item (null = solto): o arquivo do portal leva a coluna lote quando houver.
      lote: (id) => itens.find((x) => x.id === id)?.lote || null,
      disponivel: () => itens.length > 0,
      // Item importado sozinho ("Importar este item"): a pessoa quis este item, então ele já entra marcado,
      // a não ser que seja exclusivo ME/EPP e a empresa não seja ME/EPP (aí ela decide na lista).
      async marcarImportado(id) {
        await recarregar();
        const i = itens.find((x) => x.id === id);
        if (!i || i.participar) return '';
        if (bloqueadosParaPorte([i], porte).length) return ` Item ${i.identificador} é ${ROTULO[classe(i.tipoBeneficio)]}: ficou fora da proposta. Marque na lista se puder participar.`;
        escolher([i], true); render();
        return ` Item ${i.identificador} marcado para a proposta.`;
      },
      // Marcas ainda na espera vão para o banco na hora (o pedido segue mesmo com o quadro fechado).
      fechar() { vivo = false; void fila.descarregar().finally(() => global.removeEventListener?.('beforeunload', segurar)); }, // aviso de fechar a aba vale até gravar
    };
  }

  const api = { montar, criarFila, normalizarLote, detectarLote, listaDoFiltro, ordenarPorLote, completarLotes, sugestoesDeLote, idPncpDaUrl, linkPncp, perguntaComparacao, normalizarDecimal, campoReais, lerFaixas, filtrarItens, restrito, ehMeEpp, classe, bloqueadosParaPorte, textoConfirmacao, textoPorte, chaveNumero };
  global.LicitaItensEscolha = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
