# -*- coding: utf-8 -*-
# Verifica lembretes de licitacao pendentes (tabela public.lembretes, ver painel.html)
# e manda e-mail quando chega o momento do aviso: (dia do prazo - dias_antes) na hora_aviso,
# horario de Brasilia. Roda de hora em hora (.github/workflows/lembretes-licitacoes.yml) e
# avisa tudo que ja passou do momento e ainda nao venceu, entao uma rodada perdida nao perde aviso.
# Envio: ZeptoMail (ZEPTOMAIL_TOKEN, o mesmo do site); sem o token cai no Gmail SMTP do boletim.
# Tambem envia o aviso "Mudou algo no edital?" (operacao_monitor_mudancas, gravadas por scripts/monitor_processos.js),
# um e-mail por processo para quem cadastrou o processo, com a mesma reserva antes de enviar.
# Modo vigia: LEMBRETES_SO_MUDANCAS=1 so manda o e-mail das mudancas/chat; VIGIA_PAREI_MOTIVO (+ VIGIA_PAREI_USUARIOS,
# uuids separados por virgula) so avisa que o vigia do chat parou (scripts/chat_portais.js).
# Pregão encerrado (homologado, deserto, fracassado, revogado/anulado: carimbo de scripts/monitor_processos.js em
# operacao_monitor_processos.chat_encerrado_em, supabase/chat_vigia_encerrados_20261223.sql): na rodada de hora em hora,
# UM e-mail-resumo por empresa e dia "Paramos de vigiar o chat de: ..." a quem cadastrou o pregão com o vigia ligado.
# Reserva antes de enviar (chat_encerrado_avisado_em) = nunca repete. VIGIA_ENCERRAR_EMAIL=0 (padrão: desligado até o OK
# do dono; o pregão encerrado sai do vigia do mesmo jeito, só não manda e-mail nem marca como avisado; 1 liga),
# VIGIA_ENCERRAR_EMAIL_MAX_DIA=30 (teto de empresas avisadas por dia; o resto fica para o dia seguinte).
# Cadastro novo (rodada de hora em hora): e-mail ao dono (RESPONDER_PARA) com nome, empresa, CNPJ, e-mail, telefone, plano
# e data/hora de Brasília. Marca em avisos_cadastro_dono (supabase/aviso_cadastro_dono_20261227.sql) = nunca repete.
# Modo auditoria: AUDITORIA_ROBOS_ALERTA so manda ao dono (RESPONDER_PARA) o alerta de robo vermelho (scripts/auditar_robos.js).
# Local/teste: LEMBRETES_SO_REGISTRAR=1 nao envia nem marca nada, so registra no log;
# SUPABASE_URL aponta para o banco de teste (o padrao e producao).
import os
import re
import html
import json
import smtplib
import urllib.request
import urllib.error
import urllib.parse
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from email.header import Header
from datetime import datetime, timedelta, timezone

SUPABASE_URL = os.environ.get("SUPABASE_URL") or "https://lsqjamqvmrcyrvowndiu.supabase.co"
ZEPTOMAIL_URL = "https://api.zeptomail.com/v1.1/email"
# Remetentes por tipo (domínio verificado no ZeptoMail; não precisam de caixa). Respostas vão ao dono (Reply-To).
REMETENTE_ZEPTO = "avisos@licitaplena.com.br"
NOME_ZEPTO = "LicitaPlena Avisos"
REMETENTE_FINANCEIRO = "financeiro@licitaplena.com.br"
NOME_FINANCEIRO = "LicitaPlena Financeiro"
RESPONDER_PARA = "licitaplena@licitaplena.com.br"
BRASILIA = timezone(timedelta(hours=-3))
NOME_REMETENTE = "LicitaPlena - Lembretes de Licitação"
SITE_URL = os.environ.get("SITE_URL") or "https://licitaplena.com.br"
ASSUNTO_LEMBRETE = "Lembrete: prazo de proposta se aproxima"
# Mudanca mais velha que isto sem e-mail (robo parado, banco novo): fecha sem enviar, como o lembrete expirado.
AVISO_MUDANCA_MAX_HORAS = 72
MAX_LINHAS_EMAIL = 20  # mudanças listadas num e-mail; o resto vira "e mais N"
AVISO_ESCLARECIMENTO = ("Atenção: a resposta a um pedido de esclarecimento vira regra do edital. "
                        "Leia antes de montar a proposta e os documentos.")


def log(msg):
    print("[" + datetime.now().strftime("%d/%m/%Y %H:%M:%S") + "] " + msg, flush=True)


def _chave_servico():
    chave = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not chave:
        raise RuntimeError(
            "SUPABASE_SERVICE_ROLE_KEY nao configurada (Settings > Secrets and "
            "variables > Actions no repositorio do GitHub)."
        )
    return chave


def _requisicao_supabase(caminho, metodo="GET", corpo=None, headers_extra=None):
    chave = _chave_servico()
    headers = {
        "apikey": chave,
        "Authorization": "Bearer " + chave,
    }
    if headers_extra:
        headers.update(headers_extra)
    dados = json.dumps(corpo).encode("utf-8") if corpo is not None else None
    if dados is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(SUPABASE_URL + caminho, data=dados, method=metodo, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as resp:
        bruto = resp.read()
        return json.loads(bruto.decode("utf-8")) if bruto else None


def carregar_lembretes_pendentes():
    # Filtra so por enviado=false na query (o calculo de "vence hoje" - que depende de
    # dias_antes, um valor por linha - e feito aqui em Python, mais simples e legivel
    # que expressar aritmetica de data no querystring do PostgREST).
    return _requisicao_supabase(
        "/rest/v1/lembretes?enviado=eq.false"
        "&select=id,cliente_id,numero_controle_pncp,objeto_resumo,data_final_proposta,dias_antes,hora_aviso,nota"
    ) or []


def _prazo(lembrete):
    bruto = lembrete.get("data_final_proposta")
    if not bruto:
        return None
    try:
        prazo = datetime.fromisoformat(bruto.replace("Z", "+00:00"))
    except ValueError:
        return None
    # Sem fuso = horário de Brasília (como o PNCP manda); o banco devolve timestamptz sempre com fuso.
    return prazo if prazo.tzinfo else prazo.replace(tzinfo=BRASILIA)


def momento_do_aviso(lembrete):
    # Mesma conta de busca-avancada.js (momentoDoAviso): dia do prazo em Brasilia menos dias_antes, na hora escolhida.
    prazo = _prazo(lembrete)
    if prazo is None:
        return None
    dia = prazo.astimezone(BRASILIA).date() - timedelta(days=lembrete.get("dias_antes") or 0)
    hora = lembrete.get("hora_aviso")
    return datetime(dia.year, dia.month, dia.day, 8 if hora is None else hora, tzinfo=BRASILIA)


def situacao(lembrete, agora):
    # "aguardar" = ainda nao e a hora; "enviar" = passou da hora e o prazo nao venceu; "expirado" = prazo ja passou.
    aviso, prazo = momento_do_aviso(lembrete), _prazo(lembrete)
    if aviso is None:
        return "aguardar"
    if agora >= prazo:
        return "expirado"
    return "enviar" if agora >= aviso else "aguardar"


def buscar_cliente(cliente_id):
    linhas = _requisicao_supabase(
        "/rest/v1/clientes?id=eq." + urllib.parse.quote(cliente_id) + "&select=nome,empresa,email"
    )
    return linhas[0] if linhas else None


def email_do_chat(usuario_id, cliente):
    # E-mail do aviso do chat escolhido no "Vigiar chat" (supabase/chat_vigia_auto_20261203.sql); sem ele, o da conta.
    # Coluna ainda não criada (SQL não aplicado) ou falha na leitura: segue com o e-mail da conta.
    try:
        linhas = _requisicao_supabase("/rest/v1/avisos_celular_preferencias?usuario_id=eq." + urllib.parse.quote(usuario_id)
                                      + "&select=email_aviso_chat")
        escolhido = (linhas[0].get("email_aviso_chat") if linhas else None) or ""
    except Exception:
        escolhido = ""
    return escolhido.strip() or (cliente or {}).get("email")


def montar_link_pncp(numero_controle_pncp):
    m = re.match(r"^(\d{14})-\d+-(\d+)/(\d{4})$", numero_controle_pncp or "")
    if m:
        cnpj, seq, ano = m.group(1), str(int(m.group(2))), m.group(3)
        return "https://pncp.gov.br/app/editais/" + cnpj + "/" + ano + "/" + seq
    return "https://pncp.gov.br"


# ---------- Moldura dos e-mails (paleta A, 23/11) ----------
# Mesma técnica do boletim: coluna de 600px em tabelas com estilo inline (Gmail/Outlook), fontes do sistema e,
# nas áreas de cor da marca, background-image de cor única: o Gmail escuro troca background-color, mas não a
# imagem, então o botão royal continua com texto branco legível. Usada também pela cobrança.
URL_LOGO = "https://licitaplena.com.br/logo.png"  # PNG branco 1000x1000 (SVG não abre no Gmail/Outlook)
MARINHO, ROYAL, CIANO, CLARO = "#0A1B4F", "#1F4FD8", "#22D3EE", "#F2F7FF"
COR_TEXTO, COR_SUAVE, COR_LINHA = "#14213D", "#4A5878", "#DCE5F5"
FONTE = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
FONTE_TITULO = "font-family:Fraunces,Georgia,'Times New Roman',serif;"
RODAPE_EMPRESA = "LicitaPlena, uma solução HC Licitações, desenvolvida e operada pela HCM LTDA, CNPJ nº 28.786.260/0001-53, Manaus/AM."


def _fundo_fixo(cor):
    return "background-color:" + cor + ";background-image:linear-gradient(" + cor + "," + cor + ");"


def email_paragrafo(conteudo_html):
    return '<p style="margin:0 0 14px 0;' + FONTE + 'font-size:15px;line-height:23px;color:' + COR_TEXTO + ';">' + conteudo_html + '</p>'


def email_destaque(conteudo_html):
    # Caixa clara com fio ciano à esquerda: o dado principal (objeto, prazo, plano) fica separado do texto corrido.
    return ('<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px 0;"><tr>'
            '<td width="4" bgcolor="' + CIANO + '" style="' + _fundo_fixo(CIANO) + 'font-size:0;line-height:0;">&nbsp;</td>'
            '<td bgcolor="' + CLARO + '" style="background-color:' + CLARO + ';padding:14px 18px;' + FONTE
            + 'font-size:15px;line-height:22px;color:' + COR_TEXTO + ';">' + conteudo_html + '</td></tr></table>')


def email_botao(link, rotulo):
    return ('<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px 0;"><tr>'
            '<td align="center" bgcolor="' + ROYAL + '" style="' + _fundo_fixo(ROYAL) + 'border-radius:999px;">'
            '<a href="' + html.escape(link, quote=True) + '" class="lp-fixo" style="display:inline-block;' + FONTE
            + 'font-size:15px;font-weight:bold;line-height:20px;color:#ffffff;text-decoration:none;padding:13px 28px;border-radius:999px;">'
            + html.escape(rotulo) + '</a></td></tr></table>')


def moldura_email(rotulo, titulo, corpo_html, motivo):
    # rotulo: linha curta acima do título (tipo do aviso); motivo: por que a pessoa recebe (rodapé).
    f = FONTE
    return (
        '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">'
        '<title>LicitaPlena</title>'
        '<style>:root{color-scheme:light dark;supported-color-schemes:light dark;}'
        '@media (prefers-color-scheme: dark){.lp-fixo{color:#ffffff !important;}}'
        '[data-ogsc] .lp-fixo{color:#ffffff !important;}</style></head>'
        '<body style="margin:0;padding:0;background-color:' + CLARO + ';">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + CLARO + '"><tr>'
        '<td align="center" style="padding:24px 10px;">'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">'
        # 25/11: topo claro com texto marinho; texto branco sobre marinho "protegido" escurecia no Gmail iOS escuro.
        '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:16px 28px;border-radius:14px 14px 0 0;">'
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        '<td valign="middle" bgcolor="' + MARINHO + '" style="' + _fundo_fixo(MARINHO) + 'padding:5px;border-radius:9px;">'
        '<img src="' + URL_LOGO + '" width="28" height="28" alt="LicitaPlena" '
        'style="display:block;border:0;width:28px;height:28px;"></td>'
        '<td valign="middle" style="' + f + 'color:' + MARINHO + ';font-size:19px;font-weight:bold;letter-spacing:.2px;padding-left:10px;">LicitaPlena</td>'
        '</tr></table></td></tr>'
        '<tr><td height="3" bgcolor="' + CIANO + '" style="' + _fundo_fixo(CIANO) + 'font-size:0;line-height:0;height:3px;">&nbsp;</td></tr>'
        '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:28px 28px 12px 28px;border-radius:0 0 14px 14px;">'
        '<div style="' + f + 'font-size:12px;line-height:16px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:' + ROYAL
        + ';padding:0 0 8px 0;">' + html.escape(rotulo) + '</div>'
        '<div style="' + FONTE_TITULO + 'font-size:25px;line-height:31px;font-weight:600;color:' + MARINHO + ';padding:0 0 16px 0;">'
        # "e-mail" não quebra no hífen no celular.
        + html.escape(titulo).replace("e-mail", '<span style="white-space:nowrap;">e-mail</span>') + '</div>' + corpo_html + '</td></tr>'
        '<tr><td align="center" style="' + f + 'font-size:12px;line-height:19px;color:' + COR_SUAVE + ';padding:20px 16px 0 16px;">'
        + html.escape(motivo) + '<br>Dúvidas? Responda este e-mail ou escreva para '
        '<a href="mailto:' + RESPONDER_PARA + '" style="color:' + COR_SUAVE + ';text-decoration:underline;">' + RESPONDER_PARA + '</a>.<br><br>'
        + html.escape(RODAPE_EMPRESA) + '</td></tr>'
        '</table></td></tr></table></body></html>'
    )


def montar_corpo_email(nome_destinatario, lembrete):
    link = montar_link_pncp(lembrete.get("numero_controle_pncp"))
    objeto = lembrete.get("objeto_resumo") or lembrete.get("numero_controle_pncp") or "Licitação"
    dias_antes = lembrete.get("dias_antes")
    nota = (lembrete.get("nota") or "").strip()
    prazo = _prazo(lembrete)
    prazo_msg = " Prazo: " + prazo.astimezone(BRASILIA).strftime("%d/%m/%Y %H:%M") + " (Brasília)." if prazo else ""

    texto = (
        "Olá, " + nome_destinatario + "!\n\n"
        "Lembrete: faltam " + str(dias_antes) + " dia(s) para o prazo final de propostas "
        "desta licitação que você está acompanhando." + prazo_msg + "\n\n"
        "- " + objeto + "\n"
        "  Link PNCP: " + link + "\n"
    )
    if nota:
        texto += "\n  Sua nota: " + nota + "\n"

    prazo_html = ("<br><span style=\"color:" + COR_SUAVE + ";\">Prazo final: <strong style=\"color:" + COR_TEXTO + ";\">"
                  + prazo.astimezone(BRASILIA).strftime("%d/%m/%Y, %H:%M") + "</strong> (Brasília)</span>") if prazo else ""
    nota_html = email_paragrafo("<strong>Sua nota:</strong> " + html.escape(nota)) if nota else ""
    corpo = (
        email_paragrafo("Olá, " + html.escape(nome_destinatario) + "!")
        + email_paragrafo("Faltam <strong>" + str(dias_antes) + " dia(s)</strong> para o prazo final de propostas "
                          "desta licitação que você está acompanhando.")
        + email_destaque("<strong>" + html.escape(objeto) + "</strong>" + prazo_html)
        + nota_html + email_botao(link, "Ver o edital no PNCP")
    )
    html_corpo = moldura_email("Lembrete de prazo", "O prazo de proposta está chegando", corpo,
                               "Você recebe este aviso porque criou um lembrete para esta licitação no LicitaPlena.")
    return texto, html_corpo


def enviar_zeptomail(token, destino_email, nome_destinatario, texto, html_corpo, assunto=ASSUNTO_LEMBRETE,
                     remetente=REMETENTE_ZEPTO, nome_remetente=NOME_ZEPTO):
    token = re.sub(r"^Zoho-enczapikey\s+", "", token.strip()).strip("\"'").strip()
    corpo = {
        "from": {"address": remetente, "name": nome_remetente},
        "reply_to": [{"address": RESPONDER_PARA, "name": "LicitaPlena"}],
        "to": [{"email_address": {"address": destino_email, "name": nome_destinatario}}],
        "subject": assunto,
        "textbody": texto,
        "htmlbody": html_corpo,
    }
    req = urllib.request.Request(
        ZEPTOMAIL_URL, data=json.dumps(corpo).encode("utf-8"), method="POST",
        headers={"Accept": "application/json", "Content-Type": "application/json", "Authorization": "Zoho-enczapikey " + token},
    )
    try:
        with urllib.request.urlopen(req, timeout=20):
            pass
    except urllib.error.HTTPError as e:
        # Remetente recusado (SM_111/SM_113 ou "from"/"sender"): a mensagem diz qual endereço confirmar no Agent.
        corpo_erro = e.read().decode("utf-8", "replace")
        if re.search(r"SM_11[13]|sender|from|domain", corpo_erro, re.I):
            e.msg = "remetente recusado pelo ZeptoMail: confirme " + remetente + " como remetente verificado no Agent"
        raise


def enviar_email(destino_email, nome_destinatario, lembrete):
    texto, html_corpo = montar_corpo_email(nome_destinatario, lembrete)
    enviar_mensagem(destino_email, nome_destinatario, ASSUNTO_LEMBRETE, texto, html_corpo)


def enviar_mensagem(destino_email, nome_destinatario, assunto, texto, html_corpo, remetente=REMETENTE_ZEPTO, nome_remetente=NOME_ZEPTO):
    token = os.environ.get("ZEPTOMAIL_TOKEN")
    if token:
        enviar_zeptomail(token, destino_email, nome_destinatario, texto, html_corpo, assunto, remetente, nome_remetente)
        return
    remetente = os.environ["EMAIL_REMETENTE"]
    senha_app = os.environ["EMAIL_SENHA_APP"]

    msg = MIMEMultipart("alternative")
    msg["Subject"] = assunto
    msg["From"] = formataddr((str(Header(NOME_REMETENTE, "utf-8")), remetente))
    msg["To"] = destino_email
    msg["Reply-To"] = RESPONDER_PARA
    msg.attach(MIMEText(texto, "plain", "utf-8"))
    msg.attach(MIMEText(html_corpo, "html", "utf-8"))

    with smtplib.SMTP_SSL("smtp.gmail.com", 465) as servidor:
        servidor.login(remetente, senha_app)
        servidor.sendmail(remetente, [destino_email], msg.as_string())


def reservar_envio(lembrete_id):
    # PATCH condicional (enviado=eq.false): so uma rodada ganha a linha. Evita e-mail duplicado entre rodadas
    # simultaneas e reenvio de hora em hora se a gravacao pos-envio falhasse.
    ganhou = _requisicao_supabase(
        "/rest/v1/lembretes?id=eq." + urllib.parse.quote(lembrete_id) + "&enviado=eq.false",
        metodo="PATCH",
        corpo={"enviado": True, "enviado_em": datetime.now(timezone.utc).isoformat()},
        headers_extra={"Prefer": "return=representation"},
    )
    return bool(ganhou)


def liberar_envio(lembrete_id):
    # Envio falhou: devolve o lembrete para a fila (proxima hora tenta de novo).
    _requisicao_supabase(
        "/rest/v1/lembretes?id=eq." + urllib.parse.quote(lembrete_id),
        metodo="PATCH",
        corpo={"enviado": False, "enviado_em": None},
        headers_extra={"Prefer": "return=minimal"},
    )


def marcar_como_enviado(lembrete_id, enviado=True):
    _requisicao_supabase(
        "/rest/v1/lembretes?id=eq." + urllib.parse.quote(lembrete_id),
        metodo="PATCH",
        corpo={"enviado": True, **({"enviado_em": datetime.now(timezone.utc).isoformat()} if enviado else {})},
        headers_extra={"Prefer": "return=minimal"},
    )


# ---------- "Mudou algo no edital?" ----------

def carregar_mudancas_pendentes():
    return _requisicao_supabase(
        "/rest/v1/operacao_monitor_mudancas?alerta=eq.true&avisado_em=is.null&order=detectado_em.asc&limit=500"
        "&select=id,processo_id,empresa_id,tipo,resumo,detalhe,detectado_em,operacao_processos(objeto,numero,orgao,criado_por,organizacao_id,empresa_id)"
    ) or []


def ainda_tem_acesso(usuario_id, organizacao_id, empresa_id):
    # Mesma regra de pode_acessar_empresa_operacao (supabase/acesso_empresa_convites.sql): vínculo na organização e
    # (acesso à organização inteira ou à empresa do processo). Quem saiu da equipe não recebe mais aviso do processo.
    if not (usuario_id and organizacao_id and empresa_id):
        return False
    vinculos = _requisicao_supabase(
        "/rest/v1/operacao_membros?usuario_id=eq." + urllib.parse.quote(usuario_id)
        + "&organizacao_id=eq." + urllib.parse.quote(organizacao_id) + "&select=empresa_id"
    ) or []
    return any(v.get("empresa_id") in (None, empresa_id) for v in vinculos)


def _ids_filtro(ids):
    return "(" + ",".join(urllib.parse.quote(i) for i in ids) + ")"


def reservar_mudancas(ids):
    # PATCH condicional (avisado_em=is.null): so as linhas que esta rodada ganhou voltam; as outras ja foram avisadas.
    ganhas = _requisicao_supabase(
        "/rest/v1/operacao_monitor_mudancas?id=in." + _ids_filtro(ids) + "&avisado_em=is.null&select=id",
        metodo="PATCH",
        corpo={"avisado_em": datetime.now(timezone.utc).isoformat()},
        headers_extra={"Prefer": "return=representation"},
    ) or []
    return [g["id"] for g in ganhas]


def liberar_mudancas(ids):
    _requisicao_supabase(
        "/rest/v1/operacao_monitor_mudancas?id=in." + _ids_filtro(ids),
        metodo="PATCH", corpo={"avisado_em": None}, headers_extra={"Prefer": "return=minimal"},
    )


def _mudanca_recente(m, agora):
    try:
        detectado = datetime.fromisoformat(str(m.get("detectado_em")).replace("Z", "+00:00"))
    except ValueError:
        return False
    return agora - detectado <= timedelta(hours=AVISO_MUDANCA_MAX_HORAS)


def _link_do_portal(mudancas):
    # Só link https do próprio chat lido pelo robô (detalhe.link gravado por scripts/chat_portais.js).
    for m in mudancas:
        link = str(((m.get("detalhe") or {}).get("link")) or "")
        if link.startswith("https://"):
            return link
    return ""


def assunto_das_mudancas(processo, mudancas):
    processo = processo or {}
    if all(m.get("tipo") == "chat" for m in mudancas):
        quem = " / ".join(x for x in (processo.get("orgao"), processo.get("numero")) if x) or processo.get("objeto") or "licitação"
        return "\U0001F4AC Pregoeiro escreveu no chat \u2014 " + quem[:90]
    return "Mudou algo no edital: " + (processo.get("objeto") or "licitação")[:80]


def montar_corpo_mudancas(nome_destinatario, processo, empresa_id, processo_id, mudancas):
    objeto = (processo or {}).get("objeto") or "Licitação"
    numero = (processo or {}).get("numero") or ""
    link = SITE_URL + "/sistema?empresa=" + urllib.parse.quote(empresa_id or "") + "&processo=" + urllib.parse.quote(processo_id or "")
    chat = all(m.get("tipo") == "chat" for m in mudancas)
    link_portal = _link_do_portal(mudancas) if chat else ""
    intro = ("O pregoeiro escreveu no chat de um pregão que você acompanha:" if chat
             else "Mudou algo no edital de um processo que você acompanha:")
    tem_esclarecimento = any(m.get("tipo") in ("esclarecimento", "impugnacao") for m in mudancas)
    linhas = [(m.get("resumo") or "").strip() for m in mudancas]
    # Vigia parado muito tempo pode juntar dezenas de mensagens: o e-mail leva as mais recentes e diz quantas ficaram de fora.
    if len(linhas) > MAX_LINHAS_EMAIL:
        sobra = len(linhas) - MAX_LINHAS_EMAIL
        linhas = linhas[-MAX_LINHAS_EMAIL:] + ["e mais " + str(sobra) + " mensagem(ns) anterior(es): veja todas no LicitaPlena."]
    texto = (
        "Olá, " + nome_destinatario + "!\n\n"
        + intro + "\n"
        "- " + objeto + ((" (" + numero + ")") if numero else "") + "\n\n"
        + "".join("  - " + linha + "\n" for linha in linhas)
        + ("\n" + AVISO_ESCLARECIMENTO + "\n" if tem_esclarecimento else "")
        + ("\nAbrir o chat no portal: " + link_portal + "\n" if link_portal else "")
        + "\nAbrir o processo: " + link + "\n"
    )
    itens = "".join('<li style="margin:0 0 6px 0;">' + html.escape(linha) + "</li>" for linha in linhas)
    corpo = (
        email_paragrafo("Olá, " + html.escape(nome_destinatario) + "!")
        + email_paragrafo(html.escape(intro))
        + email_destaque("<strong>" + html.escape(objeto) + "</strong>" + ((" (" + html.escape(numero) + ")") if numero else "")
                         + '<ul style="margin:10px 0 0 0;padding:0 0 0 18px;">' + itens + "</ul>")
        + (email_paragrafo("<strong>" + html.escape(AVISO_ESCLARECIMENTO) + "</strong>") if tem_esclarecimento else "")
        + (email_botao(link_portal, "Abrir o chat no portal") if link_portal else "")
        + email_botao(link, "Abrir o processo no LicitaPlena")
    )
    html_corpo = moldura_email("Chat do pregoeiro" if chat else "Monitor do edital",
                               "Pregoeiro escreveu no chat" if chat else "Mudou algo no edital", corpo,
                               "Você recebe este aviso porque cadastrou este processo no LicitaPlena.")
    return texto, html_corpo


def _fechar_sem_destino(mudancas, so_registrar):
    # Sem destino o e-mail nunca vai sair: fecha (avisado_em) como a mudança velha. Antes ficava pendente 72 h e o alarme
    # do vigia (scripts/vigia_chat_alarme.js) via isso como falha de envio.
    if so_registrar:
        return
    try:
        reservar_mudancas([m["id"] for m in mudancas])
    except Exception as e:
        log("ERRO ao fechar mudanças sem destino de 1 processo: " + str(e))


def avisar_mudancas_edital(so_registrar=False, agora=None):
    agora = agora or datetime.now(timezone.utc)
    pendentes = carregar_mudancas_pendentes()
    velhas = [m["id"] for m in pendentes if not _mudanca_recente(m, agora)]
    if velhas and not so_registrar:
        reservar_mudancas(velhas)  # fecha sem enviar
    # Mensagem do chat sai em e-mail próprio (assunto do pregoeiro); o resto do processo, no e-mail do edital.
    por_processo = {}
    for m in pendentes:
        if m["id"] not in velhas:
            por_processo.setdefault((m["processo_id"], m.get("tipo") == "chat"), []).append(m)
    enviados = 0
    # Roda também no vigia do chat (repositório público, log aberto): o log nunca leva e-mail, processo nem texto.
    for (processo_id, chat), mudancas in por_processo.items():
        processo = mudancas[0].get("operacao_processos") or {}
        try:
            com_acesso = ainda_tem_acesso(processo.get("criado_por"), processo.get("organizacao_id"), processo.get("empresa_id"))
        except Exception as e:
            log("ERRO ao conferir o acesso de quem cadastrou 1 processo: " + str(e) + " (nada enviado)")
            continue
        if processo.get("criado_por") and not com_acesso:
            log("AVISO: quem cadastrou 1 processo não tem mais acesso à empresa; a mudança fica só no sistema.")
            _fechar_sem_destino(mudancas, so_registrar)
            continue
        cliente = buscar_cliente(processo["criado_por"]) if processo.get("criado_por") else None
        email = email_do_chat(processo["criado_por"], cliente) if chat and processo.get("criado_por") else (cliente or {}).get("email")
        if not email:
            log("AVISO: 1 processo sem e-mail de quem cadastrou; a mudança fica só no sistema.")
            _fechar_sem_destino(mudancas, so_registrar)
            continue
        nome = (cliente or {}).get("empresa") or (cliente or {}).get("nome") or "Cliente"
        if so_registrar:
            log("[SO REGISTRAR] enviaria " + str(len(mudancas)) + " mudança(s) de 1 processo.")
            enviados += 1
            continue
        try:
            ganhas = set(reservar_mudancas([m["id"] for m in mudancas]))
        except Exception as e:
            log("ERRO ao reservar mudanças de 1 processo: " + str(e) + " (nada enviado)")
            continue
        mudancas = [m for m in mudancas if m["id"] in ganhas]
        if not mudancas:
            continue
        texto, html_corpo = montar_corpo_mudancas(nome, processo, mudancas[0].get("empresa_id"), processo_id, mudancas)
        try:
            enviar_mensagem(email, nome, assunto_das_mudancas(processo, mudancas), texto, html_corpo)
            enviados += 1
            log("Aviso de mudança enviado (" + str(len(mudancas)) + " mudança(s)" + (", chat" if chat else "") + ").")
        except Exception as e:
            log("ERRO ao enviar aviso de 1 processo: " + str(e))
            try:
                liberar_mudancas([m["id"] for m in mudancas])
            except Exception as e2:
                log("ERRO ao devolver mudanças de 1 processo para a fila: " + str(e2))
    return enviados


# ---------- Vigia do chat parou (scripts/chat_portais.js) ----------

def avisar_vigia_parou(motivo, usuarios, agora=None):
    # Quem cadastrou os pregões vigiados + a equipe: ninguém pode achar que está coberto quando não está.
    agora = agora or datetime.now(timezone.utc)
    quando = agora.astimezone(BRASILIA).strftime("%d/%m/%Y às %H:%M")
    destinos = {}
    for u in usuarios:
        cliente = buscar_cliente(u) or {}
        email = email_do_chat(u, cliente)
        if email:
            destinos[email.lower()] = cliente.get("empresa") or cliente.get("nome") or "Cliente"
    destinos.setdefault(RESPONDER_PARA, "Equipe LicitaPlena")
    aviso = ("A partir de agora, mensagens do pregoeiro NÃO chegam no celular nem no e-mail. "
             "Acompanhe o chat direto no portal ou peça à equipe para ligar o vigia de novo.")
    enviados = 0
    for email, nome in destinos.items():
        texto = ("Olá, " + nome + "!\n\nParei de vigiar o chat do pregoeiro em " + quando + " (Brasília).\n"
                 "Motivo: " + motivo + "\n\n" + aviso + "\n")
        corpo = (email_paragrafo("Olá, " + html.escape(nome) + "!")
                 + email_paragrafo("Parei de vigiar o chat do pregoeiro em <strong>" + quando + "</strong> (Brasília).")
                 + email_destaque("Motivo: " + html.escape(motivo))
                 + email_paragrafo("<strong>" + html.escape(aviso) + "</strong>"))
        html_corpo = moldura_email("Vigia do chat", "Parei de vigiar o chat", corpo,
                                   "Você recebe este aviso porque acompanha um pregão vigiado pelo LicitaPlena.")
        try:
            enviar_mensagem(email, nome, "\u26A0\uFE0F Parei de vigiar o chat do pregoeiro", texto, html_corpo)
            enviados += 1
        except Exception as e:
            log("ERRO ao avisar que o vigia parou (1 endereço): " + str(e))
    log("Aviso de vigia parado enviado a " + str(enviados) + " endereço(s).")
    return enviados


# ---------- Pregão encerrado: paramos de vigiar o chat (scripts/monitor_processos.js carimba) ----------

ENCERRADOS_ESTADO = "vigia_encerrado_email"  # dados_robo: {"dia": "AAAA-MM-DD", "empresas": [...]} avisadas hoje
ENCERRADO_JANELA = timedelta(days=15)  # mesma janela do vigia (chat_portais.js DEPOIS_MS): sessão mais velha não é lida


def _data(bruto):
    try:
        d = datetime.fromisoformat(str(bruto).replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def planejar_encerrados(linhas, estado, agora, teto):
    # Pura. Devolve (envios {empresa_id: [linhas]}, ids para fechar sem e-mail).
    # Fecha sem e-mail: quem não marcou "Vigiar chat", sem quem cadastrou, sem data nenhuma da sessão (não dá para saber
    # se o aviso é velho) ou sessão fora da janela do vigia (pregão antigo encerrado = o vigia já não lia). Empresa já avisada hoje ou além do teto:
    # fica pendente para o dia seguinte (1 e-mail por empresa e dia).
    hoje = agora.astimezone(BRASILIA).date().isoformat()
    ja = set(estado.get("empresas") or []) if (estado or {}).get("dia") == hoje else set()
    envios, fechar = {}, []
    for l in linhas:
        p = l.get("operacao_processos") or {}
        datas = [d for d in (_data(l.get("encerramento_propostas")), _data(p.get("data_sessao"))) if d]
        if not p.get("chat_vigiar") or not p.get("criado_por") or not datas or agora - max(datas) > ENCERRADO_JANELA:
            fechar.append(l["processo_id"])
        elif l.get("empresa_id") not in ja:
            envios.setdefault(l.get("empresa_id"), []).append(l)
    vagas = max(0, teto - len(ja))
    return dict(list(envios.items())[:vagas]), fechar


def montar_corpo_encerrados(nome, linhas):
    def linha(l):
        p = l.get("operacao_processos") or {}
        quem = " / ".join(x for x in (p.get("orgao"), p.get("numero")) if x)
        return (p.get("objeto") or "Licitação")[:160] + ((" (" + quem + ")") if quem else "") + " — motivo: " + (l.get("chat_encerrado_motivo") or "licitação encerrada")
    itens = [linha(l) for l in linhas]
    aviso = "Se ainda houver algo a acompanhar nesse pregão (recurso, convocação), olhe direto no portal."
    texto = ("Olá, " + nome + "!\n\nParamos de vigiar o chat de:\n" + "".join("- " + i + "\n" for i in itens)
             + "\n" + aviso + "\n\nAbrir o LicitaPlena: " + SITE_URL + "/sistema\n")
    corpo = (email_paragrafo("Olá, " + html.escape(nome) + "!")
             + email_paragrafo("Paramos de vigiar o chat de:")
             + email_destaque('<ul style="margin:0;padding:0 0 0 18px;">'
                              + "".join('<li style="margin:0 0 6px 0;">' + html.escape(i) + "</li>" for i in itens) + "</ul>")
             + email_paragrafo(html.escape(aviso))
             + email_botao(SITE_URL + "/sistema", "Abrir o LicitaPlena"))
    html_corpo = moldura_email("Vigia do chat", "Pregão encerrado: paramos de vigiar", corpo,
                               "Você recebe este aviso porque cadastrou estes pregões no LicitaPlena e o vigia do chat estava ligado.")
    return texto, html_corpo


def _marcar_encerrados(ids, avisado):
    # avisado=True: reserva condicional (só quem ainda está nulo volta); False: devolve para a fila.
    filtro = "/rest/v1/operacao_monitor_processos?processo_id=in." + _ids_filtro(ids)
    if not avisado:
        _requisicao_supabase(filtro, metodo="PATCH", corpo={"chat_encerrado_avisado_em": None}, headers_extra={"Prefer": "return=minimal"})
        return []
    ganhas = _requisicao_supabase(filtro + "&chat_encerrado_avisado_em=is.null&select=processo_id", metodo="PATCH",
                                  corpo={"chat_encerrado_avisado_em": datetime.now(timezone.utc).isoformat()},
                                  headers_extra={"Prefer": "return=representation"}) or []
    return [g["processo_id"] for g in ganhas]


def avisar_vigia_encerrado(so_registrar=False, agora=None, enviar=None):
    if os.environ.get("VIGIA_ENCERRAR_EMAIL", "0") != "1":
        log("Aviso de pregão encerrado desligado (VIGIA_ENCERRAR_EMAIL).")
        return 0
    enviar = enviar or enviar_mensagem
    agora = agora or datetime.now(timezone.utc)
    teto = max(0, int(os.environ.get("VIGIA_ENCERRAR_EMAIL_MAX_DIA") or 30))
    linhas = _requisicao_supabase(
        "/rest/v1/operacao_monitor_processos?chat_encerrado_em=not.is.null&chat_encerrado_avisado_em=is.null"
        "&order=chat_encerrado_em.asc&limit=500&select=processo_id,empresa_id,encerramento_propostas,chat_encerrado_motivo,"
        "operacao_processos(objeto,numero,orgao,criado_por,organizacao_id,empresa_id,chat_vigiar,data_sessao)") or []
    if not linhas:
        return 0
    registro = _requisicao_supabase("/rest/v1/dados_robo?chave=eq." + ENCERRADOS_ESTADO + "&select=dado") or []
    estado = (registro[0].get("dado") if registro else None) or {}
    envios, fechar = planejar_encerrados(linhas, estado, agora, teto)
    if so_registrar:
        log("[SO REGISTRAR] pregão encerrado: " + str(len(envios)) + " empresa(s) a avisar, " + str(len(fechar)) + " a fechar sem e-mail.")
        return len(envios)
    if fechar:
        _marcar_encerrados(fechar, True)
    hoje = agora.astimezone(BRASILIA).date().isoformat()
    avisadas = set(estado.get("empresas") or []) if estado.get("dia") == hoje else set()
    enviados = 0
    # Log público (repositório aberto): nunca leva e-mail, processo nem objeto.
    for empresa_id, das_empresa in envios.items():
        por_usuario = {}
        for l in das_empresa:
            por_usuario.setdefault(l["operacao_processos"]["criado_por"], []).append(l)
        for usuario, suas in por_usuario.items():
            p = suas[0]["operacao_processos"]
            try:
                if not ainda_tem_acesso(usuario, p.get("organizacao_id"), p.get("empresa_id")):
                    _marcar_encerrados([l["processo_id"] for l in suas], True)
                    continue
                cliente = buscar_cliente(usuario) or {}
                email = email_do_chat(usuario, cliente)
                if not email:
                    _marcar_encerrados([l["processo_id"] for l in suas], True)
                    continue
                ganhas = set(_marcar_encerrados([l["processo_id"] for l in suas], True))
            except Exception as e:
                log("ERRO ao preparar aviso de pregão encerrado (1 empresa): " + str(e) + " (nada enviado)")
                continue
            suas = [l for l in suas if l["processo_id"] in ganhas]
            if not suas:
                continue
            nome = cliente.get("empresa") or cliente.get("nome") or "Cliente"
            texto, html_corpo = montar_corpo_encerrados(nome, suas)
            assunto = ("Paramos de vigiar o chat de " + str(len(suas)) + " pregões encerrados") if len(suas) > 1 \
                else "Paramos de vigiar o chat de 1 pregão encerrado"
            try:
                enviar(email, nome, assunto, texto, html_corpo)
                enviados += 1
                avisadas.add(empresa_id)
            except Exception as e:
                log("ERRO ao enviar aviso de pregão encerrado (1 empresa): " + str(e))
                try:
                    _marcar_encerrados([l["processo_id"] for l in suas], False)
                except Exception as e2:
                    log("ERRO ao devolver pregões encerrados para a fila: " + str(e2))
    if avisadas:
        _requisicao_supabase("/rest/v1/dados_robo?on_conflict=chave", metodo="POST",
                             corpo={"chave": ENCERRADOS_ESTADO, "dado": {"dia": hoje, "empresas": sorted(avisadas)}},
                             headers_extra={"Prefer": "resolution=merge-duplicates,return=minimal"})
    log("Aviso de pregão encerrado: " + str(enviados) + " e-mail(s), " + str(len(fechar)) + " fechado(s) sem e-mail.")
    return enviados


def avisar_auditoria_robos(alerta, agora=None):
    # Só o dono (RESPONDER_PARA): robô de editais ou boletim vermelho em 2 auditorias seguidas.
    agora = agora or datetime.now(timezone.utc)
    quando = agora.astimezone(BRASILIA).strftime("%d/%m/%Y às %H:%M")
    texto = ("Auditoria dos robôs em " + quando + " (Brasília).\n" + alerta + "\n\n"
             "O auditor já tentou rodar de novo e o problema continua. Veja em GitHub > Actions.\n")
    corpo = (email_paragrafo("Auditoria dos robôs em <strong>" + quando + "</strong> (Brasília).")
             + email_destaque(html.escape(alerta))
             + email_paragrafo("O auditor já tentou rodar de novo e o problema continua. Veja em GitHub &gt; Actions."))
    html_corpo = moldura_email("Auditoria dos robôs", "Robô vermelho", corpo,
                               "Você recebe este aviso porque é o dono do LicitaPlena.")
    enviar_mensagem(RESPONDER_PARA, "Dono LicitaPlena", "\u26A0\uFE0F Robô vermelho no LicitaPlena", texto, html_corpo)
    log("Alerta da auditoria dos robôs enviado ao dono.")


NOMES_PLANO = {"essencial": "Essencial", "empresa": "Empresa", "assessoria": "Assessoria"}
# Só olha cadastros recentes: aplicar o SQL não dispara aviso de todas as contas antigas de uma vez.
CADASTRO_JANELA_HORAS = 48


def montar_aviso_cadastro(cliente, plano_pedido=None):
    # E-mail ao dono (RESPONDER_PARA) de um cadastro novo. plano_pedido = assinaturas.plano_solicitado (o que a
    # pessoa escolheu quando difere do plano do teste); sem ele vale clientes.plano.
    def campo(chave):
        return " ".join(str(cliente.get(chave) or "").split()) or "-"  # sem quebra de linha: o valor vai para o assunto (cabeçalho)
    plano = plano_pedido or cliente.get("plano")
    plano_txt = NOMES_PLANO.get(plano, plano or "-")
    if plano_pedido and cliente.get("plano") and plano_pedido != cliente.get("plano"):
        plano_txt += " (testando " + NOMES_PLANO.get(cliente["plano"], cliente["plano"]) + ")"
    try:
        criado = datetime.fromisoformat(str(cliente.get("criado_em")).replace("Z", "+00:00"))
        quando = (criado if criado.tzinfo else criado.replace(tzinfo=timezone.utc)).astimezone(BRASILIA).strftime("%d/%m/%Y às %H:%M")
    except ValueError:
        quando = "-"
    linhas = [("Nome", campo("nome")), ("Empresa", campo("empresa")), ("CNPJ", campo("cnpj")), ("E-mail", campo("email")),
              ("Telefone", campo("telefone")), ("Plano", plano_txt), ("Cadastro em", quando + " (Brasília)")]
    texto = "Novo cadastro no LicitaPlena.\n\n" + "\n".join(r + ": " + v for r, v in linhas) + "\n\nVer no admin: " + SITE_URL.rstrip("/") + "/admin.html\n"
    corpo = (email_paragrafo("Alguém acabou de se cadastrar no LicitaPlena.")
             + email_destaque("<br>".join("<strong>" + r + ":</strong> " + html.escape(v) for r, v in linhas))
             + email_botao(SITE_URL.rstrip("/") + "/admin.html", "Abrir o admin"))
    html_corpo = moldura_email("Cadastro", "Novo cadastro", corpo, "Você recebe este aviso porque é o dono do LicitaPlena.")
    assunto = "Novo cadastro: " + (campo("empresa") if cliente.get("empresa") else campo("nome"))
    return assunto, texto, html_corpo


def avisar_cadastros_novos(so_registrar=False, agora=None, enviar=None):
    # Cadastro é direto no Supabase (cadastro.html -> signUp), sem function no meio: o robô de hora em hora avisa.
    # A marca em avisos_cadastro_dono (supabase/aviso_cadastro_dono_20261227.sql) é gravada ANTES de enviar e só a
    # rodada que gravou envia = nunca repete. Envio que falha apaga a marca e a próxima rodada tenta de novo.
    # Log público (repositório aberto): só contagens, nunca nome, e-mail ou CNPJ.
    enviar = enviar or enviar_mensagem
    agora = agora or datetime.now(timezone.utc)
    desde = urllib.parse.quote((agora - timedelta(hours=CADASTRO_JANELA_HORAS)).isoformat())
    clientes = _requisicao_supabase("/rest/v1/clientes?criado_em=gte." + desde + "&order=criado_em.asc&limit=200"  # shortcut: >200 cadastros em 48 h deixam o excesso sem aviso; paginar se acontecer
                                    "&select=id,nome,empresa,cnpj,email,telefone,plano,criado_em") or []
    if not clientes:
        return 0
    ids = ",".join(c["id"] for c in clientes)
    if so_registrar:
        ja = {m["cliente_id"] for m in (_requisicao_supabase("/rest/v1/avisos_cadastro_dono?cliente_id=in.(" + ids + ")&select=cliente_id") or [])}
        log("[SO REGISTRAR] cadastros novos: " + str(len([c for c in clientes if c["id"] not in ja])) + " aviso(s) ao dono.")
        return 0
    ganhos = _requisicao_supabase("/rest/v1/avisos_cadastro_dono?on_conflict=cliente_id", metodo="POST",
                                  corpo=[{"cliente_id": c["id"]} for c in clientes],
                                  headers_extra={"Prefer": "resolution=ignore-duplicates,return=representation"}) or []
    ganhos = {m["cliente_id"] for m in ganhos}
    novos = [c for c in clientes if c["id"] in ganhos]
    if not novos:
        return 0
    pedidos = {a["usuario_id"]: a.get("plano_solicitado") for a in (_requisicao_supabase(
        "/rest/v1/assinaturas?usuario_id=in.(" + ",".join(c["id"] for c in novos) + ")&select=usuario_id,plano_solicitado") or [])}
    enviados = 0
    for c in novos:
        assunto, texto, html_corpo = montar_aviso_cadastro(c, pedidos.get(c["id"]))
        try:
            enviar(RESPONDER_PARA, "Dono LicitaPlena", assunto, texto, html_corpo)
            enviados += 1
        except Exception as e:
            log("ERRO ao avisar o dono de 1 cadastro novo: " + type(e).__name__)  # só o tipo: mensagem de biblioteca pode trazer dado do cliente (log público)
            try:
                _requisicao_supabase("/rest/v1/avisos_cadastro_dono?cliente_id=eq." + urllib.parse.quote(c["id"]), metodo="DELETE",
                                     headers_extra={"Prefer": "return=minimal"})
            except Exception as e2:
                log("ERRO ao devolver 1 cadastro novo para a fila: " + str(e2))
    log("Cadastros novos: " + str(enviados) + " aviso(s) ao dono.")
    return enviados


def main():
    alerta_auditoria = os.environ.get("AUDITORIA_ROBOS_ALERTA")
    if alerta_auditoria:
        avisar_auditoria_robos(alerta_auditoria[:600])
        return
    motivo_parada = os.environ.get("VIGIA_PAREI_MOTIVO")
    if motivo_parada:
        usuarios = [u for u in os.environ.get("VIGIA_PAREI_USUARIOS", "").split(",") if re.fullmatch(r"[0-9a-fA-F-]{36}", u)]
        avisar_vigia_parou(motivo_parada[:300], usuarios)
        return
    if os.environ.get("LEMBRETES_SO_MUDANCAS") == "1":
        # Modo vigia (a cada 3 min): só o e-mail das mudanças e do chat; os lembretes de prazo ficam com a rodada de hora em hora.
        log("=== Mudanças de edital/chat: " + str(avisar_mudancas_edital()) + " aviso(s) enviado(s) ===")
        return
    log("=== Verificando lembretes de licitação pendentes ===")
    so_registrar = os.environ.get("LEMBRETES_SO_REGISTRAR") == "1"
    agora = datetime.now(timezone.utc)
    pendentes = carregar_lembretes_pendentes()
    expirados = [l for l in pendentes if situacao(l, agora) == "expirado"]
    hoje_lista = [l for l in pendentes if situacao(l, agora) == "enviar"]
    log(str(len(pendentes)) + " pendente(s): " + str(len(hoje_lista)) + " no momento do aviso, " + str(len(expirados)) + " com prazo vencido.")

    # Prazo vencido sem aviso (rodada perdida ou lembrete criado tarde): so fecha, sem e-mail fora de hora.
    if not so_registrar:
        for lembrete in expirados:
            marcar_como_enviado(lembrete["id"], enviado=False)

    enviados = 0
    for lembrete in hoje_lista:
        cliente = buscar_cliente(lembrete["cliente_id"])
        email = (cliente or {}).get("email")
        if not email:
            log("AVISO: lembrete " + lembrete["id"] + " sem e-mail de cliente encontrado, pulando.")
            continue
        nome = (cliente or {}).get("empresa") or (cliente or {}).get("nome") or "Cliente"
        if so_registrar:
            log("[SO REGISTRAR] enviaria o lembrete " + str(lembrete["id"]) + ": licitação " + str(lembrete.get("numero_controle_pncp")) + ", aviso " + str(lembrete.get("dias_antes")) + " dia(s) antes às " + str(lembrete.get("hora_aviso")) + "h.")
            enviados += 1
            continue
        try:
            reservado = reservar_envio(lembrete["id"])
        except Exception as e:
            log("ERRO ao reservar lembrete " + lembrete["id"] + ": " + str(e) + " (nada enviado)")
            continue
        if not reservado:
            log("Lembrete " + lembrete["id"] + " já reservado por outra rodada, pulando.")
            continue
        try:
            enviar_email(email, nome, lembrete)
            enviados += 1
            log("Lembrete " + str(lembrete["id"]) + " enviado (licitação " + str(lembrete.get("numero_controle_pncp")) + ").")
        except Exception as e:
            log("ERRO ao enviar lembrete " + lembrete["id"] + ": " + str(e))
            try:
                liberar_envio(lembrete["id"])
            except Exception as e2:
                log("ERRO ao devolver lembrete " + lembrete["id"] + " para a fila: " + str(e2))

    log("=== Concluído: " + str(enviados) + " lembrete(s) " + ("registrado(s), nada enviado" if so_registrar else "enviado(s)") + " ===")
    # Falha aqui (tabela ainda não criada, rede) não derruba os lembretes já enviados.
    try:
        avisos = avisar_mudancas_edital(so_registrar)
        log("=== Mudanças de edital: " + str(avisos) + " aviso(s) " + ("registrado(s)" if so_registrar else "enviado(s)") + " ===")
    except Exception as e:
        log("ERRO no aviso de mudanças de edital: " + str(e))
    # Sem o SQL (coluna ainda não existe) a leitura falha aqui e nada mais é afetado.
    try:
        avisar_vigia_encerrado(so_registrar)
    except Exception as e:
        log("ERRO no aviso de pregão encerrado: " + str(e))
    # Sem o SQL (tabela avisos_cadastro_dono) a gravação falha aqui e nada mais é afetado.
    try:
        avisar_cadastros_novos(so_registrar)
    except Exception as e:
        log("ERRO no aviso de cadastros novos: " + str(e))


if __name__ == "__main__":
    main()
