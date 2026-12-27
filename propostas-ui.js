/* global document, localStorage, location, window, fetch, URLSearchParams, SUPABASE_URL, SUPABASE_ANON_KEY */
// Tela "Minhas propostas" (propostas.html). Sem ?processo: lista das propostas da empresa ativa. Com ?processo=<id>:
// itens do edital carregados do PNCP, o cliente preenche marca, modelo, fabricante, valor (4 casas) e piso, e salva em
// operacao_propostas (supabase/operacao_propostas.sql, RLS por empresa). A extensão lê esse salvo por /api/proposta-lote.
// Contas e conferências em propostas-cadastro.js (testado); aqui só tela, banco e PNCP.
(function (global) {
  'use strict';
  const L = global.LicitaPropostas, IP = () => global.LicitaItensProcesso;
  const CHAVE_EMPRESA = 'licitaplena_empresa_operacional_id';
  const MAX_REFERENCIAS = 60; // por abertura: a Pesquisa de Preços tem teto por minuto
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  // Tabela ainda não criada no banco (o dono roda o .sql): PostgREST responde 42P01 / PGRST205 / PGRST200.
  const semTabela = (e) => ['42P01', 'PGRST205', 'PGRST200'].includes(e?.code) || /operacao_propostas/.test(String(e?.message || ''));
  const AVISO_SQL = 'Salvar propostas ainda não está liberado para a sua conta. Você já pode ver os itens do edital; fale com o suporte para liberar.';

  function iniciar(sb) {
    const $ = (id) => document.getElementById(id);
    const estado = { orgId: null, sessao: null, processo: null, itens: [], sujo: false, semTabela: false, buscando: 0, digitado: new Map(), fora: null, soEscolhidos: true };
    const temDigitado = (i) => ['valorUnitario', 'piso'].some((c) => estado.digitado.has(chaveDigitado(i.item, c)));
    function aviso(texto, tipo = 'info') { const e = $('aviso'); e.textContent = texto || ''; e.className = texto ? `aviso ${tipo}` : 'aviso'; }
    // Valor guardado -> campo: "11.87" vira "11,8700"; o que não dá para ler aparece como foi digitado.
    const campoValor = (t) => { if (!t) return ''; const n = L.lerValor(t); return n === null ? t : L.reais4(n); };
    const reais4 = (t) => { const n = L.lerValor(t); return n === null ? '—' : `R$ ${L.reais4(n)}`; };

    async function autenticar() {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) { location.replace('login.html?voltar=/propostas'); return false; }
      estado.sessao = session;
      return true;
    }

    // ---------- lista ----------
    const empresaAtiva = () => { try { return localStorage.getItem(CHAVE_EMPRESA) || ''; } catch { return ''; } };
    const lerEmpresas = () => sb.from('operacao_empresas').select('id,razao_social,cnpj').eq('organizacao_id', estado.orgId).eq('ativo', true).order('razao_social');
    const cnpjTexto = (c) => String(c || '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
    async function carregarLista() {
      $('lista').hidden = false; $('editor').hidden = true;
      const { data: empresas, error: e1 } = await lerEmpresas();
      if (e1) { aviso('Não foi possível carregar as empresas agora. Recarregue a página em instantes.', 'erro'); return; }
      const preferida = empresaAtiva();
      const empresaId = (empresas || []).some((e) => e.id === preferida) ? preferida : empresas?.[0]?.id || '';
      $('empresa-atual').innerHTML = (empresas || []).map((e) => `<option value="${esc(e.id)}">${esc(e.razao_social)}</option>`).join('');
      $('empresa-atual').value = empresaId;
      if (!empresaId) { $('lista-corpo').innerHTML = '<div class="vazio"><p>Cadastre sua empresa para montar propostas.</p><a class="btn primario" href="operacao.html">Cadastrar em Minhas empresas e documentos</a></div>'; return; }
      const { data, error } = await sb.from('operacao_propostas')
        .select('processo_id,status,itens,atualizado_em,operacao_processos!inner(numero,objeto,orgao,empresa_id,chat_vigiar)')
        .eq('operacao_processos.empresa_id', empresaId).order('atualizado_em', { ascending: false }).limit(200);
      if (error) {
        if (semTabela(error)) { aviso(AVISO_SQL, 'erro'); $('lista-corpo').innerHTML = ''; return; }
        aviso('Não foi possível carregar as propostas agora. Tente de novo em instantes.', 'erro'); return;
      }
      if (!data?.length) {
        $('lista-corpo').innerHTML = '<div class="vazio"><p>Nenhuma proposta ainda. No Boletim ou no Encontrar Licitações, clique em <b>Cadastrar proposta</b> no cartão do edital.</p><a class="btn primario" href="painel.html#boletim">Ir para o Boletim</a></div>';
        return;
      }
      $('lista-corpo').innerHTML = `<div class="tabela-rolagem"><table class="tabela"><thead><tr><th>Edital</th><th>Itens cotados</th><th>Situação</th><th>Vigia do chat</th><th>Atualizada</th><th></th></tr></thead><tbody>${data.map((p) => {
        const itens = Array.isArray(p.itens) ? p.itens : [], cotados = itens.filter((i) => String(i?.valorUnitario ?? '').trim()).length;
        const pr = p.operacao_processos || {};
        return `<tr><td data-rotulo="Edital"><b>${esc(pr.numero || 'Sem número')}</b><span class="sub">${esc(pr.objeto || '')}${pr.orgao ? ` · ${esc(pr.orgao)}` : ''}</span></td>
          <td data-rotulo="Itens cotados">${cotados} de ${itens.length}</td>
          <td data-rotulo="Situação">${p.status === 'pronta' ? '<span class="selo ok">Pronta para preencher</span>' : '<span class="selo">Rascunho</span>'}</td>
          <td data-rotulo="Vigia do chat">${pr.chat_vigiar ? '<span class="selo ok">🔔 Marcado</span>' : '<span class="selo">Desligado</span>'}</td>
          <td data-rotulo="Atualizada">${esc(new Date(p.atualizado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }))}</td>
          <td><a class="btn" href="propostas.html?processo=${esc(p.processo_id)}">Abrir</a></td></tr>`;
      }).join('')}</tbody></table></div>`;
    }

    // ---------- editor ----------
    async function abrirProcesso(id) {
      $('lista').hidden = true; $('editor').hidden = false;
      const { data: p, error } = await sb.from('operacao_processos').select('id,organizacao_id,empresa_id,numero,objeto,orgao,url_origem,origem_externa_id,chat_vigiar,modalidade,data_sessao,sistema').eq('id', id).maybeSingle();
      if (error || !p) { aviso('Este processo não foi encontrado ou é de outra empresa.', 'erro'); return; }
      estado.processo = p;
      void mostrarEmpresa(p);
      $('ed-titulo').textContent = `${p.numero || 'Edital'} · ${p.orgao || ''}`.replace(/ · $/, '');
      $('ed-objeto').textContent = p.objeto || '';
      // O texto do item no sistema (catálogo padrão) muitas vezes difere do termo de referência: o atalho fica no cabeçalho.
      const edital = linkSeguro(p.url_origem);
      $('ed-edital').parentElement.hidden = !edital; if (edital) { $('ed-edital').href = edital; $('ed-edital').textContent = /^https:\/\/([a-z0-9-]+\.)*pncp\.gov\.br\//i.test(edital) ? 'Abrir o edital e o termo de referência no PNCP' : 'Abrir o edital e o termo de referência'; }
      mostrarVigia();
      const salvo = await sb.from('operacao_propostas').select('status,itens').eq('processo_id', p.id).maybeSingle();
      if (salvo.error) { estado.semTabela = semTabela(salvo.error); aviso(estado.semTabela ? AVISO_SQL : 'Não foi possível ler a proposta salva. Não salve agora para não perder o que já estava lá; recarregue em instantes.', 'erro'); }
      const ref = L.referenciaPncp(p);
      let pncp = [];
      if (!ref) aviso('Este processo não tem o link do PNCP. Só aparecem os itens que você já salvou.', 'erro');
      else {
        $('ed-itens').innerHTML = '<p class="vazio">Carregando os itens do edital no PNCP…</p>';
        try {
          const r = await fetch(`/api/pncp-itens?${new URLSearchParams(ref)}`, { headers: { Authorization: `Bearer ${estado.sessao.access_token}` } });
          const j = await r.json();
          pncp = Array.isArray(j.itens) ? j.itens : [];
          if (!pncp.length) aviso('O PNCP não devolveu os itens deste edital agora. Tente Recarregar em instantes.', 'erro');
        } catch { aviso('Sem conexão com o PNCP agora. Tente Recarregar em instantes.', 'erro'); }
      }
      // Valores já lançados nos itens do processo (kit) pré-preenchem o que ainda não tem valor aqui. Falha na leitura: segue sem.
      const kit = await sb.from('operacao_itens_resultado').select('*').eq('processo_id', p.id).limit(L.MAX_ITENS);
      const doKit = kit.error ? [] : (kit.data || []).filter((k) => k.participar !== false);
      estado.fora = kit.error ? null : L.foraDaEscolha(kit.data); estado.soEscolhidos = true;
      estado.itens = L.mesclarComPncp(pncp, salvo.data?.itens, doKit);
      const escolhidos = L.itensDaEscolha(estado.itens, estado.fora, temDigitado).length;
      const daEscolha = pncp.length && escolhidos < estado.itens.length ? ` Mostrando só os ${escolhidos} itens que você marcou em "Vou participar".` : '';
      if (!salvo.error && pncp.length && estado.itens.some((i) => i.doKit)) aviso(`Os valores que já estavam nos itens do processo foram trazidos para cá. Confira e salve.${daEscolha}`);
      else if (!salvo.error && daEscolha) aviso(daEscolha.trim());
      estado.salvoComErro = Boolean(salvo.error) && !estado.semTabela;
      desenhar();
      void buscarReferencias();
    }

    // Cliente com 2+ CNPJs: o cabeçalho diz de qual empresa é a proposta. Se a empresa ativa foi trocada em outra tela,
    // avisa e oferece as duas saídas (nada é trocado nem salvo sozinho). Falha ao ler as empresas: segue sem a linha.
    async function mostrarEmpresa(p) {
      const { data: empresas } = await lerEmpresas();
      const { dona, outraAtiva } = L.empresaDaProposta(p.empresa_id, empresas, empresaAtiva());
      $('ed-empresa').textContent = dona ? `Empresa: ${dona.razao_social}${dona.cnpj ? ` · CNPJ ${cnpjTexto(dona.cnpj)}` : ''}` : '';
      const troca = $('ed-troca');
      troca.hidden = !outraAtiva;
      if (!outraAtiva) return;
      troca.innerHTML = `<p>Esta proposta é da <b>${esc(dona.razao_social)}</b>. A empresa ativa agora é <b>${esc(outraAtiva.razao_social)}</b>.</p>
        <div class="acoes"><a class="btn primario" href="propostas.html">Ver propostas da ${esc(outraAtiva.razao_social)}</a><button class="btn" type="button" data-ficar>Continuar nesta proposta</button></div>`;
      troca.querySelector('[data-ficar]').addEventListener('click', () => { try { localStorage.setItem(CHAVE_EMPRESA, dona.id); } catch { /* só nesta aba */ } troca.hidden = true; });
    }

    function celulaReferencia(i) {
      const k = esc(i.item);
      return L.lerValor(i.referencia) !== null ? `${reais4(i.referencia)}<span class="sub">Mediana Compras.gov</span>${String(i.valorUnitario ?? '').trim() || estado.digitado.has(chaveDigitado(i.item, 'valorUnitario')) ? '' : `<button class="btn mini" type="button" data-usar="${k}">Usar</button>`}` : `<span class="sub">${esc(i.refEstado || 'Sem referência')}</span>`;
    }
    const chaveDigitado = (item, campo) => `${item}|${campo}`;
    // Campo de valor: o que a pessoa digitou e ainda não dá para gravar fica na tela como foi digitado.
    const valorNoCampo = (i, campo) => estado.digitado.get(chaveDigitado(i.item, campo))?.bruto ?? campoValor(i[campo]);
    function linhaItem(i) {
      const total = L.totalCentavos(i.quantidade, i.valorUnitario);
      const avisos = [...['valorUnitario', 'piso'].map((c) => estado.digitado.get(chaveDigitado(i.item, c))).filter(Boolean).map((d) => ({ mensagem: d.erro })), ...L.avisosItem(i)];
      const qtd = L.lerValor(i.quantidade);
      const k = esc(i.item);
      return `<tr data-item="${k}" class="${avisos.length ? 'com-aviso' : ''}">
        <td data-rotulo="Item"><b>${k}</b></td>
        <td data-rotulo="Descrição" class="desc"><span class="desc-texto">${esc(i.descricao)}</span><span class="sub">${esc(qtd !== null ? L.reais4(qtd).replace(/,?0+$/, '') : '—')} ${esc(i.unidade || '')}</span></td>
        <td data-rotulo="Estimado (unit.)" class="num">${i.estimado ? reais4(i.estimado) : '<span class="sub">Sigiloso ou não informado</span>'}</td>
        <td data-rotulo="Referência" class="num" data-ref>${celulaReferencia(i)}</td>
        <td data-rotulo="Valor unitário (R$)"><input data-campo="valorUnitario" inputmode="decimal" placeholder="0,0000" value="${esc(valorNoCampo(i, 'valorUnitario'))}" aria-label="Valor unitário do item ${k}"></td>
        <td data-rotulo="Total" class="num" data-total>${total === null ? '—' : L.reais2(total)}</td>
        <td data-rotulo="Piso (opcional)"><input data-campo="piso" inputmode="decimal" placeholder="—" value="${esc(valorNoCampo(i, 'piso'))}" aria-label="Piso do item ${k}"></td>
        <td data-rotulo="Marca"><input data-campo="marca" value="${esc(i.marca)}" aria-label="Marca do item ${k}"></td>
        <td data-rotulo="Modelo"><input data-campo="modelo" value="${esc(i.modelo)}" aria-label="Modelo do item ${k}"></td>
        <td data-rotulo="Fabricante"><input data-campo="fabricante" value="${esc(i.fabricante)}" aria-label="Fabricante do item ${k}"></td>
      </tr>${avisos.length ? `<tr class="linha-aviso" data-aviso="${k}"><td colspan="10">${avisos.map((a) => esc(a.mensagem)).join('<br>')}</td></tr>` : ''}`;
    }
    const visiveis = () => (estado.soEscolhidos ? L.itensDaEscolha(estado.itens, estado.fora, temDigitado) : estado.itens);
    function resumo() {
      const { lote, pendentes } = L.montarLote(estado.itens);
      const total = lote.reduce((s, l) => s + (L.totalCentavos(l.quantidade, l.valorUnitario) ?? 0n), 0n);
      const status = estado.digitado.size ? 'rascunho' : L.statusProposta(estado.itens); // valor por corrigir não deixa ficar pronta
      $('ed-resumo').innerHTML = `<span class="selo ${status === 'pronta' ? 'ok' : ''}">${status === 'pronta' ? 'Pronta para preencher' : 'Rascunho'}</span>
        <span>${lote.length} de ${estado.itens.length} itens cotados</span><span>Total: <b>${L.reais2(total)}</b></span>
        ${pendentes.length || estado.digitado.size ? `<span class="erro-texto">${Math.max(pendentes.length, estado.digitado.size)} ${Math.max(pendentes.length, estado.digitado.size) === 1 ? 'item precisa' : 'itens precisam'} de ajuste</span>` : ''}`;
      const escondidos = estado.itens.length - L.itensDaEscolha(estado.itens, estado.fora, temDigitado).length;
      $('btn-escolha').hidden = !escondidos;
      $('btn-escolha').textContent = estado.soEscolhidos ? `Mostrar todos os itens do edital (+${escondidos})` : 'Mostrar só os que vou participar';
      const usaveis = visiveis().filter((i) => !String(i.valorUnitario ?? '').trim() && !estado.digitado.has(chaveDigitado(i.item, 'valorUnitario')) && L.lerValor(i.referencia) !== null).length;
      $('btn-usar-todos').disabled = !usaveis;
      $('btn-usar-todos').textContent = usaveis ? `Usar todas as referências (${usaveis})` : 'Usar todas as referências';
      $('btn-salvar').disabled = estado.semTabela || estado.salvoComErro || !estado.processo || estado.digitado.size > 0;
    }
    function desenhar() {
      const v = visiveis();
      $('ed-itens').innerHTML = v.length
        ? `<div class="tabela-rolagem"><table class="tabela itens"><thead><tr><th>Item</th><th>Descrição</th><th>Estimado</th><th>Referência</th><th>Valor unitário</th><th>Total</th><th>Piso</th><th>Marca</th><th>Modelo</th><th>Fabricante</th></tr></thead><tbody>${v.map(linhaItem).join('')}</tbody></table></div>`
        : '<p class="vazio">Nenhum item para mostrar.</p>';
      resumo();
    }
    // Ao sair do campo: guarda o valor em texto canônico (4 casas) e redesenha só a linha. Valor que não dá para ler fica
    // como foi digitado, para o aviso aparecer (nada é apagado nem cortado).
    function aoSairDoCampo(input) {
      const tr = input.closest('tr[data-item]'); if (!tr) return;
      const i = estado.itens.find((x) => x.item === tr.dataset.item); if (!i) return;
      const campo = input.dataset.campo, bruto = input.value.trim();
      let valor = bruto || null;
      if (['valorUnitario', 'piso'].includes(campo)) {
        // Digitação: só a vírgula é decimal ("1.234" sem vírgula é ambíguo). Enquanto não corrigir, nada é gravado.
        const chave = chaveDigitado(i.item, campo), lido = L.lerDigitado(bruto), tinha = estado.digitado.has(chave);
        if (lido?.erro) { estado.digitado.set(chave, { bruto, erro: lido.erro }); substituirLinha(tr.dataset.item); return; }
        estado.digitado.delete(chave);
        valor = lido ? lido.valor : null;
        if ((i[campo] ?? null) === valor) { if (tinha) substituirLinha(tr.dataset.item); return; }
      } else if ((i[campo] ?? null) === valor) return;
      estado.itens = estado.itens.map((x) => (x === i ? { ...x, [campo]: valor } : x));
      estado.sujo = true;
      substituirLinha(tr.dataset.item);
    }
    function substituirLinha(numero) {
      const tr = $('ed-itens').querySelector(`tr[data-item="${CSS.escape(numero)}"]`); if (!tr) return;
      const ativo = document.activeElement?.closest?.('tr[data-item]') === tr ? document.activeElement.dataset.campo : null;
      $('ed-itens').querySelector(`tr[data-aviso="${CSS.escape(numero)}"]`)?.remove();
      const tmp = document.createElement('tbody'); tmp.innerHTML = linhaItem(estado.itens.find((x) => x.item === numero));
      tr.replaceWith(...tmp.children);
      if (ativo) $('ed-itens').querySelector(`tr[data-item="${CSS.escape(numero)}"] [data-campo="${ativo}"]`)?.focus();
      resumo();
    }
    // Busca de referência: troca só a célula Referência, para não apagar o que a pessoa está digitando na linha.
    function atualizarReferencia(numero) {
      const td = $('ed-itens').querySelector(`tr[data-item="${CSS.escape(numero)}"] [data-ref]`); if (!td) return;
      td.innerHTML = celulaReferencia(estado.itens.find((x) => x.item === numero));
      resumo();
    }
    function usar(numero) {
      // Item com valor digitado ainda por corrigir não recebe a referência: o que a pessoa digitou vale mais.
      // Item escondido pela escolha do "Vou participar" também fica como está: ganhar valor o colocaria na proposta.
      const pendente = (x) => estado.digitado.has(chaveDigitado(x.item, 'valorUnitario')), aVista = new Set(visiveis().map((x) => x.item));
      const r = L.usarReferencia(estado.itens, numero);
      const itens = r.itens.map((x, n) => (pendente(x) || !aVista.has(x.item) ? estado.itens[n] : x));
      const usados = itens.filter((x, n) => x.valorUnitario !== estado.itens[n].valorUnitario).length;
      if (!usados) return;
      estado.itens = itens; estado.sujo = true;
      if (numero === undefined) { desenhar(); aviso(`${usados} ${usados === 1 ? 'valor preenchido' : 'valores preenchidos'} com a referência. Os valores que você já tinha digitado não mudaram.`); }
      else substituirLinha(numero);
    }

    async function buscarReferencias() {
      const ip = IP();
      if (!ip?.unidadeCompras || !ip?.referenciaDeResposta) return;
      const fila = visiveis().filter((i) => i.codigoCatalogo && L.lerValor(i.referencia) === null && ip.unidadeCompras(i.unidade || '')).slice(0, MAX_REFERENCIAS);
      const geracao = ++estado.buscando;
      for (const i of fila) {
        if (geracao !== estado.buscando) return;
        const u = ip.unidadeCompras(i.unidade || '');
        const q = new URLSearchParams({ acao: 'precos', codigoItemCatalogo: i.codigoCatalogo, siglaUnidadeFornecimento: u.sigla });
        if (u.capacidade) { q.set('capacidadeUnidadeFornecimento', u.capacidade); q.set('siglaUnidadeMedida', u.medida); }
        let ref = null, parar = false;
        try {
          const r = await fetch(`/api/comprasgov-precos?${q}`, { headers: { Authorization: `Bearer ${estado.sessao.access_token}` } });
          parar = r.status === 429;
          ref = r.ok ? ip.referenciaDeResposta(await r.json().catch(() => null)) : null;
        } catch { ref = null; }
        if (geracao !== estado.buscando) return;
        estado.itens = estado.itens.map((x) => (x.item === i.item ? { ...x, referencia: ref ? ref.preco : x.referencia, refEstado: ref ? null : 'Sem preço na Pesquisa de Preços' } : x));
        atualizarReferencia(i.item);
        if (parar) { aviso('A Pesquisa de Preços pediu uma pausa. As referências que faltam aparecem se você recarregar daqui a um minuto.'); return; }
      }
    }

    async function salvar() {
      if (estado.semTabela) { aviso(AVISO_SQL, 'erro'); return; }
      if (estado.digitado.size) { aviso('Corrija os valores marcados antes de salvar: use 1.234,00 ou 1,234.', 'erro'); return; }
      const p = estado.processo; if (!p) return;
      const itens = estado.itens.map(({ refEstado, doKit, ...i }) => i); // refEstado e doKit são só da tela
      const status = L.statusProposta(itens);
      $('btn-salvar').disabled = true; $('btn-salvar').textContent = 'Salvando…';
      const { data, error } = await sb.from('operacao_propostas')
        .upsert({ processo_id: p.id, organizacao_id: p.organizacao_id, status, itens, atualizado_em: new Date().toISOString() } /* o gatilho do banco troca pela hora do servidor */, { onConflict: 'processo_id' })
        .select('processo_id');
      $('btn-salvar').textContent = 'Salvar proposta';
      if (error || !data?.length) {
        if (semTabela(error)) { estado.semTabela = true; aviso(AVISO_SQL, 'erro'); }
        else aviso(error?.code === '42501' || !data?.length ? 'Seu acesso a esta empresa é só de leitura: a proposta não foi salva.' : 'Não foi possível salvar agora. Seus dados continuam na tela; tente de novo.', 'erro');
        resumo(); return;
      }
      estado.sujo = false;
      aviso(status === 'pronta'
        ? 'Proposta salva e pronta. No Compras.gov, abra "Cadastrar propostas" e use a extensão em "Preencher proposta": ela preenche e você confere e clica Salvar em cada item.'
        : 'Rascunho salvo. Ajuste os itens marcados em vermelho para a proposta ficar pronta para preencher. Itens sem valor ficam de fora.');
      resumo();
      void ligarVigia(status);
    }

    // ---------- vigia do chat (esteira P6) ----------
    // Mesmo filtro de link do cartão do painel (vigiarChatPeloCartao).
    const linkSeguro = (v) => { try { const u = new URL(v); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } };
    function mostrarVigia(erro) {
      const e = $('ed-vigia');
      if (erro) { e.hidden = false; e.className = 'vigia-proposta erro-texto'; e.textContent = erro; return; }
      e.hidden = !estado.processo?.chat_vigiar;
      e.className = 'vigia-proposta';
      e.innerHTML = '🔔 Vigia do chat marcado: liga sozinho uns 10 minutos antes da sessão e o aviso chega no seu e-mail · <a href="painel.html#chat-pregoeiro">Abrir o Chat do pregoeiro</a>';
    }
    // Proposta pronta liga o vigia pelo mesmo caminho do dossiê e do cartão (janela com o e-mail do aviso). Só liga:
    // decisaoVigia nunca devolve "ligar" com o vigia já ligado, então alternarVigia não desliga. Cancelou a janela:
    // não pergunta de novo nesta abertura da tela. Falha aqui não desfaz a proposta, que já foi salva.
    async function ligarVigia(status) {
      const V = global.LicitaVigiarChat, p = estado.processo;
      if (!V || estado.vigiaRecusado || L.decisaoVigia(status, p, V.vigiaFazSentido) !== 'ligar') return;
      let falha = '';
      try {
        const gravou = await V.alternarVigia({ sb, doc: document, processo: p, monitor: await V.carregarMonitor(sb, p.id),
          aviso: (t, tipo) => { if (tipo === 'erro') falha = t; }, linkSeguro });
        if (!gravou && !falha) estado.vigiaRecusado = true;
      } catch { falha = 'Não foi possível ligar o vigia do chat agora. Ligue pelo cartão do edital no Boletim.'; }
      mostrarVigia(falha);
    }

    // ---------- eventos ----------
    $('ed-itens').addEventListener('change', (ev) => { if (ev.target.dataset?.campo) aoSairDoCampo(ev.target); });
    $('ed-itens').addEventListener('click', (ev) => { const b = ev.target.closest('[data-usar]'); if (b) usar(b.dataset.usar); });
    $('btn-usar-todos').addEventListener('click', () => usar());
    $('btn-escolha').addEventListener('click', () => { estado.soEscolhidos = !estado.soEscolhidos; desenhar(); void buscarReferencias(); });
    $('btn-salvar').addEventListener('click', () => void salvar());
    $('btn-recarregar').addEventListener('click', () => { if (!estado.sujo || window.confirm('Há mudanças não salvas. Recarregar e perder essas mudanças?')) location.reload(); });
    $('empresa-atual').addEventListener('change', (ev) => { try { localStorage.setItem(CHAVE_EMPRESA, ev.target.value); } catch { /* só nesta aba */ } void carregarLista(); });
    window.__lpTemAlteracoes = () => estado.sujo || estado.digitado.size > 0; // casca única (casca.js): não descarta a tela com proposta não salva
    window.addEventListener('beforeunload', (ev) => { if (estado.sujo) { ev.preventDefault(); ev.returnValue = ''; } });

    (async () => {
      if (!await autenticar()) return;
      const { data: orgId, error } = await sb.rpc('bootstrap_operacao');
      if (error) { aviso('Não foi possível abrir a sua organização agora. Recarregue a página.', 'erro'); return; }
      estado.orgId = orgId;
      const id = new URLSearchParams(location.search).get('processo');
      if (id && UUID.test(id)) await abrirProcesso(id); else await carregarLista();
    })();
    return { temAlteracoesNaoSalvas: () => estado.sujo };
  }

  global.LicitaPropostasUi = { iniciar };
  if (typeof window !== 'undefined' && document.getElementById('propostas-tela') && window.supabase) {
    global.LicitaPropostasUi.tela = iniciar(window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY));
  }
})(globalThis);
