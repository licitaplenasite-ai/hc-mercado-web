/* global FormData, crypto, window */
(function (raiz) {
  const ROTULOS = {
    nao_apurado: "Não apurado", nao_participou: "Não participou", em_disputa: "Em disputa",
    sem_vitoria: "Participou sem vencer", vitoria_parcial: "Vitória parcial", vitoria_total: "Vitória total",
    vitoria_sem_detalhamento: "Ganhou — itens pendentes de detalhamento",
    revogado_anulado: "Revogado / anulado", pendente: "Pendente", ganho: "Ganho", perdido: "Perdido",
    desclassificado: "Desclassificado", inabilitado: "Inabilitado", nao_disputado: "Não disputado",
    cancelado: "Cancelado", a_assinar: "A assinar", vigente: "Vigente", encerrado: "Encerrado", rescindido: "Rescindido",
  };

  function criar(deps) {
    const { sb, estado, $, esc, dinheiro, data, dataHora, linkSeguro, aviso, abrir, fechar, carregarTudo, abrirDossie, editarProcesso } = deps;
    const doProcesso = (colecao, id) => colecao.filter(registro => registro.processo_id === id);
    const rotulo = valor => ROTULOS[valor] || valor || "—";
    const origem = valor => { const url = linkSeguro(valor); return url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Fonte oficial</a>` : ""; };
    const valorOpcional = valor => valor == null ? "Não informado" : dinheiro(valor);
    const valorNumero = valor => valor === "" || valor == null ? null : Number(valor);
    // Regra nossa (P0001) e erro da própria tela aparecem; permissão e sessão em português; o resto do banco fica no console.
    const mensagemErro = erro => {
      const texto = String(erro?.message || "");
      if (erro?.code === "P0001" && texto) return texto;
      if (erro?.code === "42501") return "Sem permissão para isso. Peça acesso ao responsável da conta.";
      if (erro?.code === "PGRST301" || /JWT/i.test(texto)) return "Sua sessão expirou. Entre de novo.";
      if (typeof erro?.code !== "string" && texto && !erro?.__isStorageError && !("statusCode" in Object(erro))) return texto;
      console.warn("Acompanhamento: erro do banco", erro);
      return "Tente de novo em instantes.";
    };
    const dataLocal = valor => { const instante = new Date(valor); return new Date(instante.getTime() - instante.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
    function atualizarValoresItem() {
      const form = $("form-item"), campo = nome => form.elements.namedItem(nome);
      const quantidade = campo("quantidade").value, proposta = campo("valor_unitario_proposta").value;
      const homologado = campo("valor_unitario_homologado").value;
      const ganho = campo("situacao").value === "ganho";
      const anterior = estado.itens.find(item => item.id === campo("id").value);
      const totalProposta = raiz.LicitaAcompanhamento.totalPorQuantidade(quantidade, proposta);
      const totalHomologado = ganho ? raiz.LicitaAcompanhamento.totalPorQuantidade(quantidade, homologado) : null;
      campo("valor_unitario_homologado").disabled = !ganho;
      $("total-proposta-item").textContent = proposta === "" && anterior?.valor_proposta != null ? `Total anterior sem unitário: ${dinheiro(anterior.valor_proposta)}` : `Total proposto: ${valorOpcional(totalProposta)}`;
      $("total-homologado-item").textContent = !ganho ? "Total homologado: somente se o item for ganho" : homologado === "" && anterior?.valor_homologado != null ? `Total anterior sem unitário: ${dinheiro(anterior.valor_homologado)}` : `Total homologado à empresa: ${valorOpcional(totalHomologado)}`;
    }

    // Andamento do item ganho: passo, data de cada passo e rastreio/link. Grava só no botão (sem pop-up).
    const PASSO_ROTULO = { aguardando_compra: "Aguardando compra", comprado: "Comprado", enviado: "Enviado", entregue: "Entregue" };
    function blocoAndamento(item) {
      if (item.situacao !== "ganho") return "";
      const atual = raiz.LicitaAcompanhamento.PASSOS_ENTREGA.includes(item.entrega_situacao) ? item.entrega_situacao : "aguardando_compra";
      const datas = [["Comprado", item.comprado_em], ["Enviado", item.enviado_em], ["Entregue", item.entregue_em]].filter(([, d]) => d).map(([r, d]) => `${r} em ${data(d)}`).join(" · ");
      const link = linkSeguro(item.rastreio);
      return `<div class="andamento-item" data-andamento-item="${item.id}"><small>Andamento: <b>${PASSO_ROTULO[atual]}</b>${datas ? ` · ${esc(datas)}` : ""}${item.rastreio ? ` · Rastreio: ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(item.rastreio)}</a>` : esc(item.rastreio)}` : ""}</small>
        <label>Passo <select data-andamento-passo="${item.id}">${raiz.LicitaAcompanhamento.PASSOS_ENTREGA.map(p => `<option value="${p}"${p === atual ? " selected" : ""}>${PASSO_ROTULO[p]}</option>`).join("")}</select></label>
        <label>Rastreio ou link <input data-andamento-rastreio="${item.id}" maxlength="500" value="${esc(item.rastreio || "")}" placeholder="Código dos Correios ou link da transportadora"></label>
        <button class="btn" data-salvar-andamento="${item.id}">Salvar andamento</button></div>`;
    }
    async function salvarAndamento(id) {
      const item = estado.itens.find(registro => registro.id === id);
      const caixa = $("d-acompanhamento").querySelector(`[data-andamento-item="${id}"]`);
      if (!item || !caixa) return;
      const hoje = new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
      const r = raiz.LicitaAcompanhamento.andamentoItem(item, caixa.querySelector("[data-andamento-passo]").value, hoje, caixa.querySelector("[data-andamento-rastreio]").value);
      if (r.erro) { aviso(r.erro, "erro"); return; }
      const { error } = await sb.from("operacao_itens_resultado").update(r.dados).eq("id", id).eq("processo_id", item.processo_id).eq("organizacao_id", estado.orgId);
      if (error) { aviso("Não foi possível salvar o andamento: " + mensagemErro(error), "erro"); return; }
      await atualizarEReabrir(item.processo_id);
      aviso(`Andamento do ${item.tipo} ${item.identificador}: ${PASSO_ROTULO[r.dados.entrega_situacao]}.`, "info");
    }

    function renderizar(processo) {
      versaoLeitura++;
      if (!estado.detalhesCarregados) {
        $("d-acompanhamento").innerHTML = estado.erroDetalhes
          ? '<p class="aviso-dados">O acompanhamento não pôde ser carregado. Confira o aviso no topo e tente atualizar. Nenhum resultado foi presumido.</p>'
          : '<p class="nota">Carregando resultados, prazos, contratos e anexos…</p>';
        return;
      }
      const itens = doProcesso(estado.itens, processo.id);
      const ocorrencias = doProcesso(estado.ocorrencias, processo.id);
      const contratos = doProcesso(estado.contratos, processo.id);
      const anexos = doProcesso(estado.anexos, processo.id);
      const prazos = doProcesso(estado.prazos, processo.id);
      const empenhos = doProcesso(estado.empenhos, processo.id);
      const CP = raiz.ContratoPublico;
      const hoje = new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
      const publicos = doProcesso(estado.contratosPublicos || [], processo.id);
      const sugeridos = CP.itensAindaPendentes(((estado.esteiraResultado || []).find(t => t.processo_id === processo.id) || {}).detalhe?.sugestao, itens);
      const apurado = raiz.LicitaAcompanhamento.resultadoEfetivo(processo, itens);
      const andamento = raiz.LicitaAcompanhamento.contarAndamento(itens);
      const lista = (registros, montar, vazio) => registros.length ? registros.map(montar).join("") : `<p class="nota">${vazio}</p>`;
      $("d-acompanhamento").innerHTML = `
        <section class="bloco-dossie"><h3>Participação e resultado</h3>
          <div class="dossie-grid"><div class="dado"><span>Participação / resultado</span><b>${esc(rotulo(apurado.situacao))}</b></div><div class="dado"><span>Valor homologado à empresa</span><b>${valorOpcional(apurado.valor)}</b></div><div class="dado"><span>Apuração</span><b>${itens.length ? `${apurado.ganhos} de ${apurado.total} itens/lotes ganhos` : "Resultado informado manualmente"}</b></div>${andamento.total ? `<div class="dado" data-contador-andamento><span>Entrega dos itens ganhos</span><b>${andamento.entregue} de ${andamento.total} entregues</b><small>${andamento.aguardando_compra} aguardando compra · ${andamento.comprado} comprados · ${andamento.enviado} enviados</small></div>` : ""}</div>
          ${itens.length && !apurado.valorCompleto && apurado.ganhos ? '<p class="aviso-dados">Há item ganho sem valor homologado informado; o total permanece desconhecido.</p>' : ""}
          <p class="nota">Data: ${data(processo.data_resultado)} · ${origem(processo.fonte_resultado) || "Fonte oficial não vinculada"}${processo.motivo_perda ? ` · ${esc(processo.motivo_perda)}` : ""}</p>
          ${processo.resultado ? `<p class="nota">Registro anterior do processo: ${esc(processo.resultado)}</p>` : ""}
          <div class="acoes-bloco"><button class="btn" data-editar-processo="${processo.id}">Editar cadastro e sessão</button><button class="btn" data-resultado="${processo.id}">Registrar resultado</button><button class="btn" data-item="${processo.id}">+ Item/lote</button></div>
          ${sugeridos.length ? `<div class="linha-registro" data-sugestao-resultado="${processo.id}"><strong>Resultado encontrado no PNCP</strong><small>${esc(CP.textoSugestao(sugeridos, dinheiro))}</small><small>Nada foi gravado ainda. Confira e confirme para preencher o resultado de ${sugeridos.length} ${sugeridos.length === 1 ? "item" : "itens"}.</small><button class="btn" data-confirmar-sugestao="${processo.id}">Confirmar resultado</button></div>` : ""}
          ${lista(itens, item => `<div class="linha-registro"><span class="tag">${esc(item.tipo)} ${esc(item.identificador)}</span><strong>${esc(item.descricao || "Sem descrição")}</strong><small>${esc(rotulo(item.situacao))} · qtd.: ${esc(item.quantidade ?? "Não informada")} · proposta: ${valorOpcional(item.valor_proposta)} · homologado à empresa: ${valorOpcional(item.valor_homologado)}</small>${item.valor_unitario_proposta != null || item.valor_unitario_homologado != null ? `<small>Unitário proposto: ${valorOpcional(item.valor_unitario_proposta)} · unitário homologado: ${valorOpcional(item.valor_unitario_homologado)}</small>` : ""}${item.marca || item.modelo ? `<small>Marca: ${esc(item.marca || "—")} · Modelo: ${esc(item.modelo || "—")}</small>` : ""}${item.motivo ? `<small>${esc(item.motivo)}</small>` : ""}${origem(item.fonte_oficial)}${blocoAndamento(item)} <button class="btn" data-corrigir-item="${item.id}">Corrigir</button> <button class="btn perigo" data-excluir-item="${item.id}">Excluir lançamento</button></div>`, "Nenhum item/lote registrado. O resultado geral pode ser informado manualmente.")}
        </section>
        <section class="bloco-dossie"><h3>Relatório cronológico</h3><div class="acoes-bloco"><button class="btn" data-ocorrencia="${processo.id}">+ Ocorrência</button></div>
          ${lista(ocorrencias, evento => `<div class="linha-registro"><strong>${dataHora(evento.ocorrido_em)} · ${esc(evento.categoria)}</strong><small>${esc(evento.descricao)}</small>${origem(evento.fonte_oficial)} <button class="btn" data-editar-ocorrencia="${evento.id}">Corrigir registro</button></div>`, "Nenhuma ocorrência registrada. Anote sessões, mensagens, diligências e decisões com suas datas.")}
        </section>
        <section class="bloco-dossie"><h3>Prazos e sessão</h3><div class="acoes-bloco"><button class="btn" data-add-prazo="${processo.id}">+ Prazo</button></div>
          <p class="nota">Sessão: ${dataHora(processo.data_sessao)}</p>
          ${lista(prazos, prazo => `<div class="linha-registro"><strong>${esc(prazo.titulo)}</strong><small>${dataHora(prazo.vencimento)} · ${esc(prazo.responsavel || "Sem responsável")} · ${prazo.concluido_em ? `concluído em ${dataHora(prazo.concluido_em)}` : "pendente"}</small><button class="btn" data-editar-prazo="${prazo.id}">Editar prazo</button> ${prazo.concluido_em ? "" : `<button class="btn" data-concluir-prazo="${prazo.id}">Concluir prazo</button>`}</div>`, "Nenhum prazo cadastrado.")}
        </section>
        <section class="bloco-dossie" data-quadro-contrato="${processo.id}"><h3>Contrato</h3>
          ${CP.htmlQuadroContrato(publicos, hoje, { esc, dinheiro, data })}
        </section>
        <section class="bloco-dossie"><h3>Contratos e execução</h3><div class="acoes-bloco"><button class="btn" data-contrato="${processo.id}">+ Contrato</button><button class="btn" data-add-empenho="${processo.id}">+ Empenho</button></div>
          ${lista(contratos, contrato => `<div class="linha-registro"><strong>Contrato ${esc(contrato.numero)}</strong><small>${esc(rotulo(contrato.situacao))} · assinado: ${data(contrato.assinado_em)} · vigência: ${data(contrato.vigencia_inicio)} a ${data(contrato.vigencia_fim)} · valor: ${valorOpcional(contrato.valor)}</small>${contrato.observacoes ? `<small>${esc(contrato.observacoes)}</small>` : ""}<button class="btn" data-editar-contrato="${contrato.id}">Editar contrato</button></div>`, "Nenhum contrato cadastrado.")}
          ${lista(empenhos, empenho => `<div class="linha-registro"><strong>Empenho ${esc(empenho.numero)}</strong><small>${esc(rotulo(empenho.status))} · emitido: ${data(empenho.emitido_em)} · valor: ${dinheiro(empenho.valor)} · saldo: ${dinheiro(empenho.saldo ?? empenho.valor)}</small><button class="btn" data-editar-empenho="${empenho.id}">Editar empenho</button></div>`, "Nenhum empenho cadastrado.")}
        </section>
        <section class="bloco-dossie"><h3>Arquivos do processo</h3><div class="acoes-bloco"><button class="btn" data-anexo="${processo.id}">+ Anexar contrato, empenho ou documento</button></div>
          ${lista(anexos, anexo => `<div class="linha-registro"><strong>${esc(rotulo(anexo.tipo))}: ${esc(anexo.titulo)}</strong><small>${esc(anexo.referencia_numero || "Sem número")} · ${esc(anexo.arquivo_nome)} · ${dataHora(anexo.criado_em)}</small><button class="btn" data-abrir-anexo="${anexo.id}">Abrir arquivo</button>${anexo.tipo === "edital" && deps.evidenciasAnexo ? `<button class="btn" data-ler-evidencia="${anexo.id}">Ler versão do edital</button>` : ""}</div>`, "Nenhum arquivo vinculado a este processo.")}
        </section>`;
    }

    function prepararFormulario(nome, id) {
      const formulario = $(`form-${nome}`);
      formulario.reset();
      formulario.elements.namedItem("processo_id").value = id;
      fechar("modal-dossie");
      abrir(`modal-${nome}`);
      if (nome === "item") atualizarValoresItem();
      return formulario;
    }

    async function atualizarEReabrir(id) { await carregarTudo(); abrirDossie(id); }

    async function salvarResultado(ev) {
      ev.preventDefault();
      const formulario = ev.currentTarget, f = new FormData(formulario), id = f.get("processo_id");
      const itens = doProcesso(estado.itens, id);
      const situacao = f.get("situacao_resultado");
      const valor = valorNumero(f.get("valor_homologado"));
      if (!itens.length && valor != null && !["vitoria_parcial", "vitoria_total", "vitoria_sem_detalhamento"].includes(situacao)) {
        aviso("Informe valor homologado somente para vitória parcial ou total.", "erro"); return;
      }
      const dados = { data_resultado: f.get("data_resultado") || null, fonte_resultado: linkSeguro(f.get("fonte_resultado")) || null, motivo_perda: f.get("motivo_perda") || null, atualizado_em: new Date().toISOString() };
      if (!itens.length) Object.assign(dados, { situacao_resultado: situacao, valor_homologado: valor });
      const { error } = await sb.from("operacao_processos").update(dados).eq("id", id).eq("organizacao_id", estado.orgId);
      if (error) { aviso("Não foi possível salvar o resultado: " + mensagemErro(error), "erro"); return; }
      formulario.reset(); fechar("modal-resultado"); await atualizarEReabrir(id);
    }

    // Confirma a sugestão do robô: grava só em item ainda pendente (o que o usuário já decidiu não é sobrescrito).
    async function confirmarSugestao(processoId) {
      const itens = doProcesso(estado.itens, processoId);
      const tarefa = (estado.esteiraResultado || []).find(t => t.processo_id === processoId);
      const sugeridos = raiz.ContratoPublico.itensAindaPendentes(tarefa?.detalhe?.sugestao, itens);
      let gravados = 0;
      for (const s of sugeridos) {
        const registro = itens.find(i => i.tipo === "item" && String(i.identificador) === String(s.numero));
        const dados = { ...raiz.ContratoPublico.dadosDoItem(s, s.fonte), atualizado_em: new Date().toISOString() };
        const { data: linhas, error } = await sb.from("operacao_itens_resultado").update(dados).eq("id", registro.id).eq("processo_id", processoId).eq("organizacao_id", estado.orgId).eq("situacao", "pendente").select("id");
        if (error) { aviso("Não foi possível gravar o item " + s.numero + ": " + mensagemErro(error), "erro"); break; }
        gravados += linhas?.length || 0;
      }
      await atualizarEReabrir(processoId);
      if (gravados) aviso(`Resultado confirmado em ${gravados} ${gravados === 1 ? "item" : "itens"}.`, "info");
    }

    async function salvarItem(ev) {
      ev.preventDefault();
      const formulario = ev.currentTarget, f = new FormData(formulario), id = f.get("processo_id");
      const quantidade = valorNumero(f.get("quantidade"));
      const unitarioProposta = valorNumero(f.get("valor_unitario_proposta"));
      const unitarioHomologado = valorNumero(f.get("valor_unitario_homologado"));
      const ganho = f.get("situacao") === "ganho";
      if ([quantidade, unitarioProposta, unitarioHomologado].some(valor => valor != null && (!Number.isFinite(valor) || valor < 0))) { aviso("Quantidade e preços devem ser números válidos e não negativos.", "erro"); return; }
      if (!ganho && unitarioHomologado != null) { aviso("O preço homologado à empresa só cabe em item ganho.", "erro"); return; }
      if ((unitarioProposta != null || (ganho && unitarioHomologado != null)) && !(quantidade > 0)) { aviso("Informe uma quantidade maior que zero para calcular os totais.", "erro"); return; }
      const anterior = estado.itens.find(item => item.id === f.get("id"));
      if (anterior && valorNumero(anterior.quantidade) !== quantidade && (anterior.valor_proposta != null && unitarioProposta == null || ganho && anterior.valor_homologado != null && unitarioHomologado == null)) { aviso("Este lançamento antigo não tem preço unitário. Informe-o antes de alterar a quantidade.", "erro"); return; }
      const totalProposta = unitarioProposta == null ? anterior?.valor_proposta ?? null : raiz.LicitaAcompanhamento.totalPorQuantidade(quantidade, unitarioProposta);
      const totalHomologado = !ganho ? null : unitarioHomologado == null ? anterior?.valor_homologado ?? null : raiz.LicitaAcompanhamento.totalPorQuantidade(quantidade, unitarioHomologado);
      if (totalProposta == null && unitarioProposta != null || totalHomologado == null && ganho && unitarioHomologado != null) { aviso("O valor total excede o limite permitido.", "erro"); return; }
      const dados = { tipo: f.get("tipo"), identificador: String(f.get("identificador")).trim(), descricao: f.get("descricao") || null, marca: String(f.get("marca") || "").trim() || null, modelo: String(f.get("modelo") || "").trim() || null, situacao: f.get("situacao"), quantidade, valor_unitario_proposta: unitarioProposta, valor_unitario_homologado: ganho ? unitarioHomologado : null, valor_proposta: totalProposta, valor_homologado: totalHomologado, motivo: f.get("motivo") || null, fonte_oficial: linkSeguro(f.get("fonte_oficial")) || null, atualizado_em: new Date().toISOString() };
      const consulta = f.get("id")
        ? sb.from("operacao_itens_resultado").update(dados).eq("id", f.get("id")).eq("organizacao_id", estado.orgId)
        : sb.from("operacao_itens_resultado").insert({ ...dados, organizacao_id: estado.orgId, processo_id: id });
      const { error } = await consulta;
      if (error) { aviso("Não foi possível salvar o item/lote: " + mensagemErro(error), "erro"); return; }
      formulario.reset(); fechar("modal-item"); await atualizarEReabrir(id);
    }

    async function excluirItem(id) {
      const item = estado.itens.find(registro => registro.id === id && estado.processos.some(processo => processo.id === registro.processo_id && processo.empresa_id === estado.empresaId));
      if (!item || !window.confirm(`Excluir o lançamento do ${item.tipo} ${item.identificador}? A apuração e os indicadores serão recalculados.`)) return;
      const { data: excluidos, error } = await sb.from("operacao_itens_resultado").delete()
        .eq("id", item.id).eq("processo_id", item.processo_id).eq("organizacao_id", estado.orgId).select("id");
      if (error?.code === "23503") { console.warn("Acompanhamento: item/lote com vínculos", error); aviso("Este item/lote tem registros ligados a ele. Remova-os antes de excluir.", "erro"); return; }
      if (error || !excluidos?.length) { aviso("Não foi possível excluir o item/lote. " + (error ? mensagemErro(error) : "Atualize a página e tente novamente."), "erro"); return; }
      await atualizarEReabrir(item.processo_id);
      const processo = estado.processos.find(registro => registro.id === item.processo_id);
      const restantes = doProcesso(estado.itens, item.processo_id);
      if (!restantes.length && ["vitoria_total", "vitoria_parcial", "vitoria_sem_detalhamento"].includes(processo?.situacao_resultado)) {
        aviso("Lançamento excluído. Ainda há uma vitória registrada manualmente no resultado do processo; use 'Registrar resultado' para corrigir essa informação.", "info");
      } else aviso("Lançamento excluído e indicadores recalculados.", "info");
    }

    async function salvarOcorrencia(ev) {
      ev.preventDefault();
      const formulario = ev.currentTarget, f = new FormData(formulario), id = f.get("processo_id");
      const dados = { ocorrido_em: new Date(f.get("ocorrido_em")).toISOString(), categoria: f.get("categoria"), descricao: String(f.get("descricao")).trim(), fonte_oficial: linkSeguro(f.get("fonte_oficial")) || null };
      const consulta = f.get("id")
        ? sb.from("operacao_ocorrencias").update(dados).eq("id", f.get("id")).eq("organizacao_id", estado.orgId)
        : sb.from("operacao_ocorrencias").insert({ ...dados, organizacao_id: estado.orgId, processo_id: id });
      const { error } = await consulta;
      if (error) { aviso("Não foi possível salvar a ocorrência: " + mensagemErro(error), "erro"); return; }
      formulario.reset(); fechar("modal-ocorrencia"); await atualizarEReabrir(id);
    }

    async function salvarContrato(ev) {
      ev.preventDefault();
      const formulario = ev.currentTarget, f = new FormData(formulario), id = f.get("processo_id");
      const dados = { numero: String(f.get("numero")).trim(), situacao: f.get("situacao"), assinado_em: f.get("assinado_em") || null, valor: valorNumero(f.get("valor")), vigencia_inicio: f.get("vigencia_inicio") || null, vigencia_fim: f.get("vigencia_fim") || null, observacoes: f.get("observacoes") || null };
      const consulta = f.get("id")
        ? sb.from("operacao_contratos").update(dados).eq("id", f.get("id")).eq("organizacao_id", estado.orgId)
        : sb.from("operacao_contratos").insert({ ...dados, organizacao_id: estado.orgId, processo_id: id });
      const { error } = await consulta;
      if (error) { aviso("Não foi possível salvar o contrato: " + mensagemErro(error), "erro"); return; }
      formulario.reset(); fechar("modal-contrato"); await atualizarEReabrir(id);
    }

    async function salvarAnexo(ev) {
      ev.preventDefault();
      const formulario = ev.currentTarget, f = new FormData(formulario), id = f.get("processo_id"), arquivo = f.get("arquivo");
      if (!arquivo?.name || arquivo.size > 10 * 1024 * 1024 || !/\.(pdf|docx?|png|jpe?g)$/i.test(arquivo.name)) {
        aviso("Escolha um PDF, Word ou imagem de até 10 MB.", "erro"); return;
      }
      const botao = $("btn-salvar-anexo"); botao.disabled = true;
      const seguro = arquivo.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]/g, "-");
      const caminho = `${estado.orgId}/${estado.empresaId}/${id}/${crypto.randomUUID()}-${seguro}`;
      const storage = sb.storage.from("operacao-documentos");
      let enviado = false, registrado = false;
      try {
        // Tipo explícito pela extensão: sem Office o navegador manda .docx sem tipo e o bucket recusa (seguranca_aprovacao_20261119.sql, M4).
        const ext = arquivo.name.split(".").pop().toLowerCase();
        const contentType = { pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" }[ext];
        const { error: uploadError } = await storage.upload(caminho, arquivo, { upsert: false, contentType });
        if (uploadError) throw uploadError;
        enviado = true;
        const { error } = await sb.from("operacao_anexos_processo").insert({ organizacao_id: estado.orgId, processo_id: id, tipo: f.get("tipo"), titulo: String(f.get("titulo")).trim(), referencia_numero: f.get("referencia_numero") || null, arquivo_caminho: caminho, arquivo_nome: arquivo.name });
        if (error) throw error;
        registrado = true;
      } catch (erro) {
        let remocaoError = null;
        if (enviado && !registrado) {
          try { ({ error: remocaoError } = await storage.remove([caminho])); }
          catch (falhaRemocao) { remocaoError = falhaRemocao; }
        }
        aviso("Não foi possível anexar: " + mensagemErro(erro) + (remocaoError ? " O arquivo enviado precisa de revisão manual." : ""), "erro");
        botao.disabled = false; return;
      }
      formulario.reset(); fechar("modal-anexo"); aviso("Arquivo anexado com sucesso.", "info");
      try { await atualizarEReabrir(id); }
      catch (erro) { aviso("Arquivo anexado, mas a lista não atualizou: " + mensagemErro(erro), "erro"); }
      finally { botao.disabled = false; }
    }

    let versaoLeitura=0,painelEvidencia=null;
    async function lerEvidencia(id) {
      const anexo=estado.anexos.find(a=>a.id===id),processo=estado.processos.find(p=>p.id===anexo?.processo_id);
      if(!anexo||!processo||!deps.evidenciasAnexo)return;
      painelEvidencia?.remove();painelEvidencia=null;
      const rodada=++versaoLeitura,empresa=estado.empresaId,org=estado.orgId;
      const body={empresaId:empresa,processoId:processo.id,anexoId:id};
      try {
        const r=await deps.evidenciasAnexo({...body,acao:'ler'});
        if(rodada!==versaoLeitura||estado.empresaId!==empresa||estado.orgId!==org)return;
        const alvo=$('d-acompanhamento'),sec=raiz.document.createElement('section');sec.className='bloco-dossie';
        const titulo=raiz.document.createElement('h3');titulo.textContent='Versão documental para revisão';sec.append(titulo);
        const nota=raiz.document.createElement('p');nota.textContent='Fonte: '+anexo.arquivo_nome+' · SHA256: '+r.hash+' · Seleção do operador, sem comprovação de vigência jurídica.';sec.append(nota);
        for(const p of r.paginas){const pre=raiz.document.createElement('pre');pre.textContent='Página '+p.pagina+'\n'+p.texto;sec.append(pre);}
        const botao=raiz.document.createElement('button');botao.className='btn';botao.textContent='Selecionar esta versão após conferir';sec.append(botao);
        botao.onclick=async()=>{if(rodada!==versaoLeitura||estado.empresaId!==empresa||estado.orgId!==org){sec.remove();return;}botao.disabled=true;try{await deps.evidenciasAnexo({...body,acao:'selecionar',hash:r.hash});if(rodada===versaoLeitura&&estado.empresaId===empresa&&estado.orgId===org)botao.textContent='Versão selecionada; vigência jurídica não comprovada';else sec.remove();}catch{botao.textContent='Arquivo alterado ou revisão indisponível. Leia novamente.';}};
        painelEvidencia=sec;alvo.append(sec);
      }catch{aviso('Não foi possível ler esta versão. Arquivo preservado; confira os limites e o acesso.','erro');}
    }
    async function abrirAnexo(id) {
      const anexo = estado.anexos.find(item => item.id === id);
      if (!anexo) return;
      // Aba aberta ainda no clique (depois do await o navegador barra como pop-up); sem opener, como o "noopener" de antes.
      const janela = window.open("", "_blank");
      if (janela) janela.opener = null;
      let assinado, error; try { ({ data: assinado, error } = await sb.storage.from("operacao-documentos").createSignedUrl(anexo.arquivo_caminho, 60)); } catch (e) { error = e; } // exceção não pode deixar a aba vazia aberta
      if (error) { janela?.close(); aviso("Não foi possível abrir o anexo: " + mensagemErro(error), "erro"); return; }
      if (janela) janela.location.href = assinado.signedUrl;
      else aviso("O navegador bloqueou a nova aba. Permita pop-ups do LicitaPlena e clique de novo.", "erro");
    }

    function vincular() {
      $("form-resultado").addEventListener("submit", salvarResultado);
      $("form-item").addEventListener("submit", salvarItem);
      $("form-item").addEventListener("input", atualizarValoresItem);
      $("form-item").addEventListener("change", atualizarValoresItem);
      $("form-ocorrencia").addEventListener("submit", salvarOcorrencia);
      $("form-contrato").addEventListener("submit", salvarContrato);
      $("form-anexo").addEventListener("submit", salvarAnexo);
      $("d-conteudo").addEventListener("click", async ev => {
        const botao = ev.target.closest("[data-editar-processo],[data-resultado],[data-item],[data-corrigir-item],[data-excluir-item],[data-ocorrencia],[data-editar-ocorrencia],[data-editar-prazo],[data-contrato],[data-editar-contrato],[data-editar-empenho],[data-anexo],[data-abrir-anexo],[data-ler-evidencia],[data-concluir-prazo],[data-confirmar-sugestao],[data-salvar-andamento]");
        if (!botao) return;
        const { editarProcesso: editar, resultado, item, corrigirItem, excluirItem: excluirId, ocorrencia, editarOcorrencia, editarPrazo, contrato, editarContrato, editarEmpenho, anexo, abrirAnexo: abrirId, concluirPrazo } = botao.dataset;
        if (botao.dataset.salvarAndamento) { botao.disabled = true; await salvarAndamento(botao.dataset.salvarAndamento); botao.disabled = false; return; }
        if (botao.dataset.confirmarSugestao) { botao.disabled = true; await confirmarSugestao(botao.dataset.confirmarSugestao); return; }
        if (editar) { editarProcesso(editar); return; }
        if (excluirId) { await excluirItem(excluirId); return; }
        if (resultado) {
          const p = estado.processos.find(processo => processo.id === resultado), form = prepararFormulario("resultado", resultado);
          for (const campo of ["situacao_resultado", "data_resultado", "valor_homologado", "fonte_resultado", "motivo_perda"]) form.elements.namedItem(campo).value = p[campo] ?? "";
          const apurado = doProcesso(estado.itens, resultado).length > 0;
          form.elements.namedItem("situacao_resultado").disabled = apurado;
          form.elements.namedItem("valor_homologado").disabled = apurado;
          return;
        }
        if (item || corrigirItem) {
          const registro = estado.itens.find(x => x.id === corrigirItem);
          const form = prepararFormulario("item", item || registro.processo_id);
          if (registro) for (const campo of ["id", "tipo", "identificador", "descricao", "marca", "modelo", "situacao", "quantidade", "valor_unitario_proposta", "valor_unitario_homologado", "motivo", "fonte_oficial"]) form.elements.namedItem(campo).value = registro[campo] ?? "";
          atualizarValoresItem();
          return;
        }
        if (ocorrencia) { const form = prepararFormulario("ocorrencia", ocorrencia); form.elements.namedItem("ocorrido_em").value = dataLocal(new Date()); return; }
        if (editarOcorrencia) {
          const registro = estado.ocorrencias.find(x => x.id === editarOcorrencia);
          const form = prepararFormulario("ocorrencia", registro.processo_id);
          for (const campo of ["id", "categoria", "descricao", "fonte_oficial"]) form.elements.namedItem(campo).value = registro[campo] ?? "";
          form.elements.namedItem("ocorrido_em").value = dataLocal(registro.ocorrido_em);
          return;
        }
        if (editarPrazo) {
          const registro = estado.prazos.find(x => x.id === editarPrazo);
          const form = prepararFormulario("prazo", registro.processo_id);
          $("titulo-form-prazo").textContent = "Editar prazo";
          for (const campo of ["id", "categoria", "titulo", "responsavel", "observacoes"]) form.elements.namedItem(campo).value = registro[campo] ?? "";
          // salvarPrazo (processos.html) grava o campo como horário de Brasília (-03:00); preencher no mesmo fuso evita perder 1 h a cada salvar em Manaus.
          form.elements.namedItem("vencimento").value = new Date(Date.parse(registro.vencimento) - 3 * 36e5).toISOString().slice(0, 16);
          return;
        }
        if (contrato) { prepararFormulario("contrato", contrato); return; }
        if (editarContrato) {
          const registro = estado.contratos.find(x => x.id === editarContrato);
          const form = prepararFormulario("contrato", registro.processo_id);
          for (const campo of ["id", "numero", "situacao", "assinado_em", "valor", "vigencia_inicio", "vigencia_fim", "observacoes"]) form.elements.namedItem(campo).value = registro[campo] ?? "";
          return;
        }
        if (editarEmpenho) {
          const registro = estado.empenhos.find(x => x.id === editarEmpenho);
          const form = prepararFormulario("empenho", registro.processo_id);
          $("titulo-form-empenho").textContent = "Editar empenho";
          for (const campo of ["id", "numero", "emitido_em", "valor", "saldo", "entrega_prevista", "status", "observacoes"]) form.elements.namedItem(campo).value = registro[campo] ?? "";
          return;
        }
        if (anexo) { prepararFormulario("anexo", anexo); return; }
        if (botao.dataset.lerEvidencia) { await lerEvidencia(botao.dataset.lerEvidencia); return; }
        if (abrirId) { await abrirAnexo(abrirId); return; }
        if (concluirPrazo) {
          const prazo = estado.prazos.find(x => x.id === concluirPrazo);
          const { error } = await sb.from("operacao_prazos_processo").update({ concluido_em: new Date().toISOString() }).eq("id", concluirPrazo).eq("organizacao_id", estado.orgId);
          if (error) { aviso("Não foi possível concluir o prazo: " + mensagemErro(error), "erro"); return; }
          await atualizarEReabrir(prazo.processo_id);
        }
      });
    }

    return { renderizar, vincular, atualizarValoresItem };
  }

  raiz.criarAcompanhamentoOperacional = criar;
})(window);
