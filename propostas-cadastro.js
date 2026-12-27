/* global module */
// "Minhas propostas" (propostas.html): contas e conferências dos itens da proposta. Mesmo módulo no navegador
// (window.LicitaPropostas) e no servidor (netlify/functions/proposta-lote.js), como planilha-itens.js.
// - Valor unitário com até 4 casas (o portal mostra o estimado com 4), guardado em texto canônico ("11.87", "0.0525").
// - Item no formato salvo em operacao_propostas.itens: { item, descricao, quantidade, unidade, estimado,
//   codigoCatalogo, valorUnitario, marca, modelo, fabricante, piso, referencia }.
// - montarLote devolve o formato que a extensão consome (preencher-proposta.mjs): { item, quantidade, valorUnitario,
//   marca, modelo, fabricante, valorMinimo }. Só entra item sem nenhum problema; os outros voltam com o motivo.
(function (global) {
  'use strict';
  const MAX_ITENS = 1000;
  const MAX_TEXTO = 500;
  // Limites do formulário do Compras.gov (preencher-proposta.mjs, MAXIMO): marca/fabricante e modelo/versão.
  const MAX_PORTAL = { marca: 50, modelo: 50 };
  // eslint-disable-next-line no-control-regex -- recusar caractere de controle é o objetivo
  const CONTROLE = /[\u0000-\u001f\u007f]/;
  const LIMITE = 10n ** 15n * 10000n; // até 999 trilhões com 4 casas: folga acima de qualquer compra real

  // "1.234,5678", "1234,56", "1234.56", "R$ 12,3" -> 12345678n (4 casas). Inválido, vazio ou mais de 4 casas -> null.
  function lerValor(texto) {
    let s = String(texto ?? '').replace(/R\$|\s/g, '');
    if (!s) return null;
    // Ponto de milhar só com vírgula decimal; ponto sozinho é decimal (texto canônico "11.875"), como a extensão lê.
    if (/^\d{1,3}(\.\d{3})+,\d{1,4}$|^\d+,\d{1,4}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
    const [i, f = ''] = s.split('.');
    const n = BigInt(i + f.padEnd(4, '0'));
    return n < LIMITE ? n : null;
  }
  // Digitação na tela: em pt-BR só a vírgula é decimal. Ponto sem vírgula ("1.234") é ambíguo (mil duzentos e trinta e
  // quatro ou 1,234?) e não é gravado até a pessoa corrigir. Vazio -> null; ok -> { valor: canônico }; senão { erro }.
  function lerDigitado(texto) {
    const s = String(texto ?? '').replace(/R\$|\s/g, '');
    if (!s) return null;
    if (s.includes('.') && !s.includes(',')) return { erro: `"${s}" é ambíguo: escreva 1.234,00 (mil duzentos e trinta e quatro) ou 1,234 (um vírgula duzentos e trinta e quatro).` };
    const n = lerValor(s);
    if (n === null) return { erro: `"${s}" não é um valor válido. Use reais com vírgula e até 4 casas. Ex.: 11,8700` };
    return { valor: canonico(n) };
  }
  // 118700n -> "11.87" (texto canônico salvo e mandado à extensão).
  function canonico(n) {
    const f = String(n % 10000n).padStart(4, '0').replace(/0+$/, '');
    return f ? `${n / 10000n}.${f}` : String(n / 10000n);
  }
  // 118700n -> "11,8700" (como o portal mostra).
  const reais4 = (n) => `${String(n / 10000n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${String(n % 10000n).padStart(4, '0')}`;
  // Número do PNCP (10, 2.5, "12.3456") -> texto canônico com até 4 casas, arredondado; inválido -> null.
  function deNumero(v) {
    if (v === null || v === undefined || v === '') return null;
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return null;
    const n = lerValor(x.toFixed(4));
    return n === null ? null : canonico(n);
  }
  // Total = quantidade × unitário, arredondado meio para cima em centavos. Sem os dois -> null.
  function totalCentavos(quantidade, valor) {
    const q = lerValor(quantidade), v = lerValor(valor);
    if (q === null || v === null) return null;
    const p = q * v; // 8 casas
    return (p + 500000n) / 1000000n;
  }
  const reais2 = (c) => `R$ ${String(c / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${String(c % 100n).padStart(2, '0')}`;

  const textoLivre = (t) => (t === null || t === undefined ? '' : String(t).trim());
  // Marca e fabricante vão juntos no mesmo campo do portal, como a extensão monta (sem repetir o mesmo nome).
  const marcaPortal = (i) => [textoLivre(i.marca), textoLivre(i.fabricante)]
    .filter((t, k, a) => t && a.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === k).join(' / ');

  // Problemas do item, em português. Item sem valor não tem problema (só não entra no lote).
  function avisosItem(i) {
    const avisos = [];
    const add = (tipo, mensagem) => avisos.push({ tipo, mensagem });
    const bruto = textoLivre(i.valorUnitario), valor = lerValor(bruto);
    const piso = textoLivre(i.piso) ? lerValor(i.piso) : null, estimado = lerValor(i.estimado);
    if (bruto && valor === null) add('valor_invalido', 'Valor inválido. Use reais com vírgula e até 4 casas. Ex.: 11,8700');
    else if (bruto && valor === 0n) add('valor_invalido', 'O valor precisa ser maior que zero.');
    if (textoLivre(i.piso) && piso === null) add('piso_invalido', 'Piso inválido. Use reais com vírgula e até 4 casas.');
    if (valor && estimado !== null && valor > estimado) add('acima_do_estimado', `Valor R$ ${reais4(valor)} acima do estimado do edital R$ ${reais4(estimado)}.`);
    if (valor && piso !== null && valor < piso) add('abaixo_do_piso', `Valor R$ ${reais4(valor)} abaixo do seu piso R$ ${reais4(piso)}.`);
    const marca = marcaPortal(i), modelo = textoLivre(i.modelo);
    if (marca.length > MAX_PORTAL.marca) add('limite_marca', `Marca/fabricante tem ${marca.length} caracteres; o portal aceita ${MAX_PORTAL.marca}. Abrevie.`);
    if (modelo.length > MAX_PORTAL.modelo) add('limite_modelo', `Modelo tem ${modelo.length} caracteres; o portal aceita ${MAX_PORTAL.modelo}. Abrevie.`);
    for (const c of ['marca', 'modelo', 'fabricante']) if (CONTROLE.test(String(i[c] ?? '')) || String(i[c] ?? '').length > MAX_TEXTO) add('texto_invalido', `Confira o campo ${c}.`);
    return avisos;
  }

  // "Usar" / "Usar todos": põe a referência só onde o valor está vazio. Nunca troca o que o cliente digitou.
  function usarReferencia(itens, numero) {
    let usados = 0;
    const novos = itens.map((i) => {
      if ((numero !== undefined && i.item !== numero) || textoLivre(i.valorUnitario) || lerValor(i.referencia) === null) return i;
      usados += 1;
      return { ...i, valorUnitario: canonico(lerValor(i.referencia)) };
    });
    return { itens: novos, usados };
  }

  // Lote para a extensão. Também é a conferência do servidor: o jsonb salvo vem do navegador e não é confiável.
  function montarLote(itens) {
    const lote = [], pendentes = [], vistos = new Set();
    if (!Array.isArray(itens)) return { lote, pendentes: [{ item: null, motivos: ['Proposta ilegível.'] }] };
    for (const i of itens.slice(0, MAX_ITENS)) {
      if (!i || typeof i !== 'object') continue;
      const item = String(i.item ?? '').replace(/^0+(?=\d)/, '');
      if (!/^\d{1,6}$/.test(item) || vistos.has(item)) { pendentes.push({ item: item || null, motivos: ['Número de item inválido ou repetido.'] }); continue; }
      vistos.add(item);
      const valor = lerValor(i.valorUnitario);
      if (!textoLivre(i.valorUnitario)) continue; // sem valor: o cliente não vai cotar este item
      const avisos = avisosItem(i);
      if (avisos.length) { pendentes.push({ item, motivos: avisos.map((a) => a.mensagem) }); continue; }
      const q = lerValor(i.quantidade);
      lote.push({
        item, quantidade: q === null ? null : canonico(q), valorUnitario: canonico(valor),
        marca: textoLivre(i.marca) || null, modelo: textoLivre(i.modelo) || null, fabricante: textoLivre(i.fabricante) || null,
        valorMinimo: textoLivre(i.piso) ? canonico(lerValor(i.piso)) : null,
      });
    }
    return { lote, pendentes };
  }

  // Pronta para preencher: pelo menos um item com valor e nenhum item com problema.
  function statusProposta(itens) {
    const { lote, pendentes } = montarLote(itens);
    return lote.length && !pendentes.length ? 'pronta' : 'rascunho';
  }

  // Usa data_sessao (não o fim das propostas, como o cartão) de propósito: é quando o chat acontece.
  // Esteira P6: proposta salva como pronta liga o vigia do chat do processo. Só liga (nunca desliga); pregão que não faz
  // sentido vigiar (fazSentido = vigiaFazSentido de vigiar-chat-ui.js, a regra do cartão) fica quieto, sem aviso.
  function decisaoVigia(status, processo, fazSentido) {
    if (status !== 'pronta' || !processo) return 'nada';
    if (processo.chat_vigiar) return 'ja-ligado';
    return typeof fazSentido === 'function' && fazSentido({ modalidade: processo.modalidade, encerramento: processo.data_sessao }) ? 'ligar' : 'nada';
  }

  // Itens do PNCP (/api/pncp-itens) + o que o cliente já salvou. Dado do edital vem do PNCP; o resto, do salvo.
  // kit: itens do processo (operacao_itens_resultado) só pré-preenchem item que ainda não tem valor salvo aqui.
  function mesclarComPncp(itensPncp, salvos, kit) {
    const doKit = new Map((Array.isArray(kit) ? kit : []).map((k) => [String(k?.identificador ?? '').trim().replace(/^0+(?=\d)/, ''), k]));
    const porItem = new Map((Array.isArray(salvos) ? salvos : []).map((s) => [String(s?.item ?? ''), s]));
    const doEdital = (Array.isArray(itensPncp) ? itensPncp : []).filter((p) => /^\d{1,6}$/.test(String(p?.numero ?? ''))).map((p) => {
      const item = String(p.numero), salvo = porItem.get(item) || {}, k = doKit.get(item);
      const s = textoLivre(salvo.valorUnitario) || !k?.valor_unitario_proposta ? salvo : {
        ...salvo, valorUnitario: deNumero(k.valor_unitario_proposta), marca: salvo.marca || k.marca || null, modelo: salvo.modelo || k.modelo || null,
        fabricante: salvo.fabricante || k.fabricante || null, piso: salvo.piso || deNumero(k.valor_unitario_minimo), doKit: true,
      };
      porItem.delete(item);
      return {
        item, descricao: textoLivre(p.descricao), quantidade: deNumero(p.quantidade), unidade: textoLivre(p.unidade) || null,
        estimado: p.orcamentoSigiloso ? null : deNumero(p.valorUnitarioEstimado),
        codigoCatalogo: /^\d{1,12}$/.test(String(p.codigoCatalogo ?? '')) ? String(p.codigoCatalogo) : null,
        valorUnitario: s.valorUnitario ?? null, marca: s.marca ?? null, modelo: s.modelo ?? null, fabricante: s.fabricante ?? null,
        piso: s.piso ?? null, referencia: s.referencia ?? null, ...(s.doKit ? { doKit: true } : {}),
      };
    });
    // Item salvo que sumiu do PNCP (retificação): fica na lista, para o cliente ver e decidir.
    return [...doEdital, ...[...porItem.values()].filter((s) => s && typeof s === 'object')];
  }

  // Processo (operacao_processos) -> {cnpj, ano, sequencial} do PNCP para /api/pncp-itens; sem referência -> null.
  // Mesmas duas fontes do importar-item-pncp.js: link oficial do PNCP ou número de controle "CNPJ-1-SEQ/ANO".
  function referenciaPncp(p) {
    const m = /^https:\/\/pncp\.gov\.br\/app\/editais\/(\d{14})\/(\d{4})\/(\d{1,12})\/?$/.exec(String(p?.url_origem ?? ''));
    if (m) return { cnpj: m[1], ano: m[2], sequencial: String(Number(m[3])) };
    for (const v of [p?.origem_externa_id, p?.numero]) {
      const c = /^(\d{14})-1-(\d{1,12})\/(\d{4})$/.exec(String(v ?? ''));
      if (c) return { cnpj: c[1], ano: c[3], sequencial: String(Number(c[2])) };
    }
    return null;
  }

  // Cliente com 2+ CNPJs (ex.: HCM e RYMO): de qual empresa é a proposta aberta e se a empresa ativa (trocada em outra
  // tela) é outra. A proposta nunca troca de empresa sozinha; a tela só deixa claro de quem ela é.
  function empresaDaProposta(processoEmpresaId, empresas, ativaId) {
    const lista = Array.isArray(empresas) ? empresas : [];
    const dona = lista.find((e) => e?.id === processoEmpresaId) || null;
    const ativa = ativaId && ativaId !== processoEmpresaId ? lista.find((e) => e?.id === ativaId) || null : null;
    return { dona, outraAtiva: dona && ativa ? ativa : null };
  }

  // "Vou participar" (Itens do processo, coluna participar): edital de 200 itens em que a empresa marcou 5 não abre aqui
  // com 200 cartões. Devolve os números dos itens deixados de fora, ou null se não houve escolha (nenhum item marcado:
  // os importados do PNCP começam desmarcados, então "nada marcado" é "não escolheu", não "não quer nenhum").
  const chaveItem = (v) => String(v ?? '').trim().replace(/^0+(?=\d)/, '');
  function foraDaEscolha(kit) {
    const lista = Array.isArray(kit) ? kit : [];
    if (!lista.some((k) => k?.participar === true)) return null;
    return new Set(lista.filter((k) => k?.participar === false).map((k) => chaveItem(k.identificador)));
  }
  // Itens da tela com a escolha aplicada. Item com valor nunca some (ele entra na proposta, a pessoa precisa vê-lo).
  // `pendente(i)`: item com valor digitado ainda por corrigir também fica à vista, senão o erro some da tela.
  function itensDaEscolha(itens, fora, pendente = () => false) {
    return fora ? itens.filter((i) => !fora.has(chaveItem(i.item)) || textoLivre(i.valorUnitario) || pendente(i)) : itens;
  }

  const api = { foraDaEscolha, itensDaEscolha, empresaDaProposta, referenciaPncp, lerDigitado, MAX_ITENS, MAX_PORTAL, lerValor, canonico, reais4, reais2, deNumero, totalCentavos, marcaPortal, avisosItem, usarReferencia, montarLote, statusProposta, mesclarComPncp, decisaoVigia };
  global.LicitaPropostas = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
