import pytest
import json
# -*- coding: utf-8 -*-
from boletim_editais import filtrar_por_palavra_chave


def test_filtrar_por_palavra_chave_ignora_acentos_e_maiusculas():
    editais = [
        {"objetoCompra": "Aquisicao de Equipamentos de Informatica"},
        {"objetoCompra": "Contratacao de servicos de limpeza"},
    ]

    filtrados = filtrar_por_palavra_chave(editais, ["informática"])

    assert filtrados == [editais[0]]


def test_filtrar_por_palavra_chave_sem_palavras_retorna_todos():
    editais = [
        {"objetoCompra": "Aquisicao de Equipamentos de Informatica"},
        {"objetoCompra": "Contratacao de servicos de limpeza"},
    ]

    assert filtrar_por_palavra_chave(editais, []) == editais


# ---- Boletim por empresa e jornais (mock: sem rede, sem SMTP) ----
import boletim_editais as be


@pytest.fixture(autouse=True)
def _rodada_liberada(monkeypatch):
    # main() nos testes não depende do dia da semana nem grava a trava de rodada no Supabase.
    monkeypatch.setattr(be, "motivo_para_pular_rodada", lambda: None)


def _edital(n, objeto, uf="AM", municipio="Manaus", **extra):
    hoje = be.datetime.now(be.timezone(be.timedelta(hours=-3))).isoformat()
    return {"numeroControlePNCP": "11222333000181-1-%06d/2026" % n, "objetoCompra": objeto, "dataPublicacaoPncp": hoje,
            "unidadeOrgao": {"ufSigla": uf, "municipioNome": municipio}, "orgaoEntidade": {"razaoSocial": "Prefeitura", "esferaId": "M"}, **extra}


def test_filtrar_jornal_aplica_limitar_excluir_portal_srp_mepp_e_raio():
    eds = [
        _edital(1, "Papel sulfite A4 exclusiva para ME/EPP", usuarioNome="Compras.gov.br"),
        _edital(2, "Papel toalha registro de preços", usuarioNome="BLL Compras"),
        _edital(3, "Papel sulfite para obra", municipio="Iranduba"),
        _edital(4, "Papel sulfite", uf="SP", municipio="São Paulo"),
    ]
    ids = lambda f: [e["numeroControlePNCP"][-11:-5] for e in be.filtrar_jornal(eds, f)]
    assert ids({"palavrasRaw": "papel", "ufs": ["AM"]}) == ["000001", "000002", "000003"]
    assert ids({"palavrasRaw": "papel", "limitar": "sulfite", "excluir": "obra"}) == ["000001", "000004"]
    assert ids({"palavrasRaw": "papel", "portal": "BLL"}) == ["000002"]
    assert ids({"palavrasRaw": "papel", "excluirSrp": True, "mePp": True}) == ["000001"]
    assert ids({"palavrasRaw": "papel", "raio": {"municipio": "Manaus", "uf": "AM", "km": 50}}) == ["000001", "000002", "000003"]


def test_e_rodada_dos_jornais_so_de_manha():
    tz = be.timezone(be.timedelta(hours=-3))
    assert be.e_rodada_dos_jornais(be.datetime(2026, 11, 20, 7, tzinfo=tz))
    assert not be.e_rodada_dos_jornais(be.datetime(2026, 11, 20, 12, tzinfo=tz))


def test_boletim_por_empresa_e_jornal_viram_emails_separados(monkeypatch):
    respostas = {
        "clientes?status=eq.aprovado&select=id,nome,empresa,email,segmento,estados_interesse": [],
        "boletim_filtros_empresa": [
            {"empresa_id": "e1", "cliente_id": "c1", "filtro": {"ufs": ["AM"], "palavrasRaw": "papel"}, "operacao_empresas": {"razao_social": "HCM", "ativo": True}},
            {"empresa_id": "e2", "cliente_id": "c1", "filtro": {"ufs": ["SP"], "palavrasRaw": "café"}, "operacao_empresas": {"razao_social": "RYMO", "ativo": True}},
        ],
        "filtros_salvos": [{"id": "j1", "nome": "Sulfite", "filtro": {"palavrasRaw": "sulfite", "jornal": True}, "cliente_id": "c1", "empresa_id": "e1", "operacao_empresas": {"razao_social": "HCM"}}],
        "clientes?status=eq.aprovado&select=id,nome,empresa,email&": [{"id": "c1", "email": "dono@example.invalid", "nome": "Dono"}],
    }
    monkeypatch.setattr(be, "_get_json", lambda caminho: next(v for k, v in respostas.items() if caminho.startswith(k)))
    monkeypatch.setattr(be, "carregar_clientes_aprovados", lambda: [{"id": "c1", "nome": "Dono", "email": "dono@example.invalid", "ufs": None, "palavras_chave": ["x"], "whatsapp": None}])
    monkeypatch.setattr(be, "hoje_e_feriado_nacional", lambda: None)
    monkeypatch.setattr(be, "carregar_historico", lambda: {})
    monkeypatch.setattr(be, "salvar_historico", lambda h: None)
    monkeypatch.setattr(be, "registrar_log_boletim", lambda *a, **k: None)
    monkeypatch.setattr(be, "registrar_edicao", lambda *a, **k: None)
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [_edital(1, "Papel sulfite A4")], "SP": [_edital(2, "Café torrado", uf="SP", municipio="São Paulo")]})
    monkeypatch.setenv("JORNAIS_SEMPRE", "1")
    enviados = []
    monkeypatch.setattr(be, "enviar_email", lambda email, nome, eds, filtro="", *a, **k: enviados.append((nome, filtro, len(eds))))
    be.main()
    # Boletim antigo da conta some (a conta já usa filtro por empresa); um e-mail por empresa e um pelo jornal.
    assert enviados == [("HCM", "papel", 1), ("RYMO", "café", 1), ("HCM", "Sulfite", 1)]


def test_boletim_por_empresa_respeita_nao_quero_ver_e_precisa_ter(monkeypatch):
    filtro = {"ufs": ["AM"], "palavrasRaw": "papel", "excluir": "toalha", "limitar": "A4"}
    respostas = {
        "clientes?status=eq.aprovado&select=id,nome,empresa,email,segmento,estados_interesse": [],
        "boletim_filtros_empresa": [{"empresa_id": "e1", "cliente_id": "c1", "filtro": filtro, "operacao_empresas": {"razao_social": "HCM", "ativo": True}}],
        "filtros_salvos": [],
        "clientes?status=eq.aprovado&select=id,nome,empresa,email&": [{"id": "c1", "email": "dono@example.invalid", "nome": "Dono"}],
    }
    monkeypatch.setattr(be, "_get_json", lambda caminho: next(v for k, v in respostas.items() if caminho.startswith(k)))
    monkeypatch.setattr(be, "carregar_clientes_aprovados", lambda: [])
    monkeypatch.setattr(be, "hoje_e_feriado_nacional", lambda: None)
    monkeypatch.setattr(be, "carregar_historico", lambda: {})
    monkeypatch.setattr(be, "salvar_historico", lambda h: None)
    monkeypatch.setattr(be, "registrar_log_boletim", lambda *a, **k: None)
    monkeypatch.setattr(be, "registrar_edicao", lambda *a, **k: None)
    monkeypatch.setattr(be, "e_rodada_dos_jornais", lambda *a: False)
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [_edital(1, "Papel sulfite A4"), _edital(2, "Papel toalha A4"), _edital(3, "Papel ofício")]})
    enviados = []
    monkeypatch.setattr(be, "enviar_email", lambda email, nome, eds, *a, **k: enviados.append([e["numeroControlePNCP"][-11:-5] for e in eds]))
    be.main()
    assert enviados == [["000001"]]


# ---- Prospecta (funil_v3.sql) ----
def test_excluir_com_termo_que_some_ao_normalizar_nao_tira_tudo():
    edital = {"objetoCompra": "Aquisição de material de limpeza"}
    assert be._passa_no_jornal(edital, {"excluir": "\u0301"})
    assert not be._passa_no_jornal(edital, {"excluir": "\u0301, limpeza"})


def test_nota_oportunidade_palavras_valor_e_prazo():
    tz = be.timezone(be.timedelta(hours=-3))
    agora = be.datetime(2026, 11, 20, 8, tzinfo=tz)
    e = _edital(1, "Papel sulfite A4 e papel toalha", valorTotalEstimado=20000, dataEncerramentoProposta="2026-11-30T09:00:00")
    assert be.nota_oportunidade(e, ["papel", "sulfite"], 10000, agora) == 50 + 25 + 15
    assert be.nota_oportunidade(e, ["papel", "sulfite", "toalha"], 10000, agora) == 100
    # Abaixo do valor mínimo da meta e com 2 dias de prazo: só as palavras.
    curto = _edital(2, "Papel", valorTotalEstimado=500, dataEncerramentoProposta="2026-11-22T09:00:00")
    assert be.nota_oportunidade(curto, ["papel"], 10000, agora) == 40
    assert be.nota_oportunidade(_edital(3, "Cadeira"), ["papel"], 0, agora) == 0


def test_prospecta_manda_lista_ordenada_so_da_empresa_ligada(monkeypatch):
    respostas = {
        "clientes?status=eq.aprovado&select=id,nome,empresa,email,segmento,estados_interesse": [],
        "boletim_filtros_empresa": [
            {"empresa_id": "e1", "cliente_id": "c1", "filtro": {"ufs": ["AM"], "palavrasRaw": "papel, sulfite"}, "operacao_empresas": {"razao_social": "HCM", "ativo": True}},
            {"empresa_id": "e2", "cliente_id": "c1", "filtro": {"ufs": ["AM"], "palavrasRaw": "papel"}, "operacao_empresas": {"razao_social": "RYMO", "ativo": True}},
        ],
        "clientes?status=eq.aprovado&select=id,nome,empresa,email&": [{"id": "c1", "email": "dono@example.invalid", "nome": "Dono"}],
        "operacao_funil_preferencias": [{"empresa_id": "e1", "meta": {"valor_minimo": 1000}}],
    }
    monkeypatch.setattr(be, "_get_json", lambda caminho: next(v for k, v in respostas.items() if caminho.startswith(k)))
    monkeypatch.setattr(be, "carregar_clientes_aprovados", lambda: [])
    monkeypatch.setattr(be, "hoje_e_feriado_nacional", lambda: None)
    monkeypatch.setattr(be, "carregar_historico", lambda: {})
    monkeypatch.setattr(be, "salvar_historico", lambda h: None)
    monkeypatch.setattr(be, "registrar_log_boletim", lambda *a, **k: None)
    monkeypatch.setattr(be, "registrar_edicao", lambda *a, **k: None)
    monkeypatch.setattr(be, "e_rodada_dos_jornais", lambda *a: False)
    monkeypatch.setattr(be, "enviar_email", lambda *a, **k: None)
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [_edital(1, "Papel toalha"), _edital(2, "Papel sulfite", valorTotalEstimado=5000)]})
    chamadas = []
    monkeypatch.setattr(be, "sugerir_no_funil", lambda empresa, itens: chamadas.append((empresa, [i["numero_controle"][-11:-5] for i in itens])) or len(itens))
    be.main()
    assert chamadas == [("e1", ["000002", "000001"])]


# ---- Envio: só ZeptoMail (2 tentativas); Gmail apenas com BOLETIM_GMAIL_RESERVA=1 ----
def _capturar_envios(monkeypatch, zepto_falha=False):
    envios = []

    def zepto(token, email, nome, assunto, texto, html_corpo):
        envios.append(("zepto", email, assunto, texto, html_corpo))
        if zepto_falha:
            raise be.urllib.error.HTTPError(be.ZEPTOMAIL_URL, 500, "erro", None, None)

    monkeypatch.setattr(be, "enviar_zeptomail", zepto)
    monkeypatch.setattr(be, "enviar_gmail", lambda email, assunto, texto, html_corpo: envios.append(("gmail", email, assunto, texto, html_corpo)))
    return envios


def test_enviar_email_usa_zeptomail_quando_ha_token(monkeypatch):
    envios = _capturar_envios(monkeypatch)
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "token-falso")
    monkeypatch.setattr(be, "agora_brasilia", lambda: be.datetime(2026, 11, 23, 9, 30, tzinfo=be.FUSO_BRASILIA))
    be.enviar_email("a@b.com", "Ana", [], "papel", "principal", {"numero": 1768})
    assert [e[0] for e in envios] == ["zepto"]
    assert envios[0][2] == "[1768] Boletim LicitaPlena de 23 de novembro de 2026, 09:30 (horário de Brasília)"


def test_falha_do_zeptomail_tenta_de_novo_e_nunca_cai_no_gmail(monkeypatch):
    # Regressão 23/11: o 400 do ZeptoMail mandou o boletim pelo Gmail pessoal do dono.
    envios = _capturar_envios(monkeypatch, zepto_falha=True)
    esperas = []
    monkeypatch.setattr(be.time, "sleep", esperas.append)
    monkeypatch.delenv("BOLETIM_GMAIL_RESERVA", raising=False)
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "token-falso")
    with pytest.raises(be.urllib.error.HTTPError):
        be.enviar_email("a@b.com", "Ana", [])
    assert [e[0] for e in envios] == ["zepto", "zepto"] and esperas == [be.ESPERA_ZEPTO_SEGUNDOS]
    # sem token: erro claro, nada pelo Gmail
    monkeypatch.delenv("ZEPTOMAIL_TOKEN")
    with pytest.raises(RuntimeError, match="ZEPTOMAIL_TOKEN"):
        be.enviar_email("a@b.com", "Ana", [])
    assert [e[0] for e in envios] == ["zepto", "zepto"]


def test_segunda_tentativa_do_zeptomail_resolve(monkeypatch):
    tentativas = []

    def zepto(*a):
        tentativas.append(1)
        if len(tentativas) == 1:
            raise be.urllib.error.HTTPError(be.ZEPTOMAIL_URL, 500, "erro", None, None)
    monkeypatch.setattr(be, "enviar_zeptomail", zepto)
    monkeypatch.setattr(be, "enviar_gmail", lambda *a: pytest.fail("nao pode usar o Gmail"))
    monkeypatch.setattr(be.time, "sleep", lambda s: None)
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "token-falso")
    be.enviar_email("a@b.com", "Ana", [])
    assert len(tentativas) == 2


def test_gmail_so_com_reserva_ligada_e_mesmo_conteudo(monkeypatch):
    envios = _capturar_envios(monkeypatch, zepto_falha=True)
    monkeypatch.setattr(be.time, "sleep", lambda s: None)
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "token-falso")
    monkeypatch.setenv("BOLETIM_GMAIL_RESERVA", "1")
    be.enviar_email("a@b.com", "Ana", [])
    assert [e[0] for e in envios] == ["zepto", "zepto", "gmail"]
    # Mesmo assunto, texto e HTML nos dois caminhos: o formato aprovado nao muda.
    assert envios[0][2:] == envios[2][2:]


def test_payload_do_zeptomail_respeita_limites_e_omite_nome_vazio(monkeypatch):
    import json as _json
    enviados = []

    class _Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(be.urllib.request, "urlopen", lambda req, timeout=None: enviados.append((req, _json.loads(req.data))) or _Resp())
    be.enviar_zeptomail("Zoho-enczapikey abc", " a@b.c ", "", "A" * 600, "t", "<p>x</p>")
    be.enviar_zeptomail("abc", "a@b.c", "N" * 300, "Assunto", "t", "<p>x</p>")
    assert enviados[0][1]["to"] == [{"email_address": {"address": "a@b.c"}}] and len(enviados[0][1]["subject"]) == 500
    assert len(enviados[1][1]["to"][0]["email_address"]["name"]) == 250
    assert enviados[0][0].get_header("Authorization") == "Zoho-enczapikey abc"
    assert set(enviados[0][1]) == {"from", "reply_to", "to", "subject", "textbody", "htmlbody"}


def test_erro_do_zeptomail_mostra_codigo_sem_email(monkeypatch):
    import io

    def recusa(req, timeout=None):
        corpo = b'{"error":{"code":"TM_4001","details":[{"code":"SM_128","message":"account not reviewed","target":"cliente@x.com"}]}}'
        raise be.urllib.error.HTTPError(be.ZEPTOMAIL_URL, 400, "Bad Request", None, io.BytesIO(corpo))
    monkeypatch.setattr(be.urllib.request, "urlopen", recusa)
    with pytest.raises(be.urllib.error.HTTPError) as erro:
        be.enviar_zeptomail("abc", "cliente@x.com", "A", "S", "t", "<p>x</p>")
    assert "SM_128" in str(erro.value) and "em análise" in str(erro.value) and "cliente@x.com" not in str(erro.value)


def test_modo_somente_email_manda_so_para_ele_e_nao_grava_nada(monkeypatch):
    monkeypatch.setattr(be, "montar_lista_destinatarios", lambda: [
        {"id": "c1", "nome": "HCM", "email": "Dono@Example.invalid", "ufs": ["AM"], "palavras_chave": ["papel"], "whatsapp": {"telefone": "1", "apikey": "2"}},
        {"id": "c2", "nome": "Outro", "email": "cliente@example.invalid", "ufs": ["AM"], "palavras_chave": ["papel"], "whatsapp": None}])
    monkeypatch.setattr(be, "hoje_e_feriado_nacional", lambda: None)
    monkeypatch.setattr(be, "carregar_historico", lambda: {})
    monkeypatch.setattr(be, "salvar_historico", lambda h: pytest.fail("teste nao marca vistos"))
    monkeypatch.setattr(be, "_chave_servico", lambda: pytest.fail("teste nao grava no Supabase"))
    monkeypatch.setattr(be, "enviar_whatsapp", lambda *a: pytest.fail("teste nao manda WhatsApp"))
    monkeypatch.setattr(be, "carregar_prospecta", lambda: {})
    monkeypatch.setattr(be, "carregar_cabecalhos", lambda ids, hoje=None: {})
    monkeypatch.setattr(be, "e_rodada_dos_jornais", lambda agora=None: False)
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [_edital(1, "Papel sulfite A4")]})
    monkeypatch.setenv("BOLETIM_SOMENTE_EMAIL", " dono@example.invalid ")
    enviados = []
    monkeypatch.setattr(be, "enviar_email", lambda email, nome, eds, filtro="", filtro_id="", cab=None, *a: enviados.append((email, len(eds), cab)))
    be.main()
    assert enviados == [("Dono@Example.invalid", 1, {"numero": None})]


import re
from html import escape as html_escape
from datetime import date
import boletim_editais as b

EDICAO = date(2026, 11, 20)
LINK = b.montar_link_boletim(EDICAO)


def test_link_do_boletim_so_tem_data_e_filtro():
    assert LINK == "https://licitaplena.com.br/painel.html?edicao=2026-11-20&filtro=principal#boletim"
    assert "@" not in LINK and "token" not in LINK


def test_email_e_so_aviso_sem_lista_de_editais():
    html = b.montar_email_html("Empresa X", "limpeza, higiene", EDICAO, 7, LINK)
    texto = b.montar_email_texto("Empresa X", "limpeza, higiene", EDICAO, 7, LINK)
    assert "Chegaram 7 novas licitações" in html and "Chegaram 7 novas licitações" in texto
    assert "Empresa X" in html and "limpeza, higiene" in html and "20/11/2026" in html
    assert "Acessar o boletim" in html and html_escape(LINK) in html and LINK in texto
    # links: botao, privacidade, ajustar filtros, gerenciar avisos e e-mail de suporte; sem PNCP, sem site do orgao
    hrefs = re.findall(r'href="([^"]+)"', html)
    assert hrefs[0] == html_escape(LINK) and set(hrefs[1:]) == {b.URL_AJUSTAR_FILTROS, b.URL_PRIVACIDADE, "mailto:" + b.EMAIL_SUPORTE}
    assert "pncp" not in (html + texto).lower()
    # logo em PNG por URL absoluta, rodape com motivo, nao responder e CNPJ da HCM
    assert 'src="https://licitaplena.com.br/logo.png"' in html and 'alt="LicitaPlena"' in html
    assert "cadastrou o filtro" in html and "Ajustar meus filtros" in html and "responda este e-mail pedindo o cancelamento" in html and "Parar ou gerenciar" not in html
    assert "28.786.260/0001-53" in html and "cadastrou o filtro" in texto
    assert "@" not in "".join(h for h in hrefs if not h.startswith("mailto:"))


def test_resumo_so_numeros_sem_objeto():
    editais = [
        {"objetoCompra": "Papel A4", "unidadeOrgao": {"ufSigla": "AM"}, "valorTotalEstimado": 1500.5},
        {"objetoCompra": "Limpeza, exclusivo para ME/EPP", "unidadeOrgao": {"ufSigla": "AM"}, "valorTotalEstimado": 90000},
        {"objetoCompra": "Tinta", "unidadeOrgao": {"ufSigla": "PA"}},
    ]
    r = b.montar_resumo(editais)
    assert r[:2] == ["2 em AM", "1 em PA"] and "1 exclusiva ME/EPP" in r and r[-1].startswith("maior valor")
    html = b.montar_email_html("X", "f", EDICAO, 3, LINK, r)
    assert "2 em AM" in html and "Papel" not in html and b.montar_resumo([]) == []


def test_assunto_tem_edicao_data_e_hora_de_brasilia():
    agora = b.datetime(2026, 11, 3, 6, 5, tzinfo=b.FUSO_BRASILIA)
    assert b.montar_assunto(1768, agora) == "[1768] Boletim LicitaPlena de 3 de novembro de 2026, 06:05 (horário de Brasília)"
    assert b.montar_assunto(None, agora) == "Boletim LicitaPlena de 3 de novembro de 2026, 06:05 (horário de Brasília)"
    # 23h30 de Brasilia ja e o dia seguinte em UTC: vale o dia de Brasilia.
    assert b.agora_brasilia().utcoffset() == b.timedelta(hours=-3)


CAB = {"numero": 1768, "processado_em": b.datetime(2026, 11, 23, 9, 30, tzinfo=b.FUSO_BRASILIA), "codigo": 1042,
       "responsavel": "Maria Souza", "vigencia": "Empresa, válida até 22 de janeiro de 2027"}


def test_cabecalho_e_politica_no_html_e_no_texto():
    html = b.montar_email_html("HCM LTDA", "papel, sulfite", EDICAO, 7, LINK, None, CAB)
    texto = b.montar_email_texto("HCM LTDA", "papel, sulfite", EDICAO, 7, LINK, None, CAB)
    for t in (html, texto):
        assert "Edição nº" in t and "1768" in t and "23 de novembro de 2026, 09:30" in t
        assert "Identificação do cliente" in t and "1042" in t and "HCM LTDA" in t and "papel, sulfite" in t
        assert "Empresa, válida até 22 de janeiro de 2027" in t and "Aos cuidados de" in t and "Maria Souza" in t
        assert "POLÍTICA DE USO E RESPONSABILIDADE" in t and "não substitui o edital" in t
        assert "obrigação de meio" in t and "uso exclusivo do cliente identificado" in t and "13.709/2018" in t
    # o aviso continua o mesmo: quantidade e botao para a edicao
    assert "Chegaram 7 novas licitações" in html and "Acessar o boletim" in html and LINK in texto
    assert texto.index("Edição nº") < texto.index("Chegaram 7") < texto.index("POLÍTICA DE USO")


def test_cabecalho_sem_dados_some_sem_deixar_rotulo_vazio():
    html = b.montar_email_html("HCM", "papel", EDICAO, 2, LINK)
    assert "Edição nº" not in html and "Identificação do cliente" not in html and "Aos cuidados" not in html
    assert ">Empresa</td>" in html and "POLÍTICA DE USO" in html
    html = b.montar_email_html("HCM", "papel", EDICAO, 2, LINK, None, {"responsavel": "<b>x</b>"})
    assert "<b>x</b>" not in html


def test_vigencia_por_situacao_da_assinatura():
    hoje = date(2026, 11, 23)
    plano = {"nome": "Empresa"}
    assert b.montar_vigencia({"situacao": "teste", "teste_ate": "2026-12-07T02:30:00.12345+00:00"}, hoje) == "Teste grátis até 6 de dezembro de 2026"
    assert b.montar_vigencia({"situacao": "teste", "teste_ate": "2026-11-20T15:00:00+00:00"}, hoje) == "Teste grátis encerrado em 20 de novembro de 2026"
    assert b.montar_vigencia({"situacao": "ativa", "vence_em": "2027-01-22", "planos": plano}, hoje) == "Empresa, válida até 22 de janeiro de 2027"
    assert b.montar_vigencia({"situacao": "vencida", "vence_em": "2026-11-10", "planos": plano}, hoje) == "Empresa, venceu em 10 de novembro de 2026"
    assert b.montar_vigencia({"situacao": "ativa", "planos": {"nome": "Dono (ilimitado)"}}, hoje) == "Dono (ilimitado), sem data de vencimento"
    assert b.montar_vigencia({"situacao": "suspensa", "vence_em": "2027-01-22"}, hoje) is None
    assert b.montar_vigencia({"situacao": "ativa", "vence_em": "lixo"}, hoje) is None
    assert b.montar_vigencia(None, hoje) is None


def test_carregar_cabecalhos_junta_cliente_e_assinatura_e_falha_sem_derrubar(monkeypatch):
    respostas = {
        "clientes?select=id,nome,codigo": [{"id": "c1", "nome": " Maria ", "codigo": 1042}],
        "assinaturas?": [{"usuario_id": "c1", "situacao": "ativa", "vence_em": "2027-01-22", "planos": {"nome": "Empresa"}}],
    }
    monkeypatch.setattr(b, "_get_json", lambda caminho: next(v for k, v in respostas.items() if caminho.startswith(k)))
    cab = b.carregar_cabecalhos(["c1", None, "c1"], date(2026, 11, 23))
    assert cab == {"c1": {"codigo": 1042, "responsavel": "Maria", "vigencia": "Empresa, válida até 22 de janeiro de 2027"}}
    assert b.carregar_cabecalhos([]) == {}

    def falha(caminho):
        raise RuntimeError("coluna codigo nao existe")
    monkeypatch.setattr(b, "_get_json", falha)
    assert b.carregar_cabecalhos(["c1"]) == {}


class _RespJson:
    def __init__(self, corpo):
        self.corpo = corpo

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self.corpo.encode("utf-8")


def test_registrar_edicao_devolve_numero_e_dia_sem_novidade_nao_apaga_a_lista(monkeypatch):
    import json as _json
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa")
    pedidos = []
    respostas = iter(['[{"numero": 1768}]', '[]'])
    monkeypatch.setattr(b.urllib.request, "urlopen", lambda req, timeout=None: pedidos.append(req) or _RespJson(next(respostas)))
    lidos = []
    monkeypatch.setattr(b, "_get_json", lambda caminho: lidos.append(caminho) or [{"numero": 1768}])
    d = {"id": "c1", "email": "a@b.c", "nome": "HCM", "palavras_chave": ["papel"]}
    assert b.registrar_edicao(d, EDICAO, [{"numeroControlePNCP": "x1"}], "empresa:e1") == 1768
    assert "merge-duplicates" in pedidos[0].get_header("Prefer")
    # rodada seguinte sem novidade: so cria se nao existe e le o numero que ja estava
    assert b.registrar_edicao(d, EDICAO, [], "empresa:e1") == 1768
    assert "ignore-duplicates" in pedidos[1].get_header("Prefer") and _json.loads(pedidos[1].data)[0]["quantidade"] == 0
    assert lidos == ["boletim_edicoes?select=numero&cliente_id=eq.c1&edicao=eq.2026-11-20&filtro_id=eq.empresa%3Ae1"]
    assert b.registrar_edicao({"email": "fixo@b.c", "nome": "X"}, EDICAO, []) is None


def test_email_sem_novidade_nao_tem_botao_da_edicao():
    html = b.montar_email_html("Empresa X", "limpeza", EDICAO, 0, LINK)
    assert "Acessar o boletim" not in html and html_escape(LINK) not in html and "Ajustar meus filtros" in html
    assert "Abrir o painel" in html


def test_nome_da_empresa_e_escapado_no_html():
    html = b.montar_email_html("<script>x</script>", "a", EDICAO, 2, LINK)
    assert "<script>" not in html


def test_enviar_email_manda_so_aviso_com_link_do_filtro(monkeypatch):
    envios = []
    monkeypatch.setattr(b, "enviar_zeptomail", lambda token, email, nome, assunto, texto, html_corpo: envios.append((assunto, texto, html_corpo)))
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "token-falso")
    editais = [{"objetoCompra": "Papel", "numeroControlePNCP": "11222333000181-1-000001/2026"}] * 3
    b.enviar_email("a@b.com", "HCM", editais, "papel", "empresa:e1", {"numero": 9})
    assunto, texto, html_corpo = envios[0]
    assert assunto.startswith("[9] Boletim LicitaPlena de ") and "Chegaram 3 novas licitações" in texto
    assert "filtro=empresa%3Ae1#boletim" in texto and "Papel" not in texto + html_corpo


def test_boletim_sai_de_boletim_com_resposta_para_o_dono(monkeypatch):
    import json as _json
    enviados = []

    class _Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(b.urllib.request, "urlopen", lambda req, timeout=None: enviados.append(_json.loads(req.data)) or _Resp())
    b.enviar_zeptomail("token-falso", "a@b.c", "A", "Assunto", "texto", "<p>x</p>")
    assert enviados[0]["from"] == {"address": "boletim@licitaplena.com.br", "name": "LicitaPlena Boletim"}
    assert enviados[0]["reply_to"] == [{"address": "licitaplena@licitaplena.com.br", "name": "LicitaPlena"}]


# ---- 23/11: log público sem e-mail e cabeçalho com a chave certa de planos ----
def test_mascarar_email_esconde_endereco_no_log():
    import boletim_editais as b
    assert b.mascarar_email("E-mail enviado para fulano.tal@gmail.com com 3") == "E-mail enviado para fu***@gmail.com com 3"
    assert b.mascarar_email("sem e-mail aqui") == "sem e-mail aqui"


def test_cabecalho_usa_chave_explicita_de_planos(monkeypatch):
    import boletim_editais as b
    pedidos = []

    def falso(caminho):
        pedidos.append(caminho)
        if caminho.startswith("clientes"):
            return [{"id": "c1", "nome": "Fulano", "codigo": "LP-0001"}]
        return [{"usuario_id": "c1", "situacao": "ativa", "vence_em": "2027-01-10", "planos": {"nome": "Empresa"}}]

    monkeypatch.setattr(b, "_get_json", falso)
    cab = b.carregar_cabecalhos(["c1"], hoje=b.date(2026, 11, 23))
    # Sem "!assinaturas_plano_fkey" o PostgREST responde 300 (duas chaves para planos) e o cabeçalho some.
    assert any("planos!assinaturas_plano_fkey(nome)" in p for p in pedidos)
    assert cab["c1"]["codigo"] == "LP-0001"
    assert "Empresa" in cab["c1"]["vigencia"]


def test_layout_resiste_ao_gmail_escuro_e_tem_cabecalho_em_tabela():
    # 23/11: no Gmail escuro do iPhone a faixa e o botão viravam lilás; no computador o cabeçalho ficava desalinhado.
    html = b.montar_email_html("HCM LTDA", "papel", EDICAO, 3, LINK, ["2 em AM"], CAB)
    fixo = lambda cor: "background-image:linear-gradient(" + cor + "," + cor + ")"
    assert html.count(fixo("#0A1B4F")) == 1  # paleta A: marinho protegido só no quadrado da logo
    # 25/11: no Gmail iOS escuro o texto branco sobre marinho protegido escurecia. Topo e faixa ficam claros com
    # texto marinho, e o único texto branco do e-mail é o do botão (fundo royal).
    topo = html[html.index("<body"):html.index("Identificação do cliente")]
    assert "#ffffff;font-size" not in topo and "lp-fixo" not in topo
    assert len(re.findall(r"[;\"]color:#ffffff", html)) == 1
    assert html.count(fixo("#1F4FD8")) == 1  # botão "Acessar o boletim" em royal
    assert html.count(fixo("#22D3EE")) == 1  # fio ciano sob o cabeçalho
    assert "#0b3b6f" not in html.lower()  # azul antigo não volta
    assert '<meta name="color-scheme" content="light dark">' in html and 'width="600"' in html
    assert "Arial" in html and "font-family:-apple-system" in html
    # identificação em 2 colunas (rótulo | valor), Edição e Data na mesma faixa, nessa ordem
    rotulos = re.findall(r'<td width="38%"[^>]*>([^<]+)</td>', html)
    assert rotulos == ["Identificação do cliente", "Empresa", "Filtro", "Vigência da assinatura"]
    assert html.index("Edição nº") < html.index("Data do processamento") < html.index("Identificação do cliente") < html.index("Aos cuidados de") < html.index("Acessar o boletim")


def test_modo_teste_aceita_codigo_do_cliente(monkeypatch):
    import boletim_editais as b
    monkeypatch.setattr(b, "carregar_cabecalhos", lambda ids: {"c1": {"codigo": "LP-0001"}, "c2": {"codigo": "LP-0002"}})
    alvo = b.destinatarios_do_teste("lp-0002", [{"id": "c1"}, {"id": "c2"}], [])
    assert [cid for cid in ("c1", "c2", None) if alvo("x@y.com", cid)] == ["c2"]
    por_email = b.destinatarios_do_teste("x@y.com", [], [])
    assert por_email("X@Y.com ", None) and not por_email("z@y.com", "c1")


# ---- Oportunidades fora do PNCP (scripts/coletar_fontes_extras.js e robôs de diários) entram no pool do boletim ----
def _supabase_keyset(linhas, teto=1000, falhar_na_pagina=None):
    # Simula o PostgREST: filtro de UF e chave > última, ordem por chave, no máximo "teto" linhas por resposta.
    pedidos = []
    def get_json(caminho):
        pedidos.append(caminho)
        if falhar_na_pagina is not None and len(pedidos) == falhar_na_pagina:
            raise RuntimeError("timeout")
        q = be.urllib.parse.parse_qs(caminho.split("?", 1)[1])
        ufs = q["uf"][0][4:-1].split(",")
        gt = [v[3:] for v in q["chave"] if v.startswith("gt.")]
        sel = sorted((l for l in linhas if l["dado"]["uf"] in ufs and (not gt or l["chave"] > gt[0])), key=lambda l: l["chave"])
        return sel[:min(teto, int(q["limit"][0]))]
    return get_json, pedidos


def _linha_fora(n, uf="AM", objeto="Shows pirotécnicos sob demanda"):
    hoje = be.datetime.now(be.timezone(be.timedelta(hours=-3))).strftime("%Y-%m-%dT%H:%M:%S")
    chave = "fonte:qd:%06d" % n
    return {"chave": chave, "dado": {"objeto": objeto, "orgao": "AGENCIA AMAZONENSE DE DESENVOLVIMENTO CULTURAL", "uf": uf, "municipio": "Manaus",
            "publicacao": hoje, "encerramento": None, "numeroControlePNCP": chave, "link": "https://space/aviso.pdf", "fonte": "Portal do órgão, fora do PNCP"}}


def test_somar_fontes_fora_pncp_converte_e_respeita_uf(monkeypatch):
    get_json, pedidos = _supabase_keyset([_linha_fora(1), _linha_fora(2, uf="SP")])
    monkeypatch.setattr(be, "_get_json", get_json)
    pool = be.somar_fontes_fora_pncp({"AM": [_edital(1, "Papel")]}, ["AM"], hoje=be.date(2026, 11, 25))
    assert "chave=like.fonte:*" in pedidos[0] and "publicacao=gte.2026-11-18" in pedidos[0] and "uf=in.(AM)" in pedidos[0]
    assert len(pool["AM"]) == 2 and "SP" not in pool
    e = pool["AM"][1]
    assert e["orgaoEntidade"]["razaoSocial"] == "AGENCIA AMAZONENSE DE DESENVOLVIMENTO CULTURAL"
    assert be.filtrar_por_palavra_chave(be.filtrar_por_uf_exata(be.filtrar_por_publicacao_recente([e]), ["AM"]), ["pirotecnico"]) == [e]
    assert be.link_pncp(e) == "https://space/aviso.pdf"
    assert be.itens_prospecta([e], ["pirotecnico"]) == []  # Prospecta segue só com processo do PNCP
    # Portal fora do PNCP casa também pelo órgão (painel faz igual); PNCP e diário (órgão genérico) só pelo objeto.
    assert e["fonteId"] == "qd"  # sem dado.fonteId, vem da chave
    portal = dict(e, fonteId="aadc")
    assert be.filtrar_por_palavra_chave([portal], ["agencia amazonense"]) == [portal]
    assert be.filtrar_por_palavra_chave([dict(portal, fonte=None)], ["agencia amazonense"]) == []
    for fonte_id in ("qd", "dou", "diario-aam"):
        diario = dict(e, fonteId=fonte_id, orgaoEntidade={"razaoSocial": "Secretaria Municipal de Saúde"})
        assert be.filtrar_por_palavra_chave([diario], ["saude"]) == [], fonte_id


def test_somar_fontes_fora_pncp_pagina_alem_de_mil_linhas(monkeypatch):
    linhas = [_linha_fora(n) for n in range(2500)] + [_linha_fora(9000 + n, uf="SP") for n in range(300)]
    get_json, pedidos = _supabase_keyset(linhas)
    monkeypatch.setattr(be, "_get_json", get_json)
    pool = be.somar_fontes_fora_pncp({}, ["AM", "SP"])
    assert len(pool["AM"]) == 2500 and len(pool["SP"]) == 300
    assert len({e["numeroControlePNCP"] for e in pool["AM"]}) == 2500  # sem repetir nem pular entre páginas
    assert len(pedidos) == 4  # 3 páginas cheias/curta + 1 vazia que confirma o fim
    # Teto do servidor menor que o pedido (db-max-rows 500): continua até a página vazia, não corta em silêncio.
    get_json, pedidos = _supabase_keyset(linhas, teto=500)
    monkeypatch.setattr(be, "_get_json", get_json)
    assert len(be.somar_fontes_fora_pncp({}, ["AM"])["AM"]) == 2500


def test_somar_fontes_fora_pncp_falha_sem_derrubar(monkeypatch):
    get_json, _ = _supabase_keyset([_linha_fora(n) for n in range(1500)], falhar_na_pagina=2)
    monkeypatch.setattr(be, "_get_json", get_json)
    pool = be.somar_fontes_fora_pncp({"AM": [_edital(1, "Papel")]}, ["AM"])
    assert len(pool["AM"]) == 1001  # fica com a primeira página; o boletim do PNCP segue
    def falha(caminho):
        raise RuntimeError("sem chave")
    monkeypatch.setattr(be, "_get_json", falha)
    assert be.somar_fontes_fora_pncp({"AM": []}, ["AM"]) == {"AM": []}
    assert be.somar_fontes_fora_pncp({"AM": []}, []) == {"AM": []}


# ---- Cobertura do boletim (02/12): regra de casar-termos.js, achado da busca do PNCP e "Ainda abertas" ----
def test_palavras_usam_a_regra_unica_do_painel():
    eds = [_edital(1, "Aquisição de CALDEIRAS"), _edital(2, "Caldeirão de alumínio"), _edital(3, "Limpeza: material e produtos"),
           _edital(4, "Lenha para o secador de grãos")]
    ids = lambda lista: [e["numeroControlePNCP"][-11:-5] for e in lista]
    assert ids(be.filtrar_por_palavra_chave(eds, ["caldeira"])) == ["000001"]
    assert ids(be.filtrar_por_palavra_chave(eds, ["material de limpeza"])) == ["000003"]
    # a caldeira do edital 4 está só nos itens: vale o achado da busca do PNCP
    achados = {"caldeira": [eds[3]["numeroControlePNCP"]]}
    assert ids(be.filtrar_por_palavra_chave(eds, ["caldeira"], achados)) == ["000001", "000004"]
    # 27/12: a busca do PNCP exige todas as palavras; termo de várias palavras também é procurado (só "ti" curto não)
    assert be.termos_para_buscar(["caldeira", "material de limpeza", "ti"]) == ["caldeira", "material de limpeza"]


def test_ainda_abertas_ordena_pelo_prazo_e_resume_so_com_numeros():
    tz = be.timezone(be.timedelta(hours=-3))
    agora = be.datetime(2026, 12, 7, 7, tzinfo=tz)  # segunda, rodada da manhã
    eds = [_edital(1, "a", dataEncerramentoProposta="2026-12-20T10:00:00"), _edital(2, "b", dataEncerramentoProposta="2026-12-08T10:00:00"),
           _edital(3, "c", dataEncerramentoProposta="2026-12-01T10:00:00"), _edital(4, "d")]
    abertas = be.ainda_abertas(eds, agora)
    assert [e["objetoCompra"] for e in abertas] == ["b", "a"]
    assert be.montar_resumo_abertas(abertas, agora) == ["2 licitações ainda abertas no seu filtro", "1 encerra nos próximos 3 dias",
                                                        "a próxima encerra em 08/12"]
    assert be.montar_resumo_abertas([], agora) is None
    assert be.deve_mandar_abertas(False, agora)
    assert not be.deve_mandar_abertas(False, agora.replace(hour=12))
    assert not be.deve_mandar_abertas(False, agora + be.timedelta(days=1))
    assert be.deve_mandar_abertas(True, agora + be.timedelta(days=1))
    corpo = be.montar_email_html("Empresa", "caldeira", agora.date(), 0, "https://x", abertas=["2 licitações ainda abertas no seu filtro"])
    assert "Ainda abertas para você" in corpo and "2 licitações ainda abertas" in corpo
    assert "Ainda abertas" not in be.montar_email_html("Empresa", "caldeira", agora.date(), 0, "https://x")


@pytest.fixture(autouse=True)
def _sem_busca_pncp_ao_vivo(monkeypatch):
    # main() chama a busca do PNCP por termo; nos testes, sem rede.
    monkeypatch.setattr(be, "buscar_achados_pncp", lambda termos, ufs: {})



def test_uf_que_o_pncp_nao_respondeu_usa_a_coleta_gravada(monkeypatch):
    linha = {"chave": "11222333000181-1-000012/2026", "dado": {"objeto": "Papel sulfite", "orgao": "ORGAO", "uf": "AM",
             "publicacao": "2026-12-18T09:00:00", "encerramento": "2027-01-20T09:00:00", "numeroControlePNCP": "11222333000181-1-000012/2026"}}
    pedidos = []
    def get_json(caminho):
        pedidos.append(caminho)
        return [linha] if "not.like.fonte" in caminho and "chave=gt." not in caminho else []
    def buscar(uf):
        if uf == "AM":
            raise be.urllib.error.URLError("timed out")
        return [_edital(1, "Papel", uf="SP")]
    monkeypatch.setattr(be, "_get_json", get_json)
    monkeypatch.setattr(be, "buscar_todos_editais", buscar)
    monkeypatch.setattr(be.time, "sleep", lambda s: None)
    pool = be.buscar_pool_por_uf(["AM", "SP"])
    assert [e["numeroControlePNCP"] for e in pool["AM"]] == ["11222333000181-1-000012/2026"] and len(pool["SP"]) == 1
    assert be.filtrar_por_palavra_chave(be.filtrar_por_uf_exata(pool["AM"], ["AM"]), ["papel"]) == pool["AM"]
    assert all("uf=eq.SP" not in p for p in pedidos)  # UF que respondeu nao usa a reserva
    def sem_banco(caminho):
        raise RuntimeError("fora do ar")
    monkeypatch.setattr(be, "_get_json", sem_banco)
    assert be.buscar_pool_por_uf(["AM"]) == {"AM": []}


def test_busca_por_termo_tenta_de_novo_uma_vez_no_timeout(monkeypatch):
    chamadas = []
    monkeypatch.setattr(be.time, "sleep", lambda s: None)
    def urlopen(req, timeout=None):
        chamadas.append(1)
        raise be.urllib.error.URLError("timed out")
    monkeypatch.setattr(be.urllib.request, "urlopen", urlopen)
    assert _buscar_achados_de_verdade(["caldeira"], ["AM"]) == {"caldeira": []}
    assert len(chamadas) == 2


_buscar_achados_de_verdade = be.buscar_achados_pncp  # o ajuste automático abaixo troca pela versão sem rede


def test_busca_pncp_tenta_de_novo_no_429_e_para_no_limite_de_tempo(monkeypatch):
    esperas, chamadas = [], []
    monkeypatch.setattr(be.time, "sleep", esperas.append)

    class Resposta:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return json.dumps({"items": [{"numero_controle_pncp": "N-1"}]}).encode()

    def urlopen(req, timeout=None):
        chamadas.append(req.full_url)
        if len(chamadas) == 1:
            raise be.urllib.error.HTTPError(req.full_url, 429, "Too Many Requests", {}, None)
        return Resposta()
    monkeypatch.setattr(be.urllib.request, "urlopen", urlopen)
    assert _buscar_achados_de_verdade(["caldeira"], ["AM"]) == {"caldeira": ["N-1"]}
    assert len(chamadas) == 2 and esperas[0] == 2 and "ufs=AM" in chamadas[0]
    # sem tempo: não consulta nada, avisa e devolve vazio (o boletim segue)
    chamadas.clear()
    assert _buscar_achados_de_verdade(["caldeira", "pneu"], ["AM", "RR"], orcamento_min=0) == {"caldeira": [], "pneu": []}
    assert chamadas == []


def test_boletim_por_email_so_lista_edital_aberto_ou_futuro():
    # 02/12 (dono): o SESC/AM saía no boletim com a abertura já passada. Fora do PNCP o encerramento é a abertura.
    import boletim_editais as b
    from datetime import datetime, timedelta, timezone
    agora = datetime(2026, 12, 2, 10, 0, tzinfo=timezone(timedelta(hours=-3)))
    pub = "2026-12-01T09:00:00"
    aberto = {"dataPublicacaoPncp": pub, "dataEncerramentoProposta": "2026-12-10T10:00:00"}
    encerrado = {"dataPublicacaoPncp": pub, "dataEncerramentoProposta": "2026-12-01T18:00:00"}
    abertura_passada = {"dataPublicacaoPncp": pub, "dataEncerramentoProposta": "2026-10-07", "fonte": "SESC/AM"}
    abertura_hoje = {"dataPublicacaoPncp": pub, "dataEncerramentoProposta": "2026-12-02", "fonte": "SESC/AM"}
    sem_prazo_recente = {"dataPublicacaoPncp": pub, "dataEncerramentoProposta": None}
    sem_prazo_velho = {"dataPublicacaoPncp": "2026-11-01T09:00:00", "dataEncerramentoProposta": None}
    sem_data = {"dataEncerramentoProposta": None}
    editais = [aberto, encerrado, abertura_passada, abertura_hoje, sem_prazo_recente, sem_prazo_velho, sem_data]
    assert b.filtrar_por_publicacao_recente(editais, agora=agora) == [aberto, abertura_hoje, sem_prazo_recente]


def test_boletim_por_email_usa_o_prazo_efetivo_da_fonte_extra():
    # Mesma regra de prazoEfetivo() do painel: sem fim de propostas, vale a abertura/sessao.
    import boletim_editais as b
    from datetime import datetime, timedelta, timezone
    agora = datetime(2026, 12, 2, 10, 0, tzinfo=timezone(timedelta(hours=-3)))
    sessao_passada = b.edital_fora_do_pncp({"publicacao": "2026-12-01", "encerramento": None, "dataSessao": "2026-11-19"})
    sessao_futura = b.edital_fora_do_pncp({"publicacao": "2026-12-01", "encerramento": None, "dataSessao": "2026-12-09"})
    assert b.filtrar_por_publicacao_recente([sessao_passada, sessao_futura], agora=agora) == [sessao_futura]


def test_conferir_achados_so_aceita_termo_no_texto_ou_no_nome_de_um_item():
    # 09/12: "evento" trazia "eventual aquisição de material permanente" (a busca do PNCP corta a palavra no radical).
    pool = {"AM": [
        {"numeroControlePNCP": "A", "objetoCompra": "Locação de estrutura para eventos"},
        {"numeroControlePNCP": "B", "objetoCompra": "Registro de preço para eventual aquisição de material permanente"},
        {"numeroControlePNCP": "C", "objetoCompra": "Eventual contratação sob demanda"},
        {"numeroControlePNCP": "D", "objetoCompra": "Eventual fornecimento de materiais"},
        {"numeroControlePNCP": "E", "objetoCompra": "Eventual fornecimento de EPI e material de limpeza"},
    ]}
    # E: 1 item de evento entre 10 de outra coisa fica de fora (Nova Olinda do Norte, 09/12).
    nomes = {"B": "Câmara para conservação | Mesa de escritório", "C": "TENDAS PARA EVENTOS | Palco",
             "E": "TENDAS PARA EVENTOS | " + " | ".join(["Luva de raspa"] * 9)}

    def ler(numero):
        if numero == "D":
            raise OSError("PNCP fora do ar")
        return nomes.get(numero, "")

    achados = {"evento": ["A", "B", "C", "D", "E", "FORA-DO-POOL"]}
    assert be.conferir_achados(achados, pool, ler_nomes=ler) == {"evento": ["A", "C"]}


def test_conferir_achados_aceita_item_minoritario_com_a_expressao_inteira_do_cliente():
    # 27/12, RYMO (AM): papel sulfite A4 era 3 de 74 itens de São Gabriel da Cachoeira e saía pela regra dos 20%.
    pool = {"AM": [
        {"numeroControlePNCP": "A", "objetoCompra": "Eventual aquisição de itens para a rede municipal de ensino"},
        {"numeroControlePNCP": "B", "objetoCompra": "Registro de preço para material permanente da saúde"},
    ]}
    nomes = {"A": "Papel sulfite A4, 75 g/m², resma com 500 folhas | " + " | ".join(["Arroz tipo 1"] * 70),
             "B": "Mesa de Escritório Especificação técnica: MATERIAL MDF | " + " | ".join(["Maca hospitalar"] * 69)}
    achados = {"papel sulfite": ["A"], "material de escritório": ["B"]}
    assert be.conferir_achados(achados, pool, ler_nomes=nomes.get) == {"papel sulfite": ["A"], "material de escritório": []}


# ---- Agenda: boletim só de segunda a sexta, sem rodada atrasada nem repetida (dono, 14/12/2026) ----
def _br(*a):
    return be.datetime(*a, tzinfo=be.FUSO_BRASILIA)


def test_sabado_e_domingo_nao_tem_boletim_nem_manual():
    assert "fim de semana" in be.motivo_para_pular(_br(2026, 12, 12, 0, 12))  # sexta 17h que o GitHub soltou no sábado
    assert "fim de semana" in be.motivo_para_pular(_br(2026, 12, 13, 10), automatica=False)


def test_feriado_pula():
    assert "Natal" in be.motivo_para_pular(_br(2026, 12, 25, 6), "Natal")


def test_rodada_automatica_de_madrugada_ou_repetida_pula_e_manual_passa():
    assert "madrugada" in be.motivo_para_pular(_br(2026, 12, 15, 0, 30))
    assert "06:20" in be.motivo_para_pular(_br(2026, 12, 15, 8), ultima_rodada=_br(2026, 12, 15, 6, 20))
    assert be.motivo_para_pular(_br(2026, 12, 15, 12, 20), ultima_rodada=_br(2026, 12, 15, 6, 20)) is None
    assert be.motivo_para_pular(_br(2026, 12, 15, 0, 30), ultima_rodada=_br(2026, 12, 15, 0, 10), automatica=False) is None
    assert be.motivo_para_pular(_br(2026, 12, 14, 6, 20)) is None


# ---- Auditoria 14/12: o dia do e-mail = o dia do painel (bolListaDaVisao), Vencendo à parte, sem envio repetido ----
def test_dia_do_email_so_tem_publicados_no_dia_sem_vencendo_e_sem_repetido():
    agora = _br(2026, 12, 14, 12, 20)
    dia = agora.date()
    hoje_longe = _edital(1, "a", dataPublicacaoPncp="2026-12-14T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    hoje_sem_prazo = _edital(2, "b", dataPublicacaoPncp="2026-12-14T08:00:00")
    hoje_vence_3 = _edital(3, "c", dataPublicacaoPncp="2026-12-14T09:00:00", dataEncerramentoProposta="2026-12-17T10:00:00")
    ontem = _edital(4, "d", dataPublicacaoPncp="2026-12-13T16:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    # 02:00 UTC do dia 14 = 23:00 do dia 13 em Brasília: é do dia 13 (o runner roda em UTC).
    utc_madrugada = _edital(5, "e", dataPublicacaoPncp="2026-12-14T02:00:00Z")
    antigo_vence_hoje = _edital(6, "f", dataPublicacaoPncp="2026-12-01T09:00:00", dataEncerramentoProposta="2026-12-14T18:00:00")
    encerrado = _edital(7, "g", dataPublicacaoPncp="2026-12-14T07:00:00", dataEncerramentoProposta="2026-12-14T10:00:00")
    eds = [hoje_longe, hoje_sem_prazo, hoje_vence_3, ontem, utc_madrugada, antigo_vence_hoje, encerrado, dict(hoje_longe)]
    assert [e["objetoCompra"] for e in be.editais_do_dia(eds, {dia}, agora)] == ["a", "b"]
    vencendo = be.editais_vencendo(eds, agora)
    assert [e["objetoCompra"] for e in vencendo] == ["c", "f"]
    assert be.montar_resumo_vencendo(vencendo, agora) == ["2 licitações do seu filtro vencem nos próximos 7 dias", "1 vence hoje"]
    assert be.montar_resumo_vencendo([], agora) is None


def test_edicao_da_segunda_cobre_o_fim_de_semana_e_a_do_dia_seguinte_cobre_o_feriado():
    d = be.date
    assert be.dias_da_edicao(d(2026, 12, 14), {}) == {d(2026, 12, 12), d(2026, 12, 13), d(2026, 12, 14)}  # segunda
    assert be.dias_da_edicao(d(2026, 12, 15), {}) == {d(2026, 12, 15)}  # terça: só o dia
    natal = {d(2026, 12, 25): "Natal"}  # sexta: a segunda 28/12 cobre sexta, sábado, domingo e segunda
    assert be.dias_da_edicao(d(2026, 12, 28), natal) == {d(2026, 12, 25), d(2026, 12, 26), d(2026, 12, 27), d(2026, 12, 28)}


# ---- Auditoria 26/12 (E1): o publicado depois da última rodada e o diário lido com atraso entram na próxima edição ----
def _pub(n, publicacao, **extra):
    return _edital(n, "Papel " + str(n), **{"dataPublicacaoPncp": publicacao, "dataEncerramentoProposta": "2027-01-30T10:00:00", **extra})


def test_publicado_ontem_nao_avisado_entra_hoje_e_ja_avisado_nao_repete():
    agora = _br(2026, 12, 16, 6, 20)  # quarta
    dias = be.dias_da_edicao(agora.date(), {})
    noite = _pub(1, "2026-12-15T21:40:00")  # depois da rodada das 17:20; a das 22:20 foi cortada
    avisado = _pub(2, "2026-12-15T10:00:00")
    anteontem = _pub(3, "2026-12-14T21:00:00")  # PNCP: só recupera D-1
    vence_logo = _pub(4, "2026-12-15T22:00:00", dataEncerramentoProposta="2026-12-18T10:00:00")
    hoje = _pub(5, "2026-12-16T05:00:00")
    eds = [noite, avisado, anteontem, vence_logo, hoje]
    vistos = {avisado["numeroControlePNCP"]}
    assert [e["objetoCompra"] for e in be.editais_do_dia(eds, dias, agora, vistos)] == ["Papel 1", "Papel 5"]
    assert [e["objetoCompra"] for e in be.editais_do_dia(eds, dias, agora)] == ["Papel 5"], "sem histórico, só o dia"
    # Vencendo continua só no bloco vermelho, mesmo atrasado.
    assert [e["objetoCompra"] for e in be.editais_vencendo(eds, agora)] == ["Papel 4"]


def test_aviso_de_diario_com_data_de_dois_dias_atras_entra():
    agora = _br(2026, 12, 16, 12, 20)  # quarta
    dias = be.dias_da_edicao(agora.date(), {})
    diario = _pub(1, "2026-12-14", fonte="Diário AM", fonteId="diario-am")
    diario_velho = _pub(2, "2026-12-12", fonte="Diário AM", fonteId="diario-am")  # D-4: fora
    portal = _pub(3, "2026-12-14T10:00:00", fonte="Portal X", fonteId="portalx")  # portal comum: só D-1
    assert [e["objetoCompra"] for e in be.editais_do_dia([diario, diario_velho, portal], dias, agora, set())] == ["Papel 1"]


def test_fim_de_semana_e_feriado_acumulam_e_a_sexta_a_noite_volta_na_segunda():
    d = be.date
    agora = _br(2026, 12, 28, 6, 20)  # segunda depois do Natal (sexta 25/12)
    dias = be.dias_da_edicao(agora.date(), {d(2026, 12, 25): "Natal"})
    eds = [_pub(1, "2026-12-24T22:00:00"), _pub(2, "2026-12-25T09:00:00"), _pub(3, "2026-12-26T09:00:00"),
           _pub(4, "2026-12-27T09:00:00"), _pub(5, "2026-12-28T05:00:00"), _pub(6, "2026-12-23T22:00:00")]
    # Véspera (24/12) à noite não foi avisada: volta. 23/12 fica fora (D-1 conta a partir do primeiro dia da edição).
    assert [e["objetoCompra"] for e in be.editais_do_dia(eds, dias, agora, set())] == ["Papel 1", "Papel 2", "Papel 3", "Papel 4", "Papel 5"]


def test_rodada_da_noite_perdida_entra_na_edicao_seguinte_sem_email_duplicado(monkeypatch):
    noite = _pub(1, "2026-12-15T21:40:00")
    historico = {"empresa:e1": []}
    edicoes, enviados = _rodar_main(monkeypatch, [noite], historico, _br(2026, 12, 16, 6, 20))
    assert edicoes == [(be.date(2026, 12, 16), 1, "empresa:e1")] and enviados == [(1, 0, 1101, 1)]
    # Rodada das 12:20: já avisado nesta edição, não manda de novo e a edição segue com ele.
    assert _rodar_main(monkeypatch, [noite], historico, _br(2026, 12, 16, 12, 20)) == ([], [])
    # Dia seguinte: está no histórico de vistos, não volta.
    assert _rodar_main(monkeypatch, [noite], historico, _br(2026, 12, 17, 6, 20)) == ([], [])


def test_historico_indisponivel_nao_envia_a_rodada(monkeypatch):
    # Histórico vazio por falha faria todo cliente parecer novo e reenviaria o dia e os atrasados de D-1.
    def falha(req, timeout=None):
        raise OSError("Supabase fora do ar")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "x")
    monkeypatch.setattr(be.urllib.request, "urlopen", falha)
    assert be.carregar_historico() is None
    monkeypatch.setattr(be, "carregar_historico", lambda: None)
    monkeypatch.setattr(be, "montar_lista_destinatarios", lambda: pytest.fail("não pode seguir sem histórico"))
    be.main()


def test_conferencia_dos_itens_acima_do_teto_vale_pelo_texto_e_nao_some(monkeypatch):
    monkeypatch.setattr(be, "MAX_CONFERIR_ITENS", 1)
    pool = {"AM": [{"numeroControlePNCP": "A", "objetoCompra": "Mesa"},
                   {"numeroControlePNCP": "B", "objetoCompra": "Locação de estrutura para eventos"},
                   {"numeroControlePNCP": "C", "objetoCompra": "Material diverso"}]}
    lidos = []
    ler = lambda n: lidos.append(n) or "TENDA PARA EVENTOS"
    # A foi conferido nos itens; B passou do teto mas tem o termo no objeto; C passou do teto e não tem: fica de fora.
    assert be.conferir_achados({"evento": ["A", "B", "C"]}, pool, ler_nomes=ler) == {"evento": ["A", "B"]}
    assert lidos == ["A"]


def test_email_mostra_vencendo_em_bloco_vermelho_separado_da_contagem_do_dia():
    agora = _br(2026, 12, 14, 12, 20)
    vencendo = ["3 licitações do seu filtro vencem nos próximos 7 dias"]
    corpo = be.montar_email_html("HCM", "papel", agora.date(), 2, "https://x", None, None, None, vencendo)
    assert "Chegaram 2 novas licitações" in corpo and "Vencendo nos próximos 7 dias" in corpo and be.VERMELHO in corpo
    assert corpo.index("Chegaram 2") < corpo.index("Vencendo nos próximos")
    texto = be.montar_email_texto("HCM", "papel", agora.date(), 2, "https://x", None, None, None, vencendo)
    assert "VENCENDO NOS PRÓXIMOS 7 DIAS: 3 licitações" in texto
    assert "Vencendo" not in be.montar_email_html("HCM", "papel", agora.date(), 2, "https://x")


def _rodar_main(monkeypatch, pool, historico, agora, falha_envio=False):
    monkeypatch.setattr(be, "montar_lista_destinatarios", lambda: [
        {"id": "c1", "nome": "HCM", "email": "dono@example.invalid", "ufs": ["AM"], "palavras_chave": ["papel"], "whatsapp": None,
         "chave_historico": "empresa:e1"}])
    monkeypatch.setattr(be, "agora_brasilia", lambda: agora)
    monkeypatch.setattr(be, "carregar_historico", lambda: historico)
    monkeypatch.setattr(be, "salvar_historico", lambda h: None)
    monkeypatch.setattr(be, "registrar_log_boletim", lambda *a, **k: None)
    monkeypatch.setattr(be, "carregar_prospecta", lambda: {})
    monkeypatch.setattr(be, "carregar_cabecalhos", lambda ids, hoje=None: {})
    monkeypatch.setattr(be, "e_rodada_dos_jornais", lambda agora=None: False)
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": list(pool)})
    edicoes, enviados = [], []
    monkeypatch.setattr(be, "registrar_edicao", lambda d, dia, eds, filtro_id, *a: edicoes.append((dia, len(eds), filtro_id)) or 1101)

    def enviar(email, nome, eds, filtro, filtro_id, cab, abertas, vencendo, total_dia, alteracoes=None):
        if falha_envio:
            raise RuntimeError("ZeptoMail fora do ar")
        enviados.append((len(eds), len(vencendo or []), cab["numero"], total_dia))
    monkeypatch.setattr(be, "enviar_email", enviar)
    be.main()
    return edicoes, enviados


def test_edicao_grava_a_contagem_do_dia_e_rodada_repetida_nao_manda_de_novo(monkeypatch):
    agora = _br(2026, 12, 15, 12, 20)  # terça
    hoje = _edital(1, "Papel A4", dataPublicacaoPncp="2026-12-15T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    ontem = _edital(2, "Papel toalha", dataPublicacaoPncp="2026-12-14T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    vence = _edital(3, "Papel kraft", dataPublicacaoPncp="2026-12-15T09:00:00", dataEncerramentoProposta="2026-12-17T10:00:00")
    # Já recebeu boletim antes (sem o resumo "Ainda abertas"); o de ontem já foi avisado ontem e não volta (E1, 26/12).
    historico = {"empresa:e1": [ontem["numeroControlePNCP"]]}
    edicoes, enviados = _rodar_main(monkeypatch, [hoje, ontem, vence, dict(hoje)], historico, agora)
    assert edicoes == [(agora.date(), 1, "empresa:e1")] and enviados == [(1, 1, 1101, 1)]
    # Mesma rodada de novo (manual, atrasada às 22h): nada novo no dia, nenhum e-mail nem edição regravada.
    edicoes, enviados = _rodar_main(monkeypatch, [hoje, ontem, vence], historico, agora.replace(hour=22))
    assert edicoes == [] and enviados == []
    # Entrou edital novo no dia: o e-mail conta só o novo; a edição acumula o dia inteiro (o "· N" do painel).
    novo = _edital(4, "Papel ofício", dataPublicacaoPncp="2026-12-15T15:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    edicoes, enviados = _rodar_main(monkeypatch, [hoje, novo, vence], historico, agora.replace(hour=17))
    assert edicoes == [(agora.date(), 2, "empresa:e1")] and enviados == [(1, 1, 1101, 2)]
    # Dia seguinte: edição nova, só com o publicado nele; o de ontem não volta.
    edicoes, enviados = _rodar_main(monkeypatch, [hoje, novo], historico, _br(2026, 12, 16, 12, 20))
    assert edicoes == [] and enviados == []


def test_dia_sem_edital_publicado_nao_manda_e_falha_de_envio_nao_marca_como_enviado(monkeypatch):
    agora = _br(2026, 12, 3, 12, 20)
    antigo = _edital(1, "Papel A4", dataPublicacaoPncp="2026-12-01T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    historico = {"empresa:e1": []}
    assert _rodar_main(monkeypatch, [antigo], historico, agora) == ([], [])  # dia 03/12 com 0 publicados: sem "Boletim · 12"
    # 26/12 (boletim 3x ao dia): dia vazio não manda aviso "nenhuma" em rodada nenhuma.
    assert _rodar_main(monkeypatch, [antigo], historico, agora.replace(hour=18)) == ([], [])
    assert _rodar_main(monkeypatch, [antigo], historico, agora.replace(hour=22)) == ([], [])
    agora = _br(2026, 12, 4, 12, 20)
    historico = {"empresa:e1": []}
    hoje = _edital(2, "Papel A4", dataPublicacaoPncp="2026-12-04T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    _rodar_main(monkeypatch, [hoje], historico, agora, falha_envio=True)
    assert "enviado:empresa:e1" not in historico
    assert _rodar_main(monkeypatch, [hoje], historico, agora.replace(hour=17))[1] == [(1, 0, 1101, 1)]


def test_tres_rodadas_no_dia_mandam_so_o_novo_e_gravam_logo_apos_o_envio(monkeypatch):
    # Boletim 3x ao dia (26/12): 7h, 13h e 18h. Cada e-mail só com o que entrou desde o anterior; rodada sem novo, sem e-mail.
    agora = _br(2026, 12, 15, 7)
    pub = lambda n, hora: _edital(n, "Papel " + str(n), dataPublicacaoPncp="2026-12-15T" + hora,
                                  dataEncerramentoProposta="2026-12-30T10:00:00")
    a, b, c, d = pub(1, "06:30:00"), pub(2, "10:00:00"), pub(3, "15:00:00"), pub(4, "19:00:00")
    historico = {"empresa:e1": []}
    assert _rodar_main(monkeypatch, [a], historico, agora)[1] == [(1, 0, 1101, 1)]
    assert _rodar_main(monkeypatch, [a], historico, agora) == ([], [])
    assert _rodar_main(monkeypatch, [a, b], historico, agora.replace(hour=13))[1] == [(1, 0, 1101, 2)]
    assert _rodar_main(monkeypatch, [a, b, c], historico, agora.replace(hour=18))[1] == [(1, 0, 1101, 3)]
    assert len(historico["enviado:empresa:e1"]["numeros"]) == 3
    # Gravação do histórico: sem envio só a do fim; com envio também logo após o e-mail (job que cai não repete).
    gravacoes = []
    monkeypatch.setattr(be, "salvar_historico", lambda h: gravacoes.append(1))
    be.main()
    assert len(gravacoes) == 1
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [a, b, c, d]})
    gravacoes.clear()
    be.main()
    assert len(gravacoes) == 2 and len(historico["enviado:empresa:e1"]["numeros"]) == 4


def test_primeiro_boletim_manda_resumo_mesmo_sem_edital_no_dia(monkeypatch):
    agora = _br(2026, 12, 15, 12, 20)
    antigo = _edital(1, "Papel A4", dataPublicacaoPncp="2026-12-01T09:00:00", dataEncerramentoProposta="2026-12-30T10:00:00")
    edicoes, enviados = _rodar_main(monkeypatch, [antigo], {}, agora)
    assert enviados == [(0, 0, 1101, 0)]


def test_todo_segmento_do_cadastro_gera_boletim():
    # Segmento sem palavra de busca no cadastro = cliente aprovado que nunca recebe e-mail (era o caso de ESPECIALIZADOS).
    import pathlib
    import re
    from boletim_editais import SEGMENTO_PARA_PALAVRAS_CHAVE
    html = (pathlib.Path(__file__).parent.parent / "cadastro.html").read_text(encoding="utf-8")
    segmentos = re.findall(r'"([^"]+)"', re.search(r"const SEGMENTOS_CADASTRO = \[(.*?)\];", html, re.S).group(1))
    assert len(segmentos) > 30
    assert [s for s in segmentos if not SEGMENTO_PARA_PALAVRAS_CHAVE.get(s)] == []
    assert "estados_interesse.length === 0" in html


def test_pncp_mudo_para_de_insistir_e_usa_a_coleta_nas_demais_ufs(monkeypatch):
    # 27 UFs tentando ~3 min cada passariam dos 60 min do job: depois de 2 falhas seguidas vai direto à coleta gravada.
    consultadas = []

    def mudo(uf):
        consultadas.append(uf)
        raise be.urllib.error.URLError("timed out")

    linha = {"chave": "1", "dado": {"numeroControlePNCP": "1", "objeto": "Papel", "valorTotalEstimado": 50000, "esferaId": "M"}}
    revogado = {"chave": "2", "dado": {"numeroControlePNCP": "2", "objeto": "Papel", "situacaoCompraNome": "Revogada"}}
    monkeypatch.setattr(be, "buscar_todos_editais", mudo)
    monkeypatch.setattr(be, "_get_json", lambda caminho: [] if "chave=gt." in caminho else [linha, revogado])
    monkeypatch.setattr(be, "somar_fontes_fora_pncp", lambda pool, ufs: pool)
    monkeypatch.setattr(be.time, "sleep", lambda s: None)
    pool = be.buscar_pool_por_uf(["AC", "AL", "AM", "AP"])
    assert consultadas == ["AC", "AL"]
    assert [[e["numeroControlePNCP"] for e in pool[uf]] for uf in pool] == [["1"]] * 4
    assert pool["AP"][0]["valorTotalEstimado"] == 50000 and pool["AP"][0]["orgaoEntidade"]["esferaId"] == "M"


# ---- Bloco "Alterações" (26/12) ----
def _ed_alt(n, fim="2026-12-30T10:00:00", situacao="Divulgada no PNCP", atualizacao="2026-12-10T08:00:00", **extra):
    return _edital(n, "Papel A4 para secretarias", dataPublicacaoPncp="2026-12-10T09:00:00", dataEncerramentoProposta=fim,
                   situacaoCompraNome=situacao, dataAtualizacao=atualizacao, **extra)


def test_tipo_da_alteracao_cada_mudanca_e_campo_vazio_nao_conta():
    base = be.estado_do_edital(_ed_alt(1))
    t = lambda **k: be.tipo_da_alteracao(base, be.estado_do_edital(_ed_alt(1, **k)))
    assert t() is None
    assert t(fim="2027-01-05T10:00:00") == "Prorrogado"
    assert t(fim="2026-12-28T10:00:00") == "Data alterada"
    assert t(situacao="Suspensa", fim="2027-01-05T10:00:00") == "Suspenso"  # situação parada vence a data
    assert t(situacao="Revogada") == "Revogado" and t(situacao="Anulada") == "Anulado"
    assert t(atualizacao="2026-12-20T08:00:00") == "Retificado"
    # Coleta de reserva não traz situação nem atualização: não é alteração.
    assert t(situacao=None, atualizacao=None) is None
    # Já estava suspensa e continua: não repete.
    assert be.tipo_da_alteracao(be.estado_do_edital(_ed_alt(1, situacao="Suspensa")), be.estado_do_edital(_ed_alt(1, situacao="Suspensa"))) is None
    assert be.tipo_da_alteracao(None, base) is None


def test_alteracoes_so_do_recebido_no_filtro_e_retrato_novo():
    agora = _br(2026, 12, 26, 12, 20)
    recebido, nao_recebido, fora_filtro = _ed_alt(1), _ed_alt(2), _ed_alt(3)
    retrato = {n["numeroControlePNCP"]: be.estado_do_edital(n) for n in (recebido, fora_filtro)}
    prorrogado = dict(recebido, dataEncerramentoProposta="2027-01-08T10:00:00")
    no_pool = {e["numeroControlePNCP"] for e in (prorrogado, nao_recebido, fora_filtro)}
    recebidos = {recebido["numeroControlePNCP"], fora_filtro["numeroControlePNCP"]}
    alt, novo = be.alteracoes_do_cliente([prorrogado, dict(nao_recebido, situacaoCompraNome="Suspensa")], no_pool, recebidos,
                                         retrato, agora, ler_fora=lambda ns: pytest.fail("nada sumiu do pool"))
    assert alt == [{"tipo": "Prorrogado", "orgao": "Prefeitura", "objeto": "Papel A4 para secretarias", "de": "30/12/2026",
                    "para": "08/01/2027", "link": "https://pncp.gov.br/app/editais/11222333000181/2026/1"}]
    # Fora do filtro agora (cliente mudou o filtro): sai do retrato. O retrato guarda o estado novo: não repete.
    assert set(novo) == {recebido["numeroControlePNCP"]}
    alt2, _ = be.alteracoes_do_cliente([prorrogado], no_pool, recebidos, novo, agora)
    assert alt2 == []


def test_alteracao_de_edital_que_saiu_do_pool_vem_do_monitor():
    agora = _br(2026, 12, 26, 12, 20)
    sumiu, velho, perdido = _ed_alt(5), _ed_alt(6, fim="2026-12-01T10:00:00"), _ed_alt(7)
    retrato = {e["numeroControlePNCP"]: be.estado_do_edital(e) for e in (sumiu, velho, perdido)}
    pedidos = []

    def ler_fora(ns):
        pedidos.append(sorted(ns))
        return {sumiu["numeroControlePNCP"]: dict(sumiu, situacaoCompraNome="Revogada")}
    alt, novo = be.alteracoes_do_cliente([], set(), set(retrato), retrato, agora, ler_fora)
    assert pedidos == [sorted(retrato)] and [a["tipo"] for a in alt] == ["Revogado"] and alt[0]["de"] == ""
    # Sem fonte: o que vence há pouco continua guardado; o vencido há mais de 7 dias é esquecido.
    assert set(novo) == {sumiu["numeroControlePNCP"], perdido["numeroControlePNCP"]}
    # Monitor fora do ar não derruba o boletim.
    alt, _ = be.alteracoes_do_cliente([], set(), set(retrato), retrato, agora, lambda ns: 1 / 0)
    assert alt == []


def test_ler_estado_fora_do_pool_valida_numero_e_junta_coleta(monkeypatch):
    caminhos = []

    def get(caminho):
        caminhos.append(caminho)
        if caminho.startswith("operacao_monitor_processos"):
            return [{"numero_controle_pncp": "11222333000181-1-000005/2026", "situacao": "Revogada", "encerramento": "2026-12-30T13:00:00+00:00",
                     "verificado_em": "2026-12-26T10:00:00+00:00", "atualizacao": "2026-12-26T09:00:00"}]
        return [{"chave": "11222333000181-1-000005/2026", "objeto": "Papel", "orgao": "Prefeitura X"}]
    monkeypatch.setattr(be, "_get_json", get)
    saida = be.ler_estado_fora_do_pool(["11222333000181-1-000005/2026", "fonte:x:1", "1)&x=1"])
    assert "fonte" not in caminhos[0] and "x=1" not in caminhos[0] and "11222333000181-1-000005%2F2026" in caminhos[0]
    e = saida["11222333000181-1-000005/2026"]
    assert e["situacaoCompraNome"] == "Revogada" and e["orgaoEntidade"]["razaoSocial"] == "Prefeitura X"
    assert be.ler_estado_fora_do_pool(["lixo"]) == {} and len(caminhos) == 2


def test_bloco_alteracoes_no_email_depois_do_vencendo_e_escapado():
    alt = [{"tipo": "Prorrogado", "orgao": "<Prefeitura>", "objeto": "Papel", "de": "30/12/2026", "para": "08/01/2027",
            "link": "https://pncp.gov.br/app/editais/1/2026/1"}]
    html = be.montar_email_html("HCM", "papel", be.date(2026, 12, 26), 2, "https://x", None, None, ["2 abertas"], ["1 vence"], alt)
    texto = be.montar_email_texto("HCM", "papel", be.date(2026, 12, 26), 2, "https://x", None, None, ["2 abertas"], ["1 vence"], alt)
    for doc, titulo in ((html, "Alterações em editais que você já recebeu"), (texto, "ALTERAÇÕES EM EDITAIS")):
        assert doc.index("Vencendo" if doc is html else "VENCENDO") < doc.index(titulo) < doc.index("Ainda abertas")
    assert "&lt;Prefeitura&gt;" in html and "<Prefeitura>" not in html and "08/01/2027" in html
    assert "Prorrogado: de 30/12/2026 para 08/01/2027" in texto
    # Sem alteração, nada do bloco; a contagem do dia não muda.
    assert "Alterações" not in be.montar_email_html("HCM", "papel", be.date(2026, 12, 26), 2, "https://x")


def test_main_manda_alteracao_uma_vez_so_e_dia_continua_so_com_publicados(monkeypatch):
    agora = _br(2026, 12, 16, 12, 20)
    antigo = _ed_alt(8)
    historico = {"empresa:e1": [antigo["numeroControlePNCP"]], "retrato:empresa:e1": {antigo["numeroControlePNCP"]: be.estado_do_edital(antigo)},
                 "enviado:empresa:e1": {"dia": "2026-12-16", "numeros": []}}
    capturados = []
    monkeypatch.setattr(be, "montar_email_texto", lambda *a: capturados.append(a) or "")
    monkeypatch.setattr(be, "montar_email_html", lambda *a: "")
    monkeypatch.setattr(be, "enviar_zeptomail", lambda *a: None)
    monkeypatch.setenv("ZEPTOMAIL_TOKEN", "x")
    monkeypatch.setattr(be, "montar_lista_destinatarios", lambda: [
        {"id": "c1", "nome": "HCM", "email": "dono@example.invalid", "ufs": ["AM"], "palavras_chave": ["papel"], "whatsapp": None, "chave_historico": "empresa:e1"}])
    for nome, f in {"agora_brasilia": lambda: agora, "carregar_historico": lambda: historico, "salvar_historico": lambda h: None,
                    "registrar_log_boletim": lambda *a, **k: None, "carregar_prospecta": lambda: {}, "registrar_edicao": lambda *a, **k: 7,
                    "carregar_cabecalhos": lambda ids, hoje=None: {}, "e_rodada_dos_jornais": lambda agora=None: False}.items():
        monkeypatch.setattr(be, nome, f)
    prorrogado = dict(antigo, dataEncerramentoProposta="2027-01-08T10:00:00")
    monkeypatch.setattr(be, "buscar_pool_por_uf", lambda ufs: {"AM": [prorrogado]})
    be.main()
    # Só a alteração dispara o aviso: o dia vai com 0 publicados (o edital antigo não volta como novo).
    assert len(capturados) == 1 and capturados[0][3] == 0 and [a["tipo"] for a in capturados[0][9]] == ["Prorrogado"]
    be.main()
    assert len(capturados) == 1  # rodada seguinte: a mesma alteração não volta


def test_rodada_so_com_alteracoes_nao_diz_nenhuma_licitacao():
    dia = _br(2026, 12, 15, 13).date()
    alt = [{"tipo": "Prorrogado", "orgao": "Prefeitura", "objeto": "Papel", "link": "https://x", "de": "20/12/2026", "para": "30/12/2026"}]
    for corpo in (be.montar_email_html("HCM", "papel", dia, 0, "https://x", alteracoes=alt),
                  be.montar_email_texto("HCM", "papel", dia, 0, "https://x", alteracoes=alt)):
        assert "Atualizações nos editais que você recebeu" in corpo and "Nenhuma licitação nova" not in corpo
    assert "Nenhuma licitação nova publicada hoje" in be.montar_email_texto("HCM", "papel", dia, 0, "https://x")


def test_regressao_troca_pool_para_monitor_nao_vira_retificado():
    # Achado 1 (revisor 26/12): o monitor grava dataAtualizacaoGlobal, outro campo que o dataAtualizacao do pool.
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(1, atualizacao="2026-12-20T10:00:00")
    n = ed["numeroControlePNCP"]
    _, retrato = be.alteracoes_do_cliente([ed], {n}, {n}, None, agora)
    fora = lambda ns: {n: dict(ed, dataAtualizacao="2026-12-22T08:00:00")}
    alt, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)
    assert alt == [] and retrato[n][2:] == ["2026-12-22T08:00:00", "monitor"]
    # Monitor contra monitor também não: dataAtualizacaoGlobal muda com resultado e homologação. Situação ainda conta.
    fora = lambda ns: {n: dict(ed, dataAtualizacao="2026-12-24T08:00:00")}
    assert be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)[0] == []
    fora = lambda ns: {n: dict(ed, situacaoCompraNome="Revogada", dataAtualizacao="2026-12-24T08:00:00")}
    assert [a["tipo"] for a in be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)[0]] == ["Revogado"]
    # Retrato antigo de 3 campos vale como do pool.
    assert be.tipo_da_alteracao(be.estado_do_edital(ed)[:3], be.estado_do_edital(dict(ed, dataAtualizacao="x"))) == "Retificado"


def test_regressao_monitor_usa_so_o_prazo_do_pncp_nunca_o_digitado(monkeypatch):
    # Achado 2: encerramento_propostas pode ter sido editado à mão por outra empresa (Prorrogado falso e vazamento).
    caminhos = []

    def get(caminho):
        caminhos.append(caminho)
        if caminho.startswith("operacao_monitor_processos"):
            return [{"numero_controle_pncp": "11222333000181-1-000005/2026", "encerramento_propostas": "2027-01-05T13:00:00+00:00",
                     "encerramento": "2026-12-30T13:00:00+00:00", "verificado_em": "2026-12-26T10:00:00+00:00"}]
        return []
    monkeypatch.setattr(be, "_get_json", get)
    e = be.ler_estado_fora_do_pool(["11222333000181-1-000005/2026"])["11222333000181-1-000005/2026"]
    assert e["dataEncerramentoProposta"] == "2026-12-30T13:00:00+00:00"
    assert "encerramento_propostas" not in caminhos[0] and "encerramento:retrato->compra->>encerramento" in caminhos[0]
    assert not be.NUMERO_PNCP.fullmatch("11222333000181-1-000005/2026\n")


def test_regressao_rodada_de_reserva_nao_apaga_a_situacao():
    # Achado 3: a coleta de reserva vem sem situação/atualização; o retrato mantém as de antes e a revogação é avisada.
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(1)
    n = ed["numeroControlePNCP"]
    _, retrato = be.alteracoes_do_cliente([ed], {n}, {n}, None, agora)
    reserva = dict(ed, situacaoCompraNome=None, dataAtualizacao=None)
    alt, retrato = be.alteracoes_do_cliente([reserva], {n}, {n}, retrato, agora)
    assert alt == [] and retrato[n] == be.estado_do_edital(ed)
    fora = lambda ns: {n: dict(ed, situacaoCompraNome="Revogada")}
    assert [a["tipo"] for a in be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)[0]] == ["Revogado"]
    # A coleta gravada repassa situação e atualização quando tem.
    conv = be.edital_fora_do_pncp({"numeroControlePNCP": n, "situacaoCompraNome": "Suspensa", "dataAtualizacao": "2026-12-25"})
    assert conv["situacaoCompraNome"] == "Suspensa" and conv["dataAtualizacao"] == "2026-12-25"


def test_bloco_alteracoes_acima_do_limite_diz_quantas_ficaram_de_fora():
    alt = [{"tipo": "Retificado", "orgao": "P", "objeto": "Papel", "link": "https://x/" + str(i)} for i in range(be.LIMITE_ALTERACOES + 5)]
    texto, corpo = be.bloco_alteracoes_texto(alt), be.bloco_alteracoes_html(alt)
    aviso = "E mais 5 alterações em editais que você recebeu; confira cada edital no painel."
    assert aviso in texto and be.URL_AJUSTAR_FILTROS in texto and texto.count("https://x/") == be.LIMITE_ALTERACOES
    assert aviso in corpo and be.URL_AJUSTAR_FILTROS in corpo


def test_regressao_monitor_contra_monitor_30_dias_depois_sai_vazio_e_esquece():
    # Caso E (revisor 26/12): homologação muda dataAtualizacaoGlobal 30 dias depois; não é retificação, e o edital
    # vencido há mais de 7 dias sai do retrato.
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(1, fim="2026-12-30T10:00:00", atualizacao="2026-12-20T10:00:00")
    n = ed["numeroControlePNCP"]
    _, retrato = be.alteracoes_do_cliente([ed], {n}, {n}, None, agora)
    _, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora, lambda ns: {n: dict(ed, dataAtualizacao="2026-12-22T08:00:00")})
    assert retrato[n][3] == "monitor"
    fora = lambda ns: {n: dict(ed, dataAtualizacao="2027-01-20T08:00:00")}
    alt, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora + be.timedelta(days=30), fora)
    assert alt == [] and retrato == {}


def test_regressao_sem_prazo_revogado_pelo_monitor_e_avisado():
    # Caso H (revisor 26/12): edital sem prazo sai do pool por ser revogado; o aviso vem antes de o retrato esquecer.
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(3, fim=None, atualizacao="2026-12-20T10:00:00")
    n = ed["numeroControlePNCP"]
    _, retrato = be.alteracoes_do_cliente([ed], {n}, {n}, None, agora)
    fora = lambda ns: {n: dict(ed, situacaoCompraNome="Revogada")}
    alt, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)
    assert [a["tipo"] for a in alt] == ["Revogado"] and retrato == {}


def test_regressao_vencido_ha_10_dias_revogado_agora_e_avisado():
    # Caso I: vencido há 10 dias e revogado nesta rodada: avisa e só então esquece.
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(4, fim="2026-12-16T10:00:00", atualizacao="2026-12-10T10:00:00")
    n = ed["numeroControlePNCP"]
    retrato = {n: ["2026-12-16T10:00:00", "Divulgada no PNCP", "2026-12-10T10:00:00", "monitor"]}
    fora = lambda ns: {n: dict(ed, situacaoCompraNome="Revogada")}
    alt, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora, fora)
    assert [a["tipo"] for a in alt] == ["Revogado"] and retrato == {}


def test_sem_prazo_e_situacao_aberta_fica_no_retrato_pelo_monitor():
    agora = _br(2026, 12, 26, 9)
    ed = _ed_alt(5, fim=None, atualizacao="2026-12-20T10:00:00")
    n = ed["numeroControlePNCP"]
    _, retrato = be.alteracoes_do_cliente([ed], {n}, {n}, None, agora)
    alt, retrato = be.alteracoes_do_cliente([], set(), {n}, retrato, agora, lambda ns: {n: ed})
    assert alt == [] and n in retrato


# ---- Auditoria 27/12: filtros do jornal/boletim, recorte do jornal, revogada/suspensa e fuso ----
def test_excluir_e_limitar_por_palavra_inteira_com_plural():
    ed = lambda obj: {"objetoCompra": obj}
    assert be._passa_no_jornal(ed("Material hospitalar"), {"excluir": "ar"}), "'ar' não é pedaço de 'hospitalar'"
    assert not be._passa_no_jornal(ed("Aquisição de ar condicionado"), {"excluir": "ar"})
    assert not be._passa_no_jornal(ed("Aquisição de pneu aro 15"), {"excluir": "pneus"}), "plural exclui o singular"
    # Regra do dono: palavra inteira. "mão de obra" tem a palavra "obra", então excluir "obra" tira também.
    assert not be._passa_no_jornal(ed("Contratação de mão de obra"), {"excluir": "obra"})
    assert be._passa_no_jornal(ed("Serviço de manobra"), {"excluir": "obra"})
    assert be._passa_no_jornal(ed("Aquisição de pneu aro 15"), {"limitar": "pneus"}), "limitar aceita o plural"
    assert not be._passa_no_jornal(ed("Aquisição de pneu aro 15"), {"limitar": "pneus, câmara"})


def test_regra_de_palavras_igual_a_do_node():
    import shutil
    import subprocess
    if not shutil.which("node"):
        pytest.skip("sem node")
    casos = [["Material hospitalar", "ar"], ["Aquisição de pneu aro 15", "pneus"], ["Contratação de mão de obra", "obra"],
             ["aquisição de pães e refeições", "pão"], ["lençóis hospitalares", "lençol"], ["medicamentos diversos", "medic"],
             ["guarda-chuva", "guarda chuva"], ["ônibus escolar", "ônibus"], ["papéis e combustíveis", "papel"], ["bens móveis", "bem"],
             ["serviço de manobra", "obra"], ["material elétrico", "\u0301"], ["placa nº 12", "no"], ["ﬁltro de óleo", "filtro"]]
    js = "const C=require(process.argv[1]);process.stdout.write(JSON.stringify(JSON.parse(process.argv[2]).map(([t,p])=>C.contem(t,p))))"
    r = subprocess.run(["node", "-e", js, be.CASAR_TERMOS_JS, json.dumps(casos)], capture_output=True, text=True, encoding="utf-8", check=True)
    assert json.loads(r.stdout) == [be._contem_termo(t, p) for t, p in casos]


def test_municipio_do_jornal_pelo_nome_inteiro_e_sem_valor_fora_da_faixa():
    boa_vista = _edital(1, "Papel", municipio="Boa Vista")
    ramos = _edital(2, "Papel", municipio="Boa Vista do Ramos")
    assert be._passa_no_jornal(boa_vista, {"municipio": "boa vista"})
    assert not be._passa_no_jornal(ramos, {"municipio": "Boa Vista"})
    assert be._passa_no_jornal(_edital(6, "Papel", municipio="Pau-d'Arco"), {"municipio": "pau  d arco"}), "hífen, apóstrofo e espaço duplo"
    assert not be._passa_no_jornal(_edital(3, "Papel"), {"valorMax": "1000"}), "sem valor não passa só com o máximo"
    assert not be._passa_no_jornal(_edital(4, "Papel", valorTotalEstimado=0), {"valorMax": "1000"}), "0 = sigiloso"
    assert be._passa_no_jornal(_edital(5, "Papel", valorTotalEstimado=500), {"valorMax": "1000"})


def test_revogada_fora_do_dia_e_suspensa_fora_do_vencendo():
    agora = _br(2026, 12, 28, 7, 0)
    dias = be.dias_da_edicao(agora.date(), {})
    longe = "2027-01-20T09:00:00"
    revogada = _pub(1, "2026-12-28T06:00:00", dataEncerramentoProposta=longe, situacaoCompraNome="Revogada")
    anulada = _pub(2, "2026-12-28T06:00:00", dataEncerramentoProposta=longe, situacaoCompraNome="Anulada")
    suspensa = _pub(3, "2026-12-20T06:00:00", dataEncerramentoProposta="2027-01-02T09:00:00", situacaoCompraNome="Suspensa")
    revogada_vencendo = _pub(4, "2026-12-20T06:00:00", dataEncerramentoProposta="2026-12-30T09:00:00", situacaoCompraNome="Revogada")
    aberta = _pub(5, "2026-12-28T06:00:00", dataEncerramentoProposta=longe, situacaoCompraNome="Divulgada no PNCP")
    eds = [revogada, anulada, suspensa, revogada_vencendo, aberta]
    assert [e["objetoCompra"] for e in be.editais_do_dia(eds, dias, agora)] == ["Papel 5"]
    assert be.editais_vencendo(eds, agora) == []


def test_jornal_usa_o_recorte_do_dia_e_vencendo_no_bloco_vermelho(monkeypatch):
    agora = _br(2026, 12, 29, 7, 0)  # terça
    monkeypatch.setattr(be, "agora_brasilia", lambda: agora)
    hoje_longe = _pub(1, "2026-12-29T06:00:00")
    hoje_vence_3 = _pub(2, "2026-12-29T06:00:00", dataEncerramentoProposta="2027-01-01T09:00:00")
    antigo = _pub(3, "2026-12-20T06:00:00")
    pool = {"AM": [hoje_longe, hoje_vence_3, antigo]}
    enviados = []
    monkeypatch.setattr(be, "registrar_edicao", lambda *a, **k: 1)
    monkeypatch.setattr(be, "registrar_log_boletim", lambda *a, **k: None)
    monkeypatch.setattr(be, "enviar_email", lambda email, nome, eds, *a, vencendo=None, **k: enviados.append(
        ([e["objetoCompra"] for e in eds], [e["objetoCompra"] for e in vencendo or []])))
    historico = {}
    jornal = {"id": "j1", "nome": "Papel", "empresa": "HCM", "filtro": {"palavrasRaw": "papel", "ufs": ["AM"]}, "cliente_id": "c1", "email": "t@example.invalid"}
    be.enviar_jornal(jornal, pool, historico)
    # Dia só com o publicado; o que vence em 3 dias vai no bloco vermelho do mesmo e-mail.
    assert enviados == [(["Papel 1"], ["Papel 2"])]
    be.enviar_jornal(jornal, pool, historico)
    assert len(enviados) == 1, "nada novo na rodada seguinte: sem e-mail"
    # Só uma dispensa que vence logo, sem publicado novo: o e-mail sai mesmo assim (revisão 27/12).
    dispensa = _pub(4, "2026-12-29T06:30:00", dataEncerramentoProposta="2027-01-02T09:00:00")
    be.enviar_jornal(jornal, {"AM": [hoje_longe, dispensa]}, historico)
    assert enviados[-1] == ([], ["Papel 4"])


def test_hora_do_email_diz_o_fuso():
    agora = _br(2026, 12, 28, 7, 5)
    assert be.montar_assunto(None, agora).endswith("07:05 (horário de Brasília)")
    assert be._processado({"processado_em": agora}).endswith("(horário de Brasília)")


def test_sesc_am_do_sistema_s_chega_ao_email_como_no_painel(monkeypatch):
    # Auditoria 28/12: o SESC/AM (blob sistema_s_am) aparecia no Boletim do painel e nunca no e-mail.
    agora = be.datetime(2026, 12, 28, 10, 0, tzinfo=be.timezone(be.timedelta(hours=-3)))
    registros = [
        {"fonte": "SESC/AM", "entidade": "SESC", "uf": "AM", "numero": "PE 40/2026", "dataPublicacao": "28/12/2026",
         "dataAbertura": "20/01/2027", "modalidade": "Pregão Eletrônico", "situacao": "Aberto",
         "objeto": "Aquisição de material de limpeza", "link": "https://www.sesc-am.com.br/licitacao/"},
        {"fonte": "SESC/AM", "entidade": "SESC", "uf": "AM", "numero": "PE 41/2026", "dataPublicacao": "28/12/2026",
         "dataAbertura": "20/01/2027", "situacao": "Fechado", "objeto": "Material de limpeza"},
        # SENAC/AM já chega como fonte:senac_am (coletar_fontes_extras.js): do blob não entra, senão vem em dobro.
        {"fonte": "SENAC/AM", "entidade": "SENAC", "uf": "AM", "numero": "PE 7/2026", "dataAbertura": "02/01/2027",
         "situacao": "Em processo", "objeto": "Material de limpeza"},
    ]
    pedidos = []
    def ler(caminho):
        pedidos.append(caminho)
        return [{"dado": {"registros": registros}}]
    pool = be.somar_sistema_s({}, {"AM"}, ler=ler)
    assert pedidos == ["dados_robo?chave=eq.sistema_s_am&select=dado"]
    assert [e["numeroControlePNCP"] for e in pool["AM"]] == ["PE 40/2026"]
    e = pool["AM"][0]
    assert e["dataPublicacaoPncp"] == "2026-12-28" and e["dataSessao"] == "2027-01-20"
    assert be.link_pncp(e) == "https://www.sesc-am.com.br/licitacao/"
    assert be.filtrar_por_palavra_chave(pool["AM"], ["material de limpeza"]) == [e]
    assert be.editais_do_dia(pool["AM"], {be.date(2026, 12, 28)}, agora) == [e]
    assert be.somar_sistema_s({}, {"SP"}, ler=ler) == {}  # UF fora do filtro não entra
    def fora(caminho):
        raise RuntimeError("fora do ar")
    assert be.somar_sistema_s({"AM": []}, {"AM"}, ler=fora) == {"AM": []}  # falha não derruba o boletim
    for ruim in ("x", [None], {"a": 1}, [1, "y"]):  # blob mal formado não derruba a rodada
        assert be.somar_sistema_s({"AM": []}, {"AM"}, ler=lambda _p, r=ruim: [{"dado": {"registros": r}}]) == {"AM": []}
