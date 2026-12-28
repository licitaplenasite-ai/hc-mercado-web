# -*- coding: utf-8 -*-
from datetime import datetime, timezone

import os
from unittest.mock import patch

import lembretes_licitacoes as lic
from lembretes_licitacoes import momento_do_aviso, montar_corpo_email, situacao

# Prazo 20/11/2026 17:00 em Brasília (UTC-3) = 20:00Z.
LEMBRETE = {"data_final_proposta": "2026-11-20T20:00:00+00:00", "dias_antes": 2, "hora_aviso": 7,
            "numero_controle_pncp": "11222333000181-1-000001/2026", "objeto_resumo": "Limpeza <b>x</b>", "nota": "<script>"}


def utc(*args):
    return datetime(*args, tzinfo=timezone.utc)


def test_momento_do_aviso_usa_hora_de_brasilia_e_dias_antes():
    assert momento_do_aviso(LEMBRETE).astimezone(timezone.utc) == utc(2026, 11, 18, 10)


def test_prazo_na_madrugada_utc_conta_o_dia_de_brasilia():
    # 01:00Z de 21/11 ainda é 20/11 em Brasília: 1 dia antes = 19/11 às 08h = 11:00Z.
    lembrete = {"data_final_proposta": "2026-11-21T01:00:00+00:00", "dias_antes": 1, "hora_aviso": 8}
    assert momento_do_aviso(lembrete).astimezone(timezone.utc) == utc(2026, 11, 19, 11)


def test_prazo_sem_fuso_e_horario_de_brasilia():
    # Prazo do PNCP sem fuso (00:30 de 21/11 em Brasília) não pode cair no dia 20 nem 3 h antes.
    lembrete = {"data_final_proposta": "2026-11-21T00:30:00", "dias_antes": 0, "hora_aviso": 8,
                "numero_controle_pncp": "x", "objeto_resumo": "x"}
    assert momento_do_aviso(lembrete).astimezone(timezone.utc) == utc(2026, 11, 21, 11)
    assert "21/11/2026 00:30" in montar_corpo_email("A", lembrete)[0]

def test_situacao_aguardar_enviar_expirado():
    assert situacao(LEMBRETE, utc(2026, 11, 18, 9, 59)) == "aguardar"
    assert situacao(LEMBRETE, utc(2026, 11, 18, 10, 0)) == "enviar"
    # Rodada perdida: horas depois ainda envia, desde que o prazo não tenha vencido.
    assert situacao(LEMBRETE, utc(2026, 11, 20, 19, 59)) == "enviar"
    assert situacao(LEMBRETE, utc(2026, 11, 20, 20, 0)) == "expirado"


def test_lembrete_antigo_sem_hora_avisa_as_8h_e_sem_prazo_nunca_envia():
    antigo = {"data_final_proposta": "2026-11-20T20:00:00+00:00", "dias_antes": 0}
    assert momento_do_aviso(antigo).astimezone(timezone.utc) == utc(2026, 11, 20, 11)
    assert situacao({"data_final_proposta": None, "dias_antes": 1}, utc(2030, 1, 1)) == "aguardar"


def test_corpo_do_email_escapa_html_e_mostra_o_prazo():
    texto, html_corpo = montar_corpo_email("Empresa <A>", LEMBRETE)
    assert "20/11/2026 17:00" in texto
    assert "<script>" not in html_corpo and "&lt;script&gt;" in html_corpo
    assert "<b>x</b>" not in html_corpo and "Empresa &lt;A&gt;" in html_corpo


def _rodar_main(reserva, envio_falha=False):
    chamadas = []
    lembrete = {**LEMBRETE, "id": "L1", "cliente_id": "C1", "enviado": False}

    def enviar(*a):
        chamadas.append("enviar")
        if envio_falha:
            raise RuntimeError("smtp")
    with patch.multiple(
        lic,
        carregar_lembretes_pendentes=lambda: [lembrete],
        situacao=lambda l, agora: "enviar",
        buscar_cliente=lambda _id: {"email": "a@b.c", "nome": "A"},
        reservar_envio=lambda i: chamadas.append("reservar") or reserva,
        liberar_envio=lambda i: chamadas.append("liberar"),
        enviar_email=enviar,
        avisar_mudancas_edital=lambda *a, **k: 0,
        avisar_cadastros_novos=lambda *a, **k: 0,
    ), patch.dict(os.environ, {"LEMBRETES_SO_REGISTRAR": "0"}):
        lic.main()
    return chamadas


def test_reserva_antes_de_enviar():
    assert _rodar_main(True) == ["reservar", "enviar"]


def test_outra_rodada_ja_reservou_nao_envia():
    assert _rodar_main(False) == ["reservar"]


def test_envio_falho_devolve_lembrete_para_a_fila():
    assert _rodar_main(True, envio_falha=True) == ["reservar", "enviar", "liberar"]


# ---------- "Mudou algo no edital?" ----------
AGORA = utc(2026, 11, 19, 12)
PROC = {"objeto": "Contact center <b>", "numero": "90102/2025", "criado_por": "U1", "organizacao_id": "O1", "empresa_id": "E1"}


def _mudanca(i, processo="P1", tipo="situacao", detectado="2026-11-19T11:00:00+00:00"):
    return {"id": i, "processo_id": processo, "empresa_id": "E1", "tipo": tipo, "resumo": "Mudou " + i, "detectado_em": detectado, "operacao_processos": PROC}


def _avisar(pendentes, ganhas, envio_falha=False, vinculos=({"empresa_id": None},)):
    chamadas = []

    def enviar(email, nome, assunto, texto, html_corpo):
        chamadas.append(("enviar", assunto, texto))
        if envio_falha:
            raise RuntimeError("zepto")
    with patch.multiple(
        lic,
        carregar_mudancas_pendentes=lambda: pendentes,
        _requisicao_supabase=lambda caminho: list(vinculos) if "operacao_membros?usuario_id=eq.U1&organizacao_id=eq.O1" in caminho else [],
        buscar_cliente=lambda _id: {"email": "a@b.c", "nome": "A"},
        reservar_mudancas=lambda ids: chamadas.append(("reservar", sorted(ids))) or [i for i in ids if i in ganhas],
        liberar_mudancas=lambda ids: chamadas.append(("liberar", sorted(ids))),
        enviar_mensagem=enviar,
    ):
        n = lic.avisar_mudancas_edital(agora=AGORA)
    return n, chamadas


def test_mudancas_um_email_por_processo_so_com_as_reservadas():
    n, ch = _avisar([_mudanca("m1"), _mudanca("m2", tipo="esclarecimento"), _mudanca("m3", processo="P2")], ganhas={"m1", "m2"})
    assert n == 1
    assert ch[0] == ("reservar", ["m1", "m2"]) and ch[2] == ("reservar", ["m3"])
    envio = ch[1]
    assert envio[0] == "enviar" and "Mudou m1" in envio[2] and "vira regra do edital" in envio[2]


def test_quem_perdeu_o_acesso_a_empresa_do_processo_nao_recebe_aviso():
    # Saiu da organização, ou ficou só com outra empresa: nada é enviado e a mudança é fechada (sem destino), para não
    # ficar pendente e o alarme do vigia não confundir com falha de envio.
    assert _avisar([_mudanca("m1")], ganhas={"m1"}, vinculos=()) == (0, [("reservar", ["m1"])])
    assert _avisar([_mudanca("m1")], ganhas={"m1"}, vinculos=({"empresa_id": "E2"},)) == (0, [("reservar", ["m1"])])
    # Vínculo só com a empresa do processo continua recebendo.
    assert _avisar([_mudanca("m1")], ganhas={"m1"}, vinculos=({"empresa_id": "E1"},))[0] == 1


def test_sem_email_de_destino_fecha_a_mudanca_sem_enviar():
    chamadas = []
    with patch.multiple(
        lic,
        carregar_mudancas_pendentes=lambda: [_mudanca("c1", tipo="chat")],
        ainda_tem_acesso=lambda usuario, org, empresa: True,
        buscar_cliente=lambda _id: {"nome": "A"},
        email_do_chat=lambda usuario, cliente: None,
        reservar_mudancas=lambda ids: chamadas.append(("reservar", sorted(ids))) or ids,
        enviar_mensagem=lambda *a: chamadas.append(("enviar",)),
    ):
        assert lic.avisar_mudancas_edital(agora=AGORA) == 0
    assert chamadas == [("reservar", ["c1"])]


def test_email_com_muitas_mensagens_leva_as_ultimas_e_conta_o_resto():
    muds = [dict(_mudanca("m%d" % i, tipo="chat"), resumo="msg %d" % i) for i in range(25)]
    texto, html_corpo = lic.montar_corpo_mudancas("A", PROC, "E1", "P1", muds)
    assert "msg 24" in texto and "msg 5" in texto and "msg 4\n" not in texto
    assert "e mais 5 mensagem(ns) anterior(es)" in texto and "e mais 5" in html_corpo


def test_mudanca_velha_fecha_sem_enviar():
    n, ch = _avisar([_mudanca("m1", detectado="2026-11-10T11:00:00+00:00")], ganhas={"m1"})
    assert n == 0 and ch == [("reservar", ["m1"])]


def test_envio_falho_devolve_mudancas_para_a_fila():
    n, ch = _avisar([_mudanca("m1")], ganhas={"m1"}, envio_falha=True)
    assert n == 0 and ch[-1] == ("liberar", ["m1"])


def test_corpo_das_mudancas_escapa_html_e_so_avisa_regra_com_esclarecimento():
    texto, html_corpo = lic.montar_corpo_mudancas("Empresa <A>", PROC, "E1", "P1", [_mudanca("m1")])
    assert "vira regra" not in texto and "&lt;b&gt;" in html_corpo and "Empresa &lt;A&gt;" in html_corpo
    assert "/sistema?empresa=E1&processo=P1" in texto


def test_mensagem_do_chat_sai_em_email_proprio_com_assunto_do_pregoeiro():
    proc = dict(PROC, orgao="Prefeitura de Fernando Pedroza")
    chat = dict(_mudanca("c1", tipo="chat"), operacao_processos=proc, resumo='Mensagem no chat do pregão: "Convoco a empresa"',
                detalhe={"autor": "Pregoeiro", "link": "https://www.portaldecompraspublicas.com.br/processos/RN/x/RPE-1-2026-1"})
    edital = dict(_mudanca("m1"), operacao_processos=proc)
    n, ch = _avisar([edital, chat], ganhas={"m1", "c1"})
    envios = [c for c in ch if c[0] == "enviar"]
    assert n == 2 and len(envios) == 2
    assert envios[0][1].startswith("Mudou algo no edital")
    assunto, texto = envios[1][1], envios[1][2]
    assert assunto == "\U0001F4AC Pregoeiro escreveu no chat — Prefeitura de Fernando Pedroza / 90102/2025"
    assert "Convoco a empresa" in texto and "Abrir o chat no portal: https://www.portaldecompraspublicas.com.br/" in texto
    assert "Mudou algo" not in texto


def test_assunto_do_chat_sem_orgao_usa_objeto_e_ignora_link_que_nao_e_https():
    m = {"tipo": "chat", "detalhe": {"link": "javascript:alert(1)"}}
    assert lic.assunto_das_mudancas({"objeto": "Café"}, [m]).endswith("— Café")
    texto, _ = lic.montar_corpo_mudancas("A", {"objeto": "Café"}, "E1", "P1", [dict(m, resumo="oi")])
    assert "javascript" not in texto and "Abrir o chat no portal" not in texto


def test_vigia_parou_avisa_quem_cadastrou_e_a_equipe():
    enviados = []
    with patch.multiple(lic, buscar_cliente=lambda _id: {"email": "Dono@x.com", "nome": "Dono"},
                        enviar_mensagem=lambda email, nome, assunto, texto, h: enviados.append((email, assunto, texto))):
        n = lic.avisar_vigia_parou("acabou o tempo (350 min)", ["U1"], agora=AGORA)
    assert n == 2
    assert [e[0] for e in enviados] == ["dono@x.com", lic.RESPONDER_PARA]
    assert all("Parei de vigiar" in e[1] and "acabou o tempo" in e[2] and "NÃO chegam" in e[2] for e in enviados)


def test_alerta_da_auditoria_vai_so_ao_dono():
    enviados = []
    with patch.object(lic, "enviar_mensagem", lambda email, nome, assunto, texto, h: enviados.append((email, assunto, texto, h))):
        lic.avisar_auditoria_robos("Busca de editais: falhando <b>", agora=AGORA)
    assert [e[0] for e in enviados] == [lic.RESPONDER_PARA]
    assert "Robô vermelho" in enviados[0][1] and "falhando" in enviados[0][2] and "<b>" not in enviados[0][3]


def test_email_do_chat_usa_o_escolhido_e_cai_no_da_conta():
    with patch.object(lic, "_requisicao_supabase", lambda caminho: [{"email_aviso_chat": " alertas@empresa.com "}]):
        assert lic.email_do_chat("U1", {"email": "conta@x.com"}) == "alertas@empresa.com"
    with patch.object(lic, "_requisicao_supabase", lambda caminho: [{"email_aviso_chat": None}]):
        assert lic.email_do_chat("U1", {"email": "conta@x.com"}) == "conta@x.com"
    def falha(caminho):
        raise RuntimeError("coluna ainda não existe")
    with patch.object(lic, "_requisicao_supabase", falha):
        assert lic.email_do_chat("U1", {"email": "conta@x.com"}) == "conta@x.com"


def test_chat_vai_ao_email_do_aviso_e_o_edital_ao_da_conta_sem_email_no_log():
    destinos, logs = [], []
    proc = dict(PROC, orgao="TRE-AM")
    chat = dict(_mudanca("c1", tipo="chat"), operacao_processos=proc, resumo='Mensagem no chat do pregão: "Convoco"', detalhe={"autor": "Pregoeiro"})
    with patch.multiple(
        lic,
        carregar_mudancas_pendentes=lambda: [dict(_mudanca("m1"), operacao_processos=proc), chat],
        buscar_cliente=lambda _id: {"email": "conta@x.com", "nome": "A"},
        ainda_tem_acesso=lambda usuario, org, empresa: True,
        email_do_chat=lambda usuario, cliente: "alertas@empresa.com",
        reservar_mudancas=lambda ids: ids,
        liberar_mudancas=lambda ids: None,
        enviar_mensagem=lambda email, nome, assunto, texto, h: destinos.append((email, assunto)),
        log=logs.append,
    ):
        lic.avisar_mudancas_edital(agora=AGORA)
    assert [d[0] for d in destinos] == ["conta@x.com", "alertas@empresa.com"]
    assert not any("@" in l or "P1" in l for l in logs), logs


# ---- Remetentes do ZeptoMail por tipo; respostas vão ao dono ----
import io
import json as _json
import urllib.error
import cobranca_diaria


def _corpo_zepto(funcao, *args):
    enviados = []

    class _Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def urlopen(req, timeout=None):
        enviados.append(_json.loads(req.data))
        return _Resp()
    with patch.object(lic.urllib.request, "urlopen", urlopen), patch.dict(lic.os.environ, {"ZEPTOMAIL_TOKEN": "token-falso"}):
        funcao(*args)
    return enviados[0]


def test_lembrete_sai_de_avisos_com_resposta_para_o_dono():
    corpo = _corpo_zepto(lic.enviar_mensagem, "a@b.c", "A", "Assunto", "texto", "<p>x</p>")
    assert corpo["from"] == {"address": "avisos@licitaplena.com.br", "name": "LicitaPlena Avisos"}
    assert corpo["reply_to"] == [{"address": "licitaplena@licitaplena.com.br", "name": "LicitaPlena"}]


def test_cobranca_sai_de_financeiro():
    def enviar_como_cobranca():
        lic.enviar_mensagem("a@b.c", "A", "Assunto", "texto", "<p>x</p>", cobranca_diaria.REMETENTE_FINANCEIRO, cobranca_diaria.NOME_FINANCEIRO)
    corpo = _corpo_zepto(enviar_como_cobranca)
    assert corpo["from"] == {"address": "financeiro@licitaplena.com.br", "name": "LicitaPlena Financeiro"}
    assert corpo["reply_to"][0]["address"] == "licitaplena@licitaplena.com.br"


def test_remetente_recusado_diz_qual_endereco_confirmar():
    def urlopen(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 400, "Bad Request", None,
                                     io.BytesIO(b'{"error":{"details":[{"code":"SM_113","message":"Invalid from address"}]}}'))
    with patch.object(lic.urllib.request, "urlopen", urlopen):
        try:
            lic.enviar_zeptomail("token-falso", "a@b.c", "A", "texto", "<p>x</p>")
            raise AssertionError("não falhou")
        except urllib.error.HTTPError as e:
            assert "avisos@licitaplena.com.br" in str(e) and "confirme" in str(e)


# ---------- Pregão encerrado: paramos de vigiar o chat ----------

AGORA_FIM = utc(2026, 12, 23, 15)


def _enc(pid, empresa="e1", vigiar=True, usuario="u1", sessao="2026-12-20T13:00:00+00:00", motivo="licitação homologada"):
    return {"processo_id": pid, "empresa_id": empresa, "encerramento_propostas": sessao, "chat_encerrado_motivo": motivo,
            "operacao_processos": {"objeto": "Papel A4", "numero": "90001/2026", "orgao": "TRE-AM", "criado_por": usuario,
                                   "organizacao_id": "o1", "empresa_id": empresa, "chat_vigiar": vigiar, "data_sessao": None}}


def test_planejar_encerrados_agrupa_por_empresa_e_fecha_sem_email_o_que_nao_era_vigiado():
    linhas = [_enc("p1"), _enc("p2"), _enc("p3", empresa="e2"), _enc("p4", vigiar=False),
              _enc("p5", sessao="2026-11-01T13:00:00+00:00"), _enc("p6", usuario=None), _enc("p7", sessao=None)]
    envios, fechar = lic.planejar_encerrados(linhas, {}, AGORA_FIM, 30)
    assert {k: [l["processo_id"] for l in v] for k, v in envios.items()} == {"e1": ["p1", "p2"], "e2": ["p3"]}
    assert sorted(fechar) == ["p4", "p5", "p6", "p7"], "p7 sem data nenhuma: fecha sem e-mail"


def test_planejar_encerrados_empresa_ja_avisada_hoje_espera_amanha_e_teto():
    linhas = [_enc("p1"), _enc("p2", empresa="e2"), _enc("p3", empresa="e3")]
    envios, _ = lic.planejar_encerrados(linhas, {"dia": "2026-12-23", "empresas": ["e1"]}, AGORA_FIM, 2)
    assert list(envios) == ["e2"], "e1 já recebeu hoje; teto 2 com 1 já usado deixa só 1 vaga"
    # Outro dia: o estado de ontem não segura ninguém.
    envios, _ = lic.planejar_encerrados(linhas, {"dia": "2026-12-22", "empresas": ["e1"]}, AGORA_FIM, 30)
    assert list(envios) == ["e1", "e2", "e3"]


def test_avisar_vigia_encerrado_envia_um_por_empresa_e_nao_repete():
    linhas = [_enc("p1"), _enc("p2")]
    avisados, gravado, enviados = set(), {}, []

    def falso(caminho, metodo="GET", corpo=None, headers_extra=None):
        if caminho.startswith("/rest/v1/operacao_monitor_processos?chat_encerrado_em"):
            return [l for l in linhas if l["processo_id"] not in avisados]
        if caminho.startswith("/rest/v1/dados_robo?chave"):
            return [{"dado": gravado.get("dado")}] if gravado else []
        if caminho.startswith("/rest/v1/dados_robo"):
            gravado.update(corpo)
            return None
        if caminho.startswith("/rest/v1/operacao_monitor_processos?processo_id=in."):
            ids = caminho.split("in.(")[1].split(")")[0].split(",")
            ganhos = [i for i in ids if i not in avisados]
            avisados.update(ids)
            return [{"processo_id": i} for i in ganhos]
        return []

    with patch.object(lic, "_requisicao_supabase", side_effect=falso), \
            patch.object(lic, "ainda_tem_acesso", return_value=True), \
            patch.object(lic, "buscar_cliente", return_value={"empresa": "ACME", "email": "a@b.com"}), \
            patch.object(lic, "email_do_chat", return_value="a@b.com"), \
            patch.dict(os.environ, {"VIGIA_ENCERRAR_EMAIL": "1"}):
        enviar = lambda *a: enviados.append(a)  # noqa: E731
        assert lic.avisar_vigia_encerrado(agora=AGORA_FIM, enviar=enviar) == 1
        assert lic.avisar_vigia_encerrado(agora=AGORA_FIM, enviar=enviar) == 0
    assert len(enviados) == 1
    assert enviados[0][2] == "Paramos de vigiar o chat de 2 pregões encerrados"
    assert "motivo: licitação homologada" in enviados[0][3]
    assert gravado["dado"] == {"dia": "2026-12-23", "empresas": ["e1"]}


def test_avisar_vigia_encerrado_desligado_por_padrao_nao_toca_em_nada():
    for env in ({"VIGIA_ENCERRAR_EMAIL": "0"}, {}):
        with patch.object(lic, "_requisicao_supabase") as req, patch.dict(os.environ, env):
            if not env:
                os.environ.pop("VIGIA_ENCERRAR_EMAIL", None)
            assert lic.avisar_vigia_encerrado(agora=AGORA_FIM, enviar=lambda *a: None) == 0
        req.assert_not_called()


# ---------- Cadastro novo: aviso ao dono ----------
CLIENTE_NOVO = {"id": "C1", "nome": "Maria <Silva>", "empresa": "ACME Ltda", "cnpj": "11.222.333/0001-81", "email": "maria@exemplo.com",
                "telefone": "(92) 98193-7781", "plano": "empresa", "criado_em": "2026-12-27T13:05:00+00:00"}


def test_aviso_cadastro_tem_todos_os_campos_hora_de_brasilia_e_escapa_html():
    assunto, texto, html_corpo = lic.montar_aviso_cadastro(CLIENTE_NOVO, "essencial")
    assert assunto == "Novo cadastro: ACME Ltda"
    for trecho in ("Nome: Maria <Silva>", "Empresa: ACME Ltda", "CNPJ: 11.222.333/0001-81", "E-mail: maria@exemplo.com",
                   "Telefone: (92) 98193-7781", "Plano: Essencial (testando Empresa)", "Cadastro em: 27/12/2026 às 10:05 (Brasília)"):
        assert trecho in texto
    assert "<Silva>" not in html_corpo and "Maria &lt;Silva&gt;" in html_corpo


def test_aviso_cadastro_sem_campos_opcionais_mostra_traco():
    _, texto, _ = lic.montar_aviso_cadastro({"id": "C2", "nome": "Ana", "plano": "assessoria", "criado_em": "2026-12-27T13:05:00Z"})
    assert "CNPJ: -" in texto and "Telefone: -" in texto and "Plano: Assessoria" in texto


def test_aviso_cadastro_assunto_sem_quebra_de_linha():
    # empresa vem do signUp (cliente controla): CRLF no assunto quebraria o envio e vazaria no log público
    assunto, _, _ = lic.montar_aviso_cadastro({"id": "C3", "nome": "Ana", "empresa": "ACME\r\nBcc: x@y.z", "criado_em": "2026-12-27T13:05:00Z"})
    assert "\r" not in assunto and "\n" not in assunto and assunto == "Novo cadastro: ACME Bcc: x@y.z"


def _avisar_cadastros(marcados, envio_falha=False):
    chamadas, enviados = [], []

    def req(caminho, metodo="GET", corpo=None, headers_extra=None):
        chamadas.append((metodo, caminho.split("?")[0]))
        if caminho.startswith("/rest/v1/clientes?"):
            return [CLIENTE_NOVO, {**CLIENTE_NOVO, "id": "C2"}]
        if metodo == "POST":  # insert ... on conflict do nothing devolve só as linhas que esta rodada gravou
            return [{"cliente_id": c["cliente_id"]} for c in corpo if c["cliente_id"] not in marcados]
        return []

    def enviar(email, nome, assunto, texto, html_corpo):
        enviados.append(email)
        if envio_falha:
            raise RuntimeError("zepto")
    with patch.object(lic, "_requisicao_supabase", req):
        n = lic.avisar_cadastros_novos(agora=utc(2026, 12, 27, 14), enviar=enviar)
    return n, enviados, chamadas


def test_cadastro_novo_avisa_so_o_dono_e_nao_repete_o_ja_marcado():
    n, enviados, chamadas = _avisar_cadastros(marcados={"C2"})
    assert n == 1 and enviados == [lic.RESPONDER_PARA]
    assert ("DELETE", "/rest/v1/avisos_cadastro_dono") not in chamadas


def test_todos_ja_marcados_nao_envia_nada():
    assert _avisar_cadastros(marcados={"C1", "C2"})[:2] == (0, [])


def test_envio_falho_apaga_a_marca_para_tentar_de_novo():
    n, _, chamadas = _avisar_cadastros(marcados=set(), envio_falha=True)
    assert n == 0 and chamadas.count(("DELETE", "/rest/v1/avisos_cadastro_dono")) == 2
