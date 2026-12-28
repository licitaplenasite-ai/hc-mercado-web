# -*- coding: utf-8 -*-
# Boletim diario de editais - versao para rodar no GitHub Actions (nuvem),
# em vez de na maquina do usuario. Mesma logica do busca_editais.py original,
# so mudou onde fica o "historico de editais ja vistos": agora vai em
# data/editais_vistos.json, dentro do repositorio, e o proprio workflow
# do GitHub Actions commita esse arquivo de volta a cada execucao - assim
# o historico persiste de um dia para o outro mesmo rodando num runner novo
# toda vez.
import os
import re
import json
import html
import time
import socket
import subprocess
from concurrent.futures import ThreadPoolExecutor
import unicodedata
import smtplib
import urllib.request
import urllib.parse
import urllib.error
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from email.header import Header
from datetime import date, datetime, timedelta, timezone

PASTA_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR_DADOS = os.path.join(PASTA_REPO, "data")
BASE_URL = "https://pncp.gov.br/api/consulta/v1/contratacoes/proposta"
ARQUIVO_HISTORICO = os.path.join(DIR_DADOS, "editais_vistos.json")
USER_AGENT_NAVEGADOR = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

NOME_REMETENTE = "LicitaPlena - Alertas de Editais"
# Envio: SÓ pelo ZeptoMail (ZEPTOMAIL_TOKEN, o mesmo dos lembretes e do site), remetente boletim@licitaplena.com.br.
# Decisão do dono (23/11): o boletim nunca mais sai do Gmail pessoal. Falha do ZeptoMail = mais uma tentativa depois de
# ESPERA_ZEPTO_SEGUNDOS; se falhar de novo, o erro vai para o log e para logs_boletim, sem trocar de remetente.
# Variáveis de ambiente:
#   ZEPTOMAIL_TOKEN (obrigatória)       Send Mail token do Agent do ZeptoMail (com ou sem o prefixo "Zoho-enczapikey").
#   SUPABASE_SERVICE_ROLE_KEY (obrig.)  histórico, clientes, edições e logs.
#   BOLETIM_GMAIL_RESERVA (padrão vazio = desligado)  "1" liga a reserva pelo Gmail SMTP (EMAIL_REMETENTE e
#                                       EMAIL_SENHA_APP) depois das 2 falhas do ZeptoMail. Só para emergência.
#   BOLETIM_SOMENTE_EMAIL (padrão vazio) modo de teste: manda só para as contas com esse e-mail e não grava nada
#                                       (sem marcar editais como vistos, sem criar/numerar edição, sem logs_boletim,
#                                       sem Prospecta e sem WhatsApp). Input "somente_email" do workflow.
#   JORNAIS_SEMPRE (padrão vazio)       "1" manda os jornais em qualquer rodada (testes).
ZEPTOMAIL_URL = "https://api.zeptomail.com/v1.1/email"
TENTATIVAS_ZEPTO = 2
ESPERA_ZEPTO_SEGUNDOS = 15
# Remetente do boletim (domínio verificado no ZeptoMail; não precisa de caixa). Respostas vão ao dono (Reply-To).
REMETENTE_ZEPTO = "boletim@licitaplena.com.br"
NOME_ZEPTO = "LicitaPlena Boletim"
RESPONDER_PARA = "licitaplena@licitaplena.com.br"

TODAS_UFS = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB",
             "PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"]

# ---- DESTINATARIOS (edite aqui so pra casos manuais, fora do fluxo normal do painel) ----
# Qualquer cliente aprovado no admin (Supabase) ja entra sozinho via carregar_clientes_aprovados(),
# usando o segmento/estado que ELE configurou em "Minha conta" - nao duplique o e-mail dele aqui
# tambem, porque um e-mail que aparecer nos dois lugares usa so a entrada fixa (ve montar_lista_
# destinatarios() abaixo) e ignora silenciosamente o que a pessoa configurou no painel. Foi
# exatamente isso que causou o Harreson (cadastrado no Supabase so com AM) receber editais de
# RR: sobrava aqui uma entrada fixa antiga dele com ["AM", "RR"]. Removida.
# ufs: lista de siglas (ex: ["AM","RR"]) ou None para buscar em todo o Brasil
# palavras_chave: use radicais de palavra (sem plural/genero fixo) para pegar mais variacoes
#
# whatsapp (opcional): alem do e-mail, tambem manda um resumo por WhatsApp via CallMeBot
# (API gratuita, nao-oficial). Pra ativar pra um destinatario:
#   1) Salve o numero +34 644 59 71 40 nos contatos do WhatsApp do destinatario.
#   2) Do WhatsApp desse numero, mande a mensagem: "I allow callmebot to send me messages"
#      pro contato salvo no passo 1.
#   3) O bot responde com um "apikey" (numero). Cole esse apikey aqui embaixo.
#   4) Preencha "telefone" com o numero completo do destinatario, com DDI+DDD, sem
#      espacos/traco/parenteses (ex: "5592912345678" pra um numero de Manaus/AM).
# Se "whatsapp" for None, o boletim desse destinatario continua indo so por e-mail.
DESTINATARIOS = []
# ---------------------------------------------------------------------

# Alem da lista fixa acima, o boletim tambem manda pra clientes aprovados no painel
# de admin (tabela public.clientes no Supabase, status="aprovado" - ver admin.html).
# Cada cliente escolhe um ou mais "segmento" no cadastro (lista fechada, ver
# SEGMENTOS_CADASTRO em cadastro.html); o mapa abaixo traduz cada segmento pros
# radicais de palavra que o filtro do boletim usa. Ajuste os radicais aqui se um
# segmento estiver trazendo edital errado ou de menos.
SEGMENTO_PARA_PALAVRAS_CHAVE = {
    "AGROPECUÁRIO": ["agropecuari", "agricola", "rural", "pecuaria", "fertilizante", "semente", "racao"],
    "ALIMENTAÇÃO": ["aliment", "merenda", "refeicao", "hortifruti", "genero aliment"],
    "ARMAZENAGEM": ["armazen", "deposito", "estoc", "prateleira"],
    "ASSESSORIAS": ["assessoria", "consultoria", "auditoria", "juridic", "contabil"],
    "CARTÕES": ["cartao"],
    "COMBUSTÍVEIS": ["combustivel", "gasolina", "diesel", "etanol", "gnv"],
    "COMUNICAÇÃO/IDENTIFICAÇÃO VISUAL": ["comunicacao visual", "sinalizacao", "placa", "adesivo", "grafica"],
    "CONCESSÕES/EXPLORAÇÃO/IMÓVEL": ["concessao", "locacao de imovel", "imobiliari"],
    "CONFECÇÕES/DECORAÇÃO": ["confeccao", "uniforme", "tecido", "decoracao", "enxoval"],
    "DIDÁTICO": ["didatico", "material escolar", "livro", "apostila"],
    "ELETRO ELETRÔNICOS/ÓTICA": ["eletroeletronic", "eletronico", "otica", "oculos"],
    "EMBALAGENS E LACRES": ["embalagem", "lacre"],
    "ENGENHARIA - Materiais": ["material de construcao", "cimento", "concreto", "ferragem"],
    "ENGENHARIA - Serviços": ["engenharia", "obra", "reforma", "construcao civil", "pavimentacao"],
    "EQUIPAMENTOS/FERRAMENTAS": ["equipamento", "ferramenta", "maquinario"],
    "ESCRITÓRIO E GRÁFICA": ["material de escritorio", "papelaria", "expediente", "grafica"],
    "ESPECIALIZADOS": [],  # generico demais - sem radical proprio, revise o cadastro manualmente
    "ESPORTIVOS/MUSICAIS": ["esportivo", "instrumento musical", "academia"],
    "EVENTOS": ["evento", "cerimonial"],
    "FERROVIÁRIOS": ["ferroviari"],
    "FUNERÁRIA": ["funerari", "funeral"],
    "HOSPEDAGEM": ["hospedagem", "hotel", "pousada"],
    "INFANTIL/PLAYGROUND": ["infantil", "playground", "brinquedo"],
    "INFORMÁTICA": ["informatica", "computador", "software", "notebook"],
    "INSTALAÇÕES": ["instalacao eletric", "instalacao hidraulic", "ar condicionado", "manutencao predial"],
    "LEILÕES": ["leilao"],
    "MOBILIÁRIOS": ["mobiliari", "movel planejado", "cadeira", "armario"],
    "PASSAGENS": ["passagem aerea", "passagem rodoviaria"],
    "PETROBRAS": ["petrobras", "petroleo"],
    "PRESTAÇÃO DE SERVIÇOS - Mão de Obra": ["mao de obra", "terceirizacao", "prestacao de servico"],
    "PRODUTOS DE LIMPEZA": ["limpeza", "higiene", "produto de limpeza"],
    "PUBLICIDADE": ["publicidade", "propaganda", "midia"],
    "QUÍMICOS": ["quimico", "reagente"],
    "SAÚDE": ["hospitalar", "saude", "medico", "medica", "medicament", "medicac", "farmaceutic", "enfermagem", "clinic", "odontolog"],
    "SEGURANÇA/PROTEÇÃO": ["seguranca", "vigilancia", "alarme", "cftv"],
    "SEGUROS": ["seguro"],
    "SISTEMA DE VALES": ["vale alimentacao", "vale refeicao", "vale transporte", "cartao beneficio"],
    "TRANSPORTES AÉREOS": ["transporte aereo", "aviacao", "aeronave"],
    "TRANSPORTES NÁUTICOS": ["transporte nautico", "embarcacao", "naval"],
    "TRANSPORTES RODOVIÁRIOS": ["transporte rodoviario", "veiculo", "onibus", "frete"],
}


def mascarar_email(texto):
    # LGPD: o log do Actions é público (repositório público). "fulano@gmail.com" vira "fu***@gmail.com".
    return re.sub(r"([\w.+-]{1,2})[\w.+-]*@([\w-]+\.[\w.]+)", r"\1***@\2", str(texto))


def log(msg):
    linha = "[" + datetime.now().strftime("%d/%m/%Y %H:%M:%S") + "] " + mascarar_email(msg)
    print(linha, flush=True)
def hoje_e_feriado_nacional():
    try:
        import holidays
    except ImportError:
        log("AVISO: biblioteca 'holidays' nao encontrada, pulando checagem de feriado.")
        return None
    hoje = hoje_brasilia()  # o runner roda em UTC: depois das 21h de Brasília date.today() já é o dia seguinte
    feriados_br = holidays.Brazil()
    if hoje in feriados_br:
        return feriados_br.get(hoje)
    return None


# O historico de editais ja vistos costumava ficar em data/editais_vistos.json,
# commitado no git a cada execucao do robo - isso disparava uma publicacao completa
# do site no Netlify toda vez (mesmo o historico sendo so um arquivinho de controle
# interno que ninguem ve). Agora ele mora na tabela public.dados_robo do Supabase
# (mesmo padrao usado pelos robos em Node - ver scripts/supabase_dados.js), entao
# o robo do boletim para de fazer commit/push no repositorio.
SUPABASE_URL = "https://lsqjamqvmrcyrvowndiu.supabase.co"


def _chave_servico():
    chave = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not chave:
        raise RuntimeError(
            "SUPABASE_SERVICE_ROLE_KEY nao configurada (Settings > Secrets and "
            "variables > Actions no repositorio do GitHub)."
        )
    return chave


def carregar_historico():
    chave = _chave_servico()
    url = SUPABASE_URL + "/rest/v1/dados_robo?chave=eq.editais_vistos&select=dado"
    req = urllib.request.Request(url, headers={
        "apikey": chave,
        "Authorization": "Bearer " + chave,
    })
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            linhas = json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        # None (e nao {}): historico vazio faria todo cliente parecer novo, reenviando o dia e os atrasados de D-1 (E1).
        log("AVISO: falha ao carregar historico do Supabase (" + str(e) + ").")
        return None
    if not linhas:
        return {}
    dados = linhas[0].get("dado")
    if isinstance(dados, list):
        novo = {}
        for d in DESTINATARIOS:
            novo[d["email"]] = list(dados)
        return novo
    return dados or {}


def salvar_historico(vistos):
    chave = _chave_servico()
    url = SUPABASE_URL + "/rest/v1/dados_robo?on_conflict=chave"
    corpo = json.dumps([{
        "chave": "editais_vistos",
        "dado": vistos,
        "atualizado_em": datetime.utcnow().isoformat() + "Z",
    }]).encode("utf-8")
    req = urllib.request.Request(url, data=corpo, method="POST", headers={
        "apikey": chave,
        "Authorization": "Bearer " + chave,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    })
    with urllib.request.urlopen(req, timeout=20) as resp:
        resp.read()


def carregar_clientes_aprovados():
    # Cliente aprovado no painel de admin (public.clientes, status="aprovado") passa a
    # entrar no boletim automaticamente - sem precisar editar DESTINATARIOS a mao. Se o
    # cadastro dele nao tiver segmento ou estado de interesse definido, ele fica de fora
    # (com aviso no log) ate o cadastro ser completado, em vez de mandar edital de
    # qualquer UF/assunto pra ele.
    chave = _chave_servico()
    url = (SUPABASE_URL + "/rest/v1/clientes?status=eq.aprovado"
           "&select=id,nome,empresa,email,segmento,estados_interesse")
    req = urllib.request.Request(url, headers={
        "apikey": chave,
        "Authorization": "Bearer " + chave,
    })
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            clientes = json.loads(resp.read().decode("utf-8"))
    except Exception as e:
        log("AVISO: falha ao carregar clientes aprovados do Supabase (" + str(e) + ").")
        return []

    destinatarios = []
    for c in clientes:
        email = (c.get("email") or "").strip()
        nome = (c.get("empresa") or c.get("nome") or email or "Cliente").strip()
        if not email:
            continue

        palavras = []
        for seg in (c.get("segmento") or []):
            palavras.extend(SEGMENTO_PARA_PALAVRAS_CHAVE.get(seg, []))
        palavras = list(dict.fromkeys(palavras))  # remove duplicatas mantendo a ordem
        if not palavras:
            log("AVISO: cliente '" + nome + "' (" + email + ") aprovado mas sem segmento "
                "reconhecido no cadastro - boletim nao enviado pra ele ate o cadastro ser revisado.")
            continue

        estados = c.get("estados_interesse") or []
        if not estados:
            log("AVISO: cliente '" + nome + "' (" + email + ") aprovado mas sem estado de "
                "interesse definido no cadastro - boletim nao enviado pra ele ate o cadastro ser revisado.")
            continue
        ufs = None if len(estados) >= len(TODAS_UFS) else estados

        destinatarios.append({
            "id": c.get("id"),
            "nome": nome,
            "email": email,
            "ufs": ufs,
            "palavras_chave": palavras,
            "whatsapp": None,
        })
    return destinatarios


# ---- Boletim por empresa e jornais (filtros salvos com nome) ----
# Pedido do dono (19-20/11): cada empresa (CNPJ) da organizacao tem o proprio filtro do Boletim
# (tabela boletim_filtros_empresa, supabase/boletim_por_empresa.sql) e recebe um e-mail proprio, com o
# nome da empresa no assunto. Quem ja tem filtro por empresa deixa de receber o boletim antigo da conta
# (segmento do cadastro). Cada filtro salvo com o e-mail ligado (filtro.jornal = true) vira mais um
# e-mail diario separado, so na primeira rodada do dia e so quando ha licitacao nova.
HORA_LIMITE_JORNAIS = int(os.environ.get("HORA_LIMITE_JORNAIS", "10"))  # rodada das 06h de Brasilia


def _get_json(caminho):
    chave = _chave_servico()
    req = urllib.request.Request(SUPABASE_URL + "/rest/v1/" + caminho, headers={"apikey": chave, "Authorization": "Bearer " + chave})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _clientes_aprovados_por_id(ids):
    ids = sorted({i for i in ids if i})
    if not ids:
        return {}
    linhas = _get_json("clientes?status=eq.aprovado&select=id,nome,empresa,email&id=in.(" + ",".join(ids) + ")")
    return {c["id"]: c for c in linhas if (c.get("email") or "").strip()}


def _palavras_do_texto(texto):
    return [p.strip() for p in str(texto or "").split(",") if p.strip()]


def _ufs_do_filtro(filtro):
    ufs = [str(u).upper() for u in (filtro.get("ufs") or []) if str(u).upper() in TODAS_UFS]
    return ufs or None


def carregar_boletins_por_empresa():
    # Devolve (destinatarios, ids de clientes que ja usam boletim por empresa). Sem a tabela, ([], set()).
    try:
        linhas = _get_json("boletim_filtros_empresa?select=empresa_id,cliente_id,filtro,operacao_empresas(razao_social,ativo)")
        clientes = _clientes_aprovados_por_id([l.get("cliente_id") for l in linhas])
    except Exception as e:
        log("AVISO: boletim por empresa indisponivel (" + str(e) + "); seguindo so com o boletim da conta.")
        return [], set()
    destinatarios = []
    for l in linhas:
        empresa = l.get("operacao_empresas") or {}
        c = clientes.get(l.get("cliente_id"))
        palavras = _palavras_do_texto((l.get("filtro") or {}).get("palavrasRaw"))
        if not c or not palavras or empresa.get("ativo") is False:
            continue
        nome_empresa = (empresa.get("razao_social") or "Empresa").strip()
        destinatarios.append({
            "id": c["id"], "nome": nome_empresa, "email": c["email"].strip(), "ufs": _ufs_do_filtro(l.get("filtro") or {}),
            "palavras_chave": palavras, "whatsapp": None,
            "chave_historico": "empresa:" + str(l.get("empresa_id")),
            # "Nao quero ver" e "Precisa ter tambem" do filtro do Boletim (painel.html, salvarFiltroBoletim).
            "excluir": (l.get("filtro") or {}).get("excluir"), "limitar": (l.get("filtro") or {}).get("limitar"),
        })
    return destinatarios, {d["id"] for d in destinatarios}


def carregar_jornais():
    try:
        try:
            linhas = _get_json("filtros_salvos?select=id,nome,filtro,cliente_id,empresa_id,operacao_empresas(razao_social)&filtro->>jornal=eq.true&limit=2000")
        except urllib.error.HTTPError:
            linhas = _get_json("filtros_salvos?select=id,nome,filtro,cliente_id&filtro->>jornal=eq.true&limit=2000")  # sem boletim_por_empresa.sql
        clientes = _clientes_aprovados_por_id([l.get("cliente_id") for l in linhas])
    except Exception as e:
        log("AVISO: jornais indisponiveis (" + str(e) + ").")
        return []
    jornais = []
    for l in linhas:
        c = clientes.get(l.get("cliente_id"))
        filtro = l.get("filtro") or {}
        if not c or not _palavras_do_texto(filtro.get("palavrasRaw")):
            continue
        empresa = ((l.get("operacao_empresas") or {}).get("razao_social") or "").strip()
        jornais.append({"id": l["id"], "nome": (l.get("nome") or "Jornal").strip(), "empresa": empresa, "filtro": filtro,
                        "cliente_id": c["id"], "email": c["email"].strip()})
    return jornais


# Mesmos nomes de portal-origem.js (o primeiro padrao que casar vence).
PORTAIS_ORIGEM = [
    (r"compras\.gov|comprasnet|comprasgov|siasg|cnetmobile", "Compras.gov.br"),
    (r"ecustomize|portal de compras publicas|portaldecompraspublicas", "Portal de Compras Públicas"),
    (r"licitanet", "Licitanet"), (r"\bbll\b", "BLL"), (r"bolsa nacional de compras|\bbnc\b", "BNC"),
    (r"bbmnet|\bbbm\b", "BBMNET"), (r"br ?conectado", "BR Conectado"),
    (r"licitacoes-e\b|licitacoes e bb|banco do brasil", "Licitações-e (BB)"), (r"licitar digital", "Licitar Digital"),
    (r"licita ?\+ ?brasil|licita mais brasil", "Licita+Brasil"), (r"licitacon", "LicitaCon (TCE-RS)"),
]
MODALIDADES_JORNAL = ["pregao", "dispensa", "concorrencia", "inexigibilidade", "credenciamento", "leilao"]
ME_EPP = re.compile(r"exclusiv\w*\b.{0,60}\b(me|epp|mei|microempresas?|pequeno porte)\b|\b(me|epp)\s*/\s*(me|epp)\b.{0,30}exclusiv")
SRP = re.compile(r"registro de precos?\b|\bsrp\b|\bata de registro\b")


def _norm(texto):
    return " ".join(_normalizar(texto).split())


def portal_do_edital(e):
    n = _norm(e.get("usuarioNome"))
    if not n:
        return None
    for padrao, nome in PORTAIS_ORIGEM:
        if re.search(padrao, n):
            return nome
    return (e.get("usuarioNome") or "").strip()[:80]


def _numero(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


def _distancia_km(a, b):
    import math
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(min(1, math.sqrt(h)))


_CENTROIDES = None


def _centroides():
    global _CENTROIDES
    if _CENTROIDES is None:
        with open(os.path.join(DIR_DADOS, "municipios-centroides.json"), encoding="utf-8") as f:
            _CENTROIDES = {(_norm(m[0]), m[1]): (m[2], m[3]) for m in json.load(f)["m"]}
    return _CENTROIDES


# "Nao quero ver" e "Precisa ter tambem": copia de CasarTermos.contem (casar-termos.js), palavra inteira + plural e sem
# sinonimos. Auditoria 27/12: o trecho do texto fazia "ar" excluir "material hospitalar" e "pneus" nao excluir "pneu".
# Aqui em Python porque roda edital a edital; test_boletim_editais.py confere com o node que as duas dao o mesmo.
_LIGACAO = {"de", "da", "do", "das", "dos", "e", "a", "o", "as", "os", "para", "em", "com", "na", "no"}


def _singular(p):
    # singular() de termos-mercado.js
    if len(p) <= 3:
        return p
    for padrao, troca in ((r"[oa]es$", "ao"), (r"eis$", "el"), (r"ais$", "al")):
        if re.search(padrao, p):
            return p[:-3] + troca
    if re.search(r"(r|z|s)es$", p):
        return p[:-2]
    if p.endswith("ns"):
        return p[:-2] + "m"
    if re.search(r"[^su]s$", p):
        return p[:-1]
    return p


def _palavras_termo(texto):
    # palavras() de casar-termos.js
    ps = [_singular(p) for p in re.split(r"[^a-z0-9]+", _normalizar(texto)) if p and p not in _LIGACAO]
    return [re.sub(r"oi$", "ol", re.sub(r"us$", "u", p)) if len(p) > 4 else p for p in ps]


def _contem_termo(texto, termo):
    ps = _palavras_termo(termo)
    if not ps:
        return False
    lista = _palavras_termo(texto)
    conjunto = set(lista)
    radical = re.compile(r"[bcdfgjknpqtvxi]$")
    return all(p in conjunto or (len(p) >= 4 and radical.search(p) and any(w.startswith(p) for w in lista)) for p in ps)


def _passa_no_jornal(e, f):
    # As palavras do filtro ja passaram em filtrar_jornal (mesma regra do boletim); aqui o resto do filtro.
    texto_objeto = e.get("objetoCompra")
    objeto = _norm(texto_objeto)
    unidade, orgao = e.get("unidadeOrgao") or {}, e.get("orgaoEntidade") or {}
    # Termo que some ao normalizar (ex.: acento solto) não exclui nada nem é exigido.
    if any(_contem_termo(texto_objeto, p) for p in _palavras_do_texto(f.get("excluir"))):
        return False
    if not all(_contem_termo(texto_objeto, p) for p in _palavras_do_texto(f.get("limitar")) if _palavras_termo(p)):
        return False
    # Nome inteiro: "Boa Vista" não traz "Boa Vista do Ramos".
    # Hifen, apostrofo e espaco duplo nao contam ("Pau-d'Arco" = "Pau d Arco").
    nome_municipio = lambda v: _norm(re.sub(r"[-'’]", " ", v or ""))  # noqa: E731
    if f.get("municipio") and nome_municipio(f["municipio"]) != nome_municipio(unidade.get("municipioNome")):
        return False
    if f.get("orgaoTexto") and _norm(f["orgaoTexto"]) not in _norm(orgao.get("razaoSocial")):
        return False
    esfera = {"F": "federal", "E": "estadual", "D": "estadual", "M": "municipal"}.get(orgao.get("esferaId"), "")
    if f.get("esfera") and esfera != f["esfera"]:
        return False
    valor = _numero(e.get("valorTotalEstimado"))
    # Sem valor (vazio ou 0 = sigiloso) não dá para confirmar a faixa: fica de fora, também só com o máximo.
    if (f.get("valorMin") or f.get("valorMax")) and not valor:
        return False
    if f.get("valorMin") and _numero(f["valorMin"]) is not None and valor < _numero(f["valorMin"]):
        return False
    if f.get("valorMax") and _numero(f["valorMax"]) is not None and valor > _numero(f["valorMax"]):
        return False
    modalidade = next((m for m in MODALIDADES_JORNAL if m in _norm(e.get("modalidadeNome"))), "")
    if f.get("modalidade") and modalidade != f["modalidade"]:
        return False
    if f.get("portal") and portal_do_edital(e) != f["portal"]:
        return False
    if f.get("mePp") is True and not ME_EPP.search(objeto):
        return False
    if f.get("excluirSrp") is True and (e.get("srp") is True or SRP.search(objeto)):
        return False
    raio = f.get("raio")
    if raio:
        origem = _centroides().get((_norm(raio.get("municipio")), raio.get("uf")))
        destino = _centroides().get((_norm(unidade.get("municipioNome")), unidade.get("ufSigla")))
        if not origem or not destino or _distancia_km(origem, destino) > float(raio.get("km") or 0):
            return False
    return True


def filtrar_jornal(editais, filtro, achados=None):
    da_uf = filtrar_por_palavra_chave(filtrar_por_uf_exata(editais, _ufs_do_filtro(filtro)), _palavras_do_texto(filtro.get("palavrasRaw")), achados)
    return [e for e in da_uf if _passa_no_jornal(e, filtro)]


def e_rodada_dos_jornais(agora=None):
    agora = agora or datetime.now(timezone(timedelta(hours=-3)))
    return os.environ.get("JORNAIS_SEMPRE") == "1" or agora.hour < HORA_LIMITE_JORNAIS


def montar_lista_destinatarios():
    dinamicos = carregar_clientes_aprovados()
    por_empresa, com_empresa = carregar_boletins_por_empresa()
    emails_fixos = {d["email"].strip().lower() for d in DESTINATARIOS}
    # Quem ja tem filtro por empresa recebe um boletim por empresa no lugar do boletim da conta.
    extras = [d for d in dinamicos if d["email"].strip().lower() not in emails_fixos and d.get("id") not in com_empresa]
    return DESTINATARIOS + extras + por_empresa


def data_final_busca():
    # dataFinal filtra pelo prazo de encerramento da proposta (nao pela data de hoje).
    # Usar so a data de hoje faz a API devolver apenas editais que encerram HOJE.
    # Estendendo a janela pegamos todos os editais com proposta aberta atualmente.
    from datetime import timedelta
    return (date.today() + timedelta(days=365)).strftime("%Y%m%d")


def buscar_pagina(uf, pagina):
    params = {
        "uf": uf,
        "dataFinal": data_final_busca(),
        "pagina": pagina,
        "tamanhoPagina": 50,
    }
    url = BASE_URL + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={
        "Accept": "application/json",
        "User-Agent": USER_AGENT_NAVEGADOR,
    })
    tentativas_429 = 0
    esperas_retry = [3, 6, 12, 24]
    tentativas_retry = 0
    while True:
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                corpo = resp.read().decode("utf-8")
            if not corpo.strip():
                return {"data": [], "totalPaginas": 1}
            return json.loads(corpo)
        except urllib.error.HTTPError as e:
            if e.code == 429 and tentativas_429 < 5:
                tentativas_429 += 1
                time.sleep(3 * tentativas_429)
                continue
            if e.code == 503 and tentativas_retry < len(esperas_retry):
                time.sleep(esperas_retry[tentativas_retry])
                tentativas_retry += 1
                continue
            raise
        except (socket.timeout, urllib.error.URLError) as e:
            if tentativas_retry < len(esperas_retry):
                time.sleep(esperas_retry[tentativas_retry])
                tentativas_retry += 1
                continue
            raise


def buscar_todos_editais(uf):
    editais = []
    pagina = 1
    while True:
        try:
            dados = buscar_pagina(uf, pagina)
        except urllib.error.HTTPError as e:
            if e.code == 422:
                break
            raise
        itens = dados.get("data", [])
        if not itens:
            break
        editais.extend(itens)
        total_paginas = dados.get("totalPaginas", 1)
        if pagina >= total_paginas:
            break
        pagina += 1
        time.sleep(0.4)
    return editais


FALHAS_SEGUIDAS_PNCP = 2  # cada UF sem resposta gasta ~3 min; 27 delas passariam dos 60 min do job e ninguem receberia


def buscar_pool_por_uf(lista_ufs):
    pool, falhas = {}, 0
    for uf in lista_ufs:
        if falhas >= FALHAS_SEGUIDAS_PNCP:
            pool[uf] = abertas_da_coleta(uf)
            continue
        log("Buscando editais em " + uf + "...")
        try:
            pool[uf] = buscar_todos_editais(uf)
            falhas = 0
        except Exception as e:
            log("ERRO ao buscar UF " + uf + ": " + str(e))
            falhas += 1
            pool[uf] = abertas_da_coleta(uf)
        time.sleep(1.2)
    return somar_sistema_s(somar_fontes_fora_pncp(pool, lista_ufs), {str(u).upper() for u in lista_ufs})


# Reserva (18/12: PNCP sem responder por 6 min deixou AM e RR vazios na rodada das 13h): os editais abertos da UF que o
# robo de coleta ja gravou em oportunidades_abertas. Pode faltar o publicado na ultima hora; a proxima rodada completa.
def abertas_da_coleta(uf):
    base = ("oportunidades_abertas?select=chave,dado&chave=not.like.fonte:*&uf=eq." + uf + "&encerramento=gte."
            + date.today().isoformat() + "&order=chave.asc&limit=" + str(PAGINA_FONTES_FORA_PNCP))
    editais, ultima = [], None
    try:
        while True:
            pagina = _get_json(base + ("" if ultima is None else "&chave=gt." + urllib.parse.quote(ultima, safe="")))
            if not pagina:
                break
            editais.extend(edital_fora_do_pncp(dict(linha.get("dado") or {}, fonte=None)) for linha in pagina
                           if not re.match("revogad|anulad", str((linha.get("dado") or {}).get("situacaoCompraNome") or ""), re.I))
            ultima = pagina[-1]["chave"]
    except Exception as e:
        log("AVISO: coleta gravada de " + uf + " lida so em parte (" + str(e) + ").")
    log("UF " + uf + ": " + str(len(editais)) + " edital(is) aberto(s) da coleta gravada no lugar da consulta que falhou.")
    return editais


# Fontes fora do PNCP (portais de orgao como o da AADC): scripts/coletar_fontes_extras.js grava em
# oportunidades_abertas com chave "fonte:<id>:...". Entram no mesmo pool, no formato da API do PNCP, e
# passam pelos mesmos filtros (publicacao recente, UF, palavras). Falha aqui nao derruba o boletim do PNCP.
DIAS_FONTES_FORA_PNCP = 7


def edital_fora_do_pncp(dado):
    return {
        "objetoCompra": dado.get("objeto") or "",
        "dataPublicacaoPncp": dado.get("publicacao"),
        "dataEncerramentoProposta": dado.get("encerramento"),
        "dataSessao": dado.get("dataSessao"),
        "situacaoCompraNome": dado.get("situacaoCompraNome"),
        "dataAtualizacao": dado.get("dataAtualizacao"),
        "numeroControlePNCP": dado.get("numeroControlePNCP"),
        "modalidadeNome": dado.get("modalidadeNome"),
        "srp": dado.get("srp"),
        "valorTotalEstimado": dado.get("valorTotalEstimado"),
        "orgaoEntidade": {"razaoSocial": dado.get("orgao") or "", "esferaId": dado.get("esferaId")},
        "unidadeOrgao": {"ufSigla": (dado.get("uf") or "").upper(), "municipioNome": dado.get("municipio") or ""},
        "usuarioNome": dado.get("usuarioNome"),
        "linkSistemaOrigem": dado.get("linkSistemaOrigem"),
        "link": dado.get("link"),
        "fonte": dado.get("fonte"),
        "fonteId": dado.get("fonteId") or (re.match(r"^fonte:([^:]+):", dado.get("numeroControlePNCP") or "") or [None, None])[1],
    }


PAGINA_FONTES_FORA_PNCP = 1000  # pedido por pagina; o Supabase pode devolver menos (db-max-rows)


def somar_fontes_fora_pncp(pool, lista_ufs, hoje=None):
    # Paginado por chave (keyset: chave > ultima): DOU, Querido Diario e diarios do AM passam de 1.000 linhas por
    # semana e o Supabase corta cada resposta nesse teto. A UF ja vai no filtro para trazer so o que o boletim usa.
    corte = ((hoje or date.today()) - timedelta(days=DIAS_FONTES_FORA_PNCP)).isoformat()
    ufs = sorted({str(u).upper() for u in lista_ufs if str(u).upper() in TODAS_UFS})
    if not ufs:
        return pool
    base = ("oportunidades_abertas?select=chave,dado&chave=like.fonte:*&publicacao=gte." + corte
            + "&uf=in.(" + ",".join(ufs) + ")&order=chave.asc&limit=" + str(PAGINA_FONTES_FORA_PNCP))
    somadas, ultima = 0, None
    try:
        while True:
            pagina = _get_json(base + ("" if ultima is None else "&chave=gt." + urllib.parse.quote(ultima, safe="")))
            for linha in pagina:
                edital = edital_fora_do_pncp(linha.get("dado") or {})
                uf = edital["unidadeOrgao"]["ufSigla"]
                if uf in ufs:
                    pool.setdefault(uf, []).append(edital)
                    somadas += 1
            # Para so na pagina vazia: pagina curta nao prova o fim se o db-max-rows for menor que o pedido.
            if not pagina:
                break
            ultima = pagina[-1]["chave"]
    except Exception as e:
        # Fica com o que ja entrou; o boletim do PNCP segue.
        log("AVISO: oportunidades fora do PNCP carregadas so em parte (" + str(e) + ").")
    log("Oportunidades fora do PNCP somadas ao boletim: " + str(somadas) + ".")
    return pool


# Auditoria 28/12: o SESC/AM (scripts/coletar_sistema_s_am.js, blob dados_robo "sistema_s_am") aparecia no Boletim do
# painel (buscarExtrasSistemaS) e nunca no e-mail. Mesmo formato e mesmo numero do painel (r.numero). O SENAC/AM do blob
# fica de fora: ja chega como fonte:senac_am (coletar_fontes_extras.js) e entraria duas vezes.
FONTES_SISTEMA_S_JA_EM_FONTES_EXTRAS = {"SENAC/AM"}


def _data_br_para_iso(texto):
    m = re.match(r"^(\d{2})/(\d{2})/(\d{4})$", str(texto or "").strip())
    return m.group(3) + "-" + m.group(2) + "-" + m.group(1) if m else None


def edital_sistema_s(r):
    return edital_fora_do_pncp({
        "objeto": r.get("objeto"), "publicacao": _data_br_para_iso(r.get("dataPublicacao")),
        "dataSessao": _data_br_para_iso(r.get("dataAbertura")), "modalidadeNome": r.get("modalidade"),
        "orgao": (r.get("entidade") or "Sistema S") + "/" + (r.get("uf") or ""), "uf": r.get("uf"),
        "numeroControlePNCP": r.get("numero"), "link": r.get("link"), "fonte": r.get("fonte"), "fonteId": "sistema_s_am",
    })


def somar_sistema_s(pool, ufs, ler=None):
    try:
        linhas = (ler or _get_json)("dados_robo?chave=eq.sistema_s_am&select=dado")
        registros = ((linhas[0].get("dado") if linhas else None) or {}).get("registros") or []
    except Exception as e:
        log("AVISO: Sistema S/AM indisponivel (" + str(e) + "); boletim segue sem ele.")
        return pool
    somadas = 0
    # Blob mal formado (gravacao parcial, edicao manual) nunca pode derrubar a rodada de todos os clientes.
    try:
        for r in registros if isinstance(registros, list) else []:
            if not isinstance(r, dict):
                continue
            uf = str(r.get("uf") or "").upper()
            situacao = str(r.get("situacao") or "").lower()
            # Mesma regra do painel (sistemaSEstaAberta): so o que esta aberto ou em processo.
            if (uf in ufs and r.get("numero") and r.get("fonte") not in FONTES_SISTEMA_S_JA_EM_FONTES_EXTRAS
                    and ("aberto" in situacao or "processo" in situacao)):
                pool.setdefault(uf, []).append(edital_sistema_s(r))
                somadas += 1
    except Exception as e:
        log("AVISO: Sistema S/AM lido so em parte (" + str(e) + ").")
    log("Sistema S/AM somado ao boletim: " + str(somadas) + ".")
    return pool


def _normalizar(texto):
    texto = texto or ""
    nfkd = unicodedata.normalize("NFKD", texto)
    sem_acento = "".join(c for c in nfkd if not unicodedata.combining(c))
    return sem_acento.lower()


# Mesma regra do painel (casar-termos.js, na raiz): sem acento, plural = singular, palavras em qualquer ordem, palavra
# inteira e sinonimos de termos-mercado.js. O boletim chama o node (ja instalado no runner do GitHub) para nao ter
# duas copias da regra. Sem node ou com erro, cai na regra antiga (trecho do texto) e avisa no log.
CASAR_TERMOS_JS = os.path.join(PASTA_REPO, "casar-termos.js")


def _casar_termos(entrada):
    r = subprocess.run(["node", CASAR_TERMOS_JS], input=json.dumps(entrada), capture_output=True,
                       text=True, encoding="utf-8", timeout=120, check=True)
    return json.loads(r.stdout)


def _e_diario(e):
    # Aviso de diario oficial (municipais, Querido Diario, DOU): orgao generico e leitura atrasada em relacao a publicacao.
    return bool(e.get("fonte")) and bool(re.match(r"^(diario-|qd$|dou$)", e.get("fonteId") or ""))


def _texto_edital(e):
    texto = e.get("objetoCompra") or ""
    # Fora do PNCP casa tambem pelo orgao, como o painel (textoBuscaFonte); diario nao: orgao generico ("Secretaria de Saude").
    if e.get("fonte") and not _e_diario(e):
        texto += " " + ((e.get("orgaoEntidade") or {}).get("razaoSocial") or "")
    # Itens, quando a fonte ja os trouxe (o robo do PNCP ainda nao grava; ai vale o achado da busca do PNCP).
    for item in e.get("itens") or []:
        texto += " " + str((item or {}).get("descricao") or "")
    return texto


def filtrar_por_palavra_chave(editais, palavras, achados=None):
    # achados: {termo: [numeroControlePNCP]} da busca do PNCP (buscar_achados_pncp), que procura tambem nos itens.
    if not palavras:
        return editais
    try:
        saida = _casar_termos({"termos": list(palavras), "achados": achados or {},
                               "editais": [{"texto": _texto_edital(e), "numero": e.get("numeroControlePNCP")} for e in editais]})
        return [editais[i] for i in saida["indices"]]
    except Exception as erro:
        log("AVISO: regra de palavras (casar-termos.js) indisponivel (" + str(erro)[:200] + "); usando a busca simples.")
    return [e for e in editais if any(_normalizar(p) in _normalizar(_texto_edital(e)) for p in palavras)]


# Busca do PNCP (a mesma do site pncp.gov.br e do painel): procura o termo tambem nos ITENS do edital. "caldeira"
# so aparece nos itens de 32 dos 37 editais abertos (cobertura de 02/12). Cada termo (confiaNaBusca: uma palavra de 3+
# letras; com varias, o PNCP exige todas) e procurado por UF; o resultado so marca quais editais do pool contam como achados (UF e publicacao continuam filtradas depois).
URL_BUSCA_PNCP = "https://pncp.gov.br/api/search/"
PAGINAS_BUSCA_TERMO = int(os.environ.get("PAGINAS_BUSCA_TERMO", "5"))  # 50 por pagina; teto por termo e UF
BUSCAS_PNCP_SIMULTANEAS = 3
ESPERA_ENTRE_PAGINAS = 0.5
ESPERAS_429 = [2, 4, 8]  # 429 e 5xx: tenta de novo depois de cada espera
# Teto de tempo da busca por termo na rodada toda (o job tem 60 min). Passou: para de buscar e manda os e-mails com o que tem.
ORCAMENTO_BUSCA_PNCP_MIN = float(os.environ.get("ORCAMENTO_BUSCA_PNCP_MIN", "20"))


def termos_para_buscar(palavras):
    try:
        return _casar_termos({"termos": list(palavras)})["buscar"]
    except Exception:
        return []


def _ler_busca_pncp(params):
    req = urllib.request.Request(URL_BUSCA_PNCP + "?" + urllib.parse.urlencode(params),
                                 headers={"Accept": "application/json", "User-Agent": USER_AGENT_NAVEGADOR})
    for espera in ESPERAS_429 + [None]:
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as e:
            if espera is None or not (e.code == 429 or e.code >= 500):
                raise
            time.sleep(espera)
        except (socket.timeout, urllib.error.URLError):
            # Uma segunda chance so: com o PNCP fora do ar, mais que isso gastaria o teto de tempo da rodada.
            if espera != ESPERAS_429[0]:
                raise
            time.sleep(espera)


def _buscar_termo_uf(termo, uf, limite):
    # Numeros dos editais abertos que a busca do PNCP acha para um termo numa UF (None = Brasil). Para no limite de tempo.
    numeros = set()
    for pagina in range(1, PAGINAS_BUSCA_TERMO + 1):
        if time.monotonic() >= limite:
            return numeros, True
        params = {"tipos_documento": "edital", "status": "recebendo_proposta", "ordenacao": "-data",
                  "tam_pagina": 50, "pagina": pagina, "q": termo}
        if uf:
            params["ufs"] = uf
        try:
            itens = _ler_busca_pncp(params).get("items") or []
        except Exception as e:
            log("AVISO: busca do PNCP por '" + termo + "' (" + str(uf or "Brasil") + ") falhou (" + str(e) + ").")
            break
        numeros.update(i.get("numero_controle_pncp") for i in itens if i.get("numero_controle_pncp"))
        if len(itens) < 50:
            break
        time.sleep(ESPERA_ENTRE_PAGINAS)
    return numeros, False


def buscar_achados_pncp(termos, ufs, orcamento_min=None):
    # {termo: [numeroControlePNCP]}. Cada (termo, UF) unico e consultado uma vez so para todos os clientes; ufs None =
    # Brasil todo. Nunca derruba nem segura o boletim: falha ou fim do tempo so deixa menos achados.
    # shortcut: cliente nacional com termo muito comum passa do teto de paginas e fica so com os mais novos.
    limite = time.monotonic() + 60 * (ORCAMENTO_BUSCA_PNCP_MIN if orcamento_min is None else orcamento_min)
    pares = [(t, uf) for t in sorted(set(termos)) for uf in (sorted(set(ufs)) if ufs else [None])]
    achados = {t: set() for t, _ in pares}
    estourou = False
    if pares:
        with ThreadPoolExecutor(max_workers=BUSCAS_PNCP_SIMULTANEAS) as pool:
            for (termo, _), (numeros, parou) in zip(pares, pool.map(lambda par: _buscar_termo_uf(par[0], par[1], limite), pares)):
                achados[termo].update(numeros)
                estourou = estourou or parou
    if estourou:
        log("AVISO: busca do PNCP por termo parou no limite de " + str(orcamento_min if orcamento_min is not None else ORCAMENTO_BUSCA_PNCP_MIN)
            + " min; o boletim segue com o que achou.")
    for termo in sorted(achados):
        log("Busca do PNCP por '" + termo + "': " + str(len(achados[termo])) + " edital(is) aberto(s).")
    return {t: sorted(n) for t, n in achados.items()}


# "Achado nos itens" so entra conferido (09/12): para "evento" a busca do PNCP devolve "eventual aquisicao de material
# permanente" (corta a palavra no radical) e caixa de som com "eventos" no meio da ficha tecnica. Mesma regra do painel
# (itensBatemComTermos): o termo precisa estar no NOME de um item (comeco da descricao) ou no texto do edital.
URL_ITENS_PNCP = "https://pncp.gov.br/api/pncp/v1/orgaos/{}/compras/{}/{}/itens?pagina=1&tamanhoPagina=100"
# Editais com itens lidos por rodada. Passou do teto: o edital nao some, so deixa de ganhar o "achado nos itens" e
# continua valendo pelo criterio normal (termo no texto do objeto), aqui e em filtrar_por_palavra_chave (R6, 26/12).
MAX_CONFERIR_ITENS = int(os.environ.get("MAX_CONFERIR_ITENS", "300"))
LETRAS_NOME_ITEM = 80
PARTE_MINIMA_ITENS = float(os.environ.get("PARTE_MINIMA_ITENS", "0.2"))  # fatia dos itens que precisa bater com o termo


def _nomes_dos_itens(numero_controle):
    # shortcut: le so os 100 primeiros itens do edital; ler todas as paginas se faltar achado bom.
    m = re.match(r"^(\d{14})-\d+-0*(\d+)/(\d{4})$", numero_controle or "")
    if not m:
        return ""
    req = urllib.request.Request(URL_ITENS_PNCP.format(m.group(1), m.group(3), m.group(2)),
                                 headers={"Accept": "application/json", "User-Agent": USER_AGENT_NAVEGADOR})
    with urllib.request.urlopen(req, timeout=30) as resp:
        itens = json.loads(resp.read().decode("utf-8") or "[]")
    return " | ".join(str((i or {}).get("descricao") or "")[:LETRAS_NOME_ITEM] for i in (itens if isinstance(itens, list) else []))


def conferir_achados(achados, pool, ler_nomes=_nomes_dos_itens):
    # Devolve achados so com os editais do pool em que o termo esta no texto ou no nome de um item.
    textos = {e.get("numeroControlePNCP"): _texto_edital(e) for lista in pool.values() for e in lista if e.get("numeroControlePNCP")}
    nomes = {}
    conferidos = {}
    sem_conferir = set()
    for termo, numeros in achados.items():
        do_pool = [n for n in numeros if n in textos]
        for n in do_pool:
            if n in nomes:
                continue
            if len(nomes) >= MAX_CONFERIR_ITENS:
                sem_conferir.add(n)  # fica so com o texto do objeto (abaixo), sem os itens
                continue
            try:
                nomes[n] = ler_nomes(n)
            except Exception:
                nomes[n] = ""  # sem os itens nao da para conferir: vale so o texto do objeto
        no_texto = set(_casar_termos({"termos": [termo], "editais": [{"texto": textos[n]} for n in do_pool]})["indices"])
        # Item solto nao basta: 1 "tenda para eventos" entre 23 itens de EPI e limpeza nao e licitacao de evento (09/12).
        partes = [(i, nome) for i, n in enumerate(do_pool) for nome in nomes.get(n, "").split(" | ") if nome]
        # Excecao (27/12, RYMO): item com a expressao inteira do cliente ("Papel sulfite A4" para "papel sulfite") conta
        # mesmo sendo minoria; e assim que o municipio compra papel A4 (lote dentro de "material de consumo", kit escolar).
        nos_itens = _casar_termos({"termos": [termo], "frase": True, "editais": [{"texto": nome} for _, nome in partes]}) if partes else {}
        batem = [partes[j][0] for j in nos_itens.get("indices", [])]
        com_frase = {partes[j][0] for j in nos_itens.get("frases", [])}
        total = [i for i, _ in partes]
        conferidos[termo] = [n for i, n in enumerate(do_pool)
                             if i in no_texto or i in com_frase
                             or (batem.count(i) and batem.count(i) / total.count(i) >= PARTE_MINIMA_ITENS)]
        log("Conferencia dos itens para '" + termo + "': " + str(len(conferidos[termo])) + " de " + str(len(do_pool)) + " edital(is) do pool.")
    if sem_conferir:
        log("AVISO: " + str(len(sem_conferir)) + " edital(is) passaram do teto de " + str(MAX_CONFERIR_ITENS)
            + " na conferencia dos itens; valem so pelo texto do objeto nesta rodada.")
    return conferidos


# O boletim diario deve trazer so os editais publicados recentemente
# (nao todos os que ainda estao com proposta aberta, que pode incluir
# coisa publicada semanas atras). A busca no PNCP usa uma janela grande
# de dataFinal so para conseguir enxergar tudo que esta aberto; aqui a
# gente filtra pela data de publicacao para o e-mail ficar so com o que
# e novidade de fato.
DIAS_PUBLICACAO_BOLETIM = 2


# O boletim so lista edital aberto ou por vir (dono, 02/12: SESC/AM com abertura ja passada). Fora do PNCP o
# "encerramento" e a abertura/sessao; so a data vale ate o fim do dia em Brasilia. Mesma regra do painel
# (filtrarResultadosDoBoletim). Sem prazo, quem decide e a publicacao recente (abaixo).
def _instante_prazo(e):
    # Prazo efetivo, igual a instantePrazo(prazoEfetivo()) do painel: fim das propostas ou a abertura/sessao.
    # None = sem prazo ou data ilegivel.
    texto = str(e.get("dataEncerramentoProposta") or e.get("dataSessao") or "").strip()
    if not texto:
        return None
    try:
        fim = datetime.fromisoformat(texto.replace("Z", "+00:00") if len(texto) > 10 else texto + "T23:59:59")
    except ValueError:
        return None
    return fim.replace(tzinfo=timezone(timedelta(hours=-3))) if fim.tzinfo is None else fim


# Revogada/anulada não está mais aberta, tenha o prazo que tiver (auditoria 27/12: contava no dia); suspensa não
# conta como "vencendo" (o prazo está parado). O painel repete a regra em bolListaDaVisao.
SITUACAO_CANCELADA = re.compile(r"revogad|anulad", re.I)
SITUACAO_SUSPENSA = re.compile(r"suspens", re.I)


def ainda_aberto(e, agora):
    if SITUACAO_CANCELADA.search(e.get("situacaoCompraNome") or ""):
        return False
    fim = _instante_prazo(e)
    return fim is None or fim >= agora


def filtrar_por_publicacao_recente(editais, dias=DIAS_PUBLICACAO_BOLETIM, agora=None):
    fuso_brasilia = timezone(timedelta(hours=-3))
    agora = agora or datetime.now(fuso_brasilia)
    agora = agora.replace(tzinfo=fuso_brasilia) if agora.tzinfo is None else agora.astimezone(fuso_brasilia)
    limite = agora - timedelta(days=dias)
    # Na segunda, recupera também a sexta inteira, que ficava fora das 48 horas.
    if agora.weekday() == 0:
        sexta = (agora - timedelta(days=3)).replace(hour=0, minute=0, second=0, microsecond=0)
        limite = min(limite, sexta)
    resultado = []
    for e in editais:
        data_str = e.get("dataPublicacaoPncp") or e.get("dataInclusao")
        if not data_str:
            continue
        try:
            data_pub = datetime.fromisoformat(data_str.replace("Z", "+00:00"))
            if data_pub.tzinfo is None:
                data_pub = data_pub.replace(tzinfo=fuso_brasilia)
        except ValueError:
            continue
        if data_pub >= limite and ainda_aberto(e, agora):
            resultado.append(e)
    return resultado


# Lista do dia do e-mail = lista do dia do painel (bolListaDaVisao, dono 14/12): so o publicado no dia (Brasilia),
# aberto, sem repetir o mesmo edital e sem o que vence em ate 7 dias, que vai so no bloco "Vencendo". Antes o e-mail
# contava 48 h com os vencendo juntos e gravava esse total na edicao ("Boletim 1045 · 12" num dia sem publicacao).
DIAS_VENCENDO = 7  # BOL_DIAS_VENCENDO do painel


def _data_publicacao(e):
    texto = str(e.get("dataPublicacaoPncp") or e.get("dataInclusao") or "").strip()
    try:
        d = datetime.fromisoformat(texto.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d.astimezone(timezone(timedelta(hours=-3))) if d.tzinfo else d).date()


def vence_em_ate_dias(e, limite, agora):
    # venceEmAteDias() do painel: prazo ainda nao passou e cai em ate `limite` dias de calendario (0 = hoje).
    fim = _instante_prazo(e)
    if fim is None or fim < agora:
        return False
    fuso = timezone(timedelta(hours=-3))
    return (fim.astimezone(fuso).date() - agora.astimezone(fuso).date()).days <= limite


def _sem_repetidos(editais):
    # O mesmo edital pode vir duas vezes (pagina do PNCP que andou durante a leitura, PNCP + fonte extra).
    vistos, saida = set(), []
    for e in editais:
        n = e.get("numeroControlePNCP") or id(e)
        if n not in vistos:
            vistos.add(n)
            saida.append(e)
    return saida


def _feriados_nacionais():
    try:
        import holidays
    except ImportError:
        return {}
    return holidays.Brazil()


def dias_da_edicao(dia, feriados=None):
    # Datas de publicação que a edição de `dia` cobre: `dia` e os dias sem boletim logo antes dele (sábado, domingo,
    # feriado nacional). Na segunda entram sábado, domingo e segunda; no dia seguinte a um feriado, o feriado também.
    feriados = _feriados_nacionais() if feriados is None else feriados
    dias, d = {dia}, dia - timedelta(days=1)
    while d.weekday() >= 5 or d in feriados:
        dias.add(d)
        d -= timedelta(days=1)
    return dias


# Auditoria 26/12 (E1): o publicado depois da última rodada do dia (17:20 até 23:59; a das 22:20 do GitHub atrasa e é cortada
# depois da meia-noite), o aviso de diário lido no dia seguinte e a fonte que voltou do ar ficavam fora de qualquer edição.
# A edição passa a pegar também os dias logo antes dela, mas só o que ainda não foi avisado àquele cliente (histórico de
# vistos). Continua sendo só edital publicado: o que vence em até 7 dias segue só no bloco Vencendo.
DIAS_ATRASO_PNCP = 1  # D-1: rodada da noite perdida
DIAS_ATRASO_DIARIO = 3  # diário municipal é lido 1-2 vezes por dia, com a data do diário, às vezes dias depois


def _no_recorte(e, dias, vistos):
    publicacao = _data_publicacao(e)
    if publicacao in dias:
        return True
    n = e.get("numeroControlePNCP")
    # Sem número não dá para saber se já foi avisado: não recupera (repetiria todo dia).
    if vistos is None or publicacao is None or not n or n in vistos:
        return False
    inicio = min(dias)  # na segunda, o sábado: a sexta à noite também volta
    return inicio - timedelta(days=DIAS_ATRASO_DIARIO if _e_diario(e) else DIAS_ATRASO_PNCP) <= publicacao < inicio


def editais_do_dia(editais, dias, agora, vistos=None):
    # Sem data de publicação: fica fora do dia (só pode aparecer no Vencendo). Sem prazo: conta como aberto.
    # vistos=None: só os dias da edição, sem recuperar atrasados.
    return [e for e in _sem_repetidos(editais)
            if _no_recorte(e, dias, vistos) and ainda_aberto(e, agora) and not vence_em_ate_dias(e, DIAS_VENCENDO, agora)]


def editais_vencendo(editais, agora):
    return [e for e in _sem_repetidos(editais) if vence_em_ate_dias(e, DIAS_VENCENDO, agora) and ainda_aberto(e, agora)
            and not SITUACAO_SUSPENSA.search(e.get("situacaoCompraNome") or "")]


def filtrar_por_uf_exata(editais, ufs):
    # Camada de seguranca extra: o parametro "uf" que mandamos pro PNCP ja deveria
    # restringir a busca, mas essa API publica nem sempre e 100% confiavel nesse filtro.
    # Antes de mandar pro cliente, reconferimos a UF de cada edital de verdade (nunca
    # confiar so no que a API disse que filtrou) - evita um cliente de UF restrita
    # (ex: so AM) receber edital de outro estado por falha silenciosa da fonte.
    if not ufs:
        return editais
    ufs_normalizadas = {str(uf).strip().upper() for uf in ufs}
    resultado = []
    for e in editais:
        uf_edital = ((e.get("unidadeOrgao") or {}).get("ufSigla") or "").strip().upper()
        if uf_edital in ufs_normalizadas:
            resultado.append(e)
    return resultado


def montar_link_pncp(e):
    m = re.match(r"^(\d{14})-\d+-(\d+)/(\d{4})$", e.get("numeroControlePNCP") or "")
    if m:
        cnpj, seq, ano = m.group(1), str(int(m.group(2))), m.group(3)
        return "https://pncp.gov.br/app/editais/" + cnpj + "/" + ano + "/" + seq
    # Oportunidade fora do PNCP (somar_fontes_fora_pncp) traz o link do edital no portal do orgao.
    link = (e.get("link") or "").strip()
    return link if link.lower().startswith(("http://", "https://")) else "https://pncp.gov.br"


def link_pncp(e):
    return montar_link_pncp(e)


def link_origem_valido(e):
    link_origem = e.get("linkSistemaOrigem")
    if not link_origem:
        return None
    link_origem = link_origem.strip()
    if not link_origem or link_origem.lower() in ("http://", "https://"):
        return None
    if not link_origem.startswith("http"):
        link_origem = "https://" + link_origem
    return link_origem


def formatar_valor(v):
    if not v:
        return "Nao informado"
    return "R$ " + "{:,.2f}".format(v).replace(",", "X").replace(".", ",").replace("X", ".")


# O e-mail do boletim e so um AVISO (decisao do dono, igual ConLicitacao/Effecti): quantas
# licitações chegaram e um botao para o painel. A lista dos editais fica no painel, que exige
# login; por isso nada de edital no corpo (nem no texto puro) e nada pessoal na URL.
URL_PAINEL = "https://licitaplena.com.br/painel.html"
FILTRO_ID_PADRAO = "principal"
# Paleta A (23/11), a mesma de lembretes_licitacoes.py: marinho no topo, royal no botão, ciano só como fio de destaque.
MARINHO, ROYAL, CIANO, CLARO = "#0A1B4F", "#1F4FD8", "#22D3EE", "#F2F7FF"


FUSO_BRASILIA = timezone(timedelta(hours=-3))  # Brasilia sem horario de verao desde 2019
MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]


def agora_brasilia():
    return datetime.now(FUSO_BRASILIA)


def hoje_brasilia():
    return agora_brasilia().date()


def data_por_extenso(d):
    return str(d.day) + " de " + MESES[d.month - 1] + " de " + str(d.year)


def montar_link_boletim(edicao, filtro_id=FILTRO_ID_PADRAO):
    # So data e id do filtro na URL: sem e-mail, CPF/CNPJ ou token.
    params = urllib.parse.urlencode({"edicao": edicao.isoformat(), "filtro": filtro_id})
    return URL_PAINEL + "?" + params + "#boletim"


def nome_filtro(destinatario):
    return ", ".join((destinatario.get("palavras_chave") or [])[:3]) or "Meu filtro"


def _titulo_sem_novo(alteracoes):
    # Rodada só com alterações: o dia pode já ter tido editais em rodadas anteriores, então não diz "nenhuma".
    return "Atualizações nos editais que você recebeu" if alteracoes else "Nenhuma licitação nova publicada hoje"


def _titulo_quantidade(quantidade):
    if quantidade == 1:
        return "Chegou 1 nova licitação"
    return "Chegaram " + str(quantidade) + " novas licitações"


def montar_assunto(numero, agora):
    # Pedido do dono (23/11): "[<edição>] Boletim LicitaPlena de <data>, <hora>", como o ConLicitação. Sem número
    # (destinatário fixo ou falha ao gravar a edição) o assunto sai sem os colchetes.
    # O boletim todo corre no horário de Brasília (o cliente é do AM, uma hora atrás): a hora diz o fuso.
    return (("[" + str(numero) + "] ") if numero else "") + "Boletim LicitaPlena de " + data_por_extenso(agora) + ", " + agora.strftime("%H:%M") + " (horário de Brasília)"


def _data_brasilia(valor):
    # timestamptz do PostgREST ("2026-12-07T13:00:00.12345+00:00"): tira a fração, que o fromisoformat antigo recusa.
    texto = re.sub(r"\.\d+", "", str(valor)).replace("Z", "+00:00")
    d = datetime.fromisoformat(texto)
    return (d.astimezone(FUSO_BRASILIA) if d.tzinfo else d).date()


def montar_vigencia(assinatura, hoje):
    # Linha "Vigência da assinatura" do cabeçalho (supabase/planos_e_recursos.sql). Sem dado confiável: None (a linha some).
    if not assinatura:
        return None
    plano = ((assinatura.get("planos") or {}).get("nome") or "Assinatura").strip()
    situacao = assinatura.get("situacao")
    try:
        if situacao == "teste" and assinatura.get("teste_ate"):
            ate = _data_brasilia(assinatura["teste_ate"])
            return ("Teste grátis até " if ate >= hoje else "Teste grátis encerrado em ") + data_por_extenso(ate)
        if situacao in ("ativa", "vencida") and assinatura.get("vence_em"):
            vence = date.fromisoformat(str(assinatura["vence_em"])[:10])
            return plano + (", válida até " if vence >= hoje else ", venceu em ") + data_por_extenso(vence)
    except ValueError:
        return None
    if situacao == "ativa":
        return plano + ", sem data de vencimento"
    return None


def carregar_cabecalhos(ids, hoje=None):
    # {cliente_id: {"codigo", "responsavel", "vigencia"}} para o cabeçalho do e-mail. Sem o SQL de 23/11
    # (coluna clientes.codigo) ou com erro: {} e o e-mail sai só sem esses dados.
    ids = sorted({i for i in ids if i})
    if not ids:
        return {}
    hoje = hoje or hoje_brasilia()
    lista = ",".join(ids)
    try:
        clientes = _get_json("clientes?select=id,nome,codigo&id=in.(" + lista + ")")
        # planos!assinaturas_plano_fkey: assinaturas tem 2 chaves para planos (plano e plano_solicitado); sem dizer qual,
        # o PostgREST responde 300 (Multiple Choices) e o boletim saiu sem cabeçalho de 21 a 23/11.
        assinaturas = _get_json("assinaturas?select=usuario_id,situacao,teste_ate,vence_em,planos!assinaturas_plano_fkey(nome)&usuario_id=in.(" + lista + ")")
    except Exception as e:
        log("AVISO: dados do cabecalho do boletim indisponiveis (" + str(e) + ").")
        return {}
    # shortcut: colaborador convidado não tem assinatura própria e fica sem a linha de vigência; ler a do titular se pedirem.
    por_id = {a.get("usuario_id"): a for a in assinaturas}
    return {c["id"]: {"codigo": c.get("codigo"), "responsavel": (c.get("nome") or "").strip(),
                      "vigencia": montar_vigencia(por_id.get(c["id"]), hoje)} for c in clientes if c.get("id")}


URL_LOGO = "https://licitaplena.com.br/logo.png"  # PNG branco 1000x1000, publicado por montar_publico.js (SVG nao abre no Gmail/Outlook)
URL_AJUSTAR_FILTROS = URL_PAINEL + "#boletim"
EMAIL_SUPORTE = "licitaplena@licitaplena.com.br"  # mesmo contato do site; WhatsApp de supabase-config.js ainda vazio
URL_PRIVACIDADE = "https://licitaplena.com.br/politica-privacidade.html"
# Texto próprio (23/11), com as mesmas garantias do boletim do ConLicitação: não substitui a publicação oficial,
# obrigação de meio, uso exclusivo do cliente identificado; mais LGPD e como parar de receber.
POLITICA_USO = [
    "Este boletim é um serviço de informação: reúne avisos de licitação publicados em fontes oficiais e incluídos na nossa base. "
    "Ele não substitui o edital nem a publicação oficial. Antes de participar, confira prazos, exigências e alterações no portal do órgão.",
    "Nosso compromisso é buscar e organizar as informações com cuidado (obrigação de meio). Não garantimos que todas as licitações "
    "sejam encontradas e não respondemos pelo resultado das disputas, que depende de cada participante e de cada órgão.",
    "O conteúdo é de uso exclusivo do cliente identificado acima e da sua equipe. Não é permitido repassar, reproduzir ou vender "
    "este boletim a terceiros.",
    "Usamos seu nome, e-mail, empresa e filtros só para montar e enviar este boletim, conforme a Lei Geral de Proteção de Dados "
    "(Lei nº 13.709/2018) e a nossa Política de Privacidade. Para parar de receber, responda este e-mail pedindo o cancelamento ou "
    "escreva para o e-mail de apoio.",
]
RODAPE_EMPRESA = "LicitaPlena, uma solução HC Licitações, desenvolvida e operada pela HCM LTDA, CNPJ nº 28.786.260/0001-53, Manaus/AM."


def montar_resumo(editais):
    # So numeros, nunca o objeto dos editais: o e-mail continua sendo apenas um aviso.
    editais = editais or []
    partes = []
    ufs = {}
    for e in editais:
        uf = ((e.get("unidadeOrgao") or {}).get("ufSigla") or "").strip().upper()
        if uf:
            ufs[uf] = ufs.get(uf, 0) + 1
    for uf, n in sorted(ufs.items(), key=lambda x: (-x[1], x[0]))[:3]:
        partes.append(str(n) + " em " + uf)
    exclusivas = sum(1 for e in editais if ME_EPP.search(_norm(e.get("objetoCompra") or "")))
    if exclusivas:
        partes.append(str(exclusivas) + (" exclusiva ME/EPP" if exclusivas == 1 else " exclusivas ME/EPP"))
    valores = [v for v in (_numero(e.get("valorTotalEstimado")) for e in editais) if v]
    if valores:
        partes.append("maior valor " + formatar_valor(max(valores)))
    return partes


# "Ainda abertas para você" (02/12): o aviso diário só conta o que saiu nas últimas 48 h (no AM, 29 de 279 abertos);
# no 1º boletim do cliente e no resumo de segunda de manhã vai também o que segue recebendo proposta no filtro.
# Só números e datas, como montar_resumo: a lista fica no painel, atrás do login (decisão do dono).
DIAS_PRAZO_CURTO = 3


def _encerramento(e):
    try:
        fim = datetime.fromisoformat(str(e.get("dataEncerramentoProposta") or "")[:19])
    except ValueError:
        return None
    return fim.replace(tzinfo=FUSO_BRASILIA) if fim.tzinfo is None else fim


def ainda_abertas(editais, agora=None):
    # Editais com prazo de proposta ainda no futuro, do que encerra primeiro para o último. Sem prazo: fica de fora.
    agora = agora or agora_brasilia()
    abertas = [(fim, e) for e in editais for fim in [_encerramento(e)] if fim and fim > agora]
    return [e for _, e in sorted(abertas, key=lambda x: x[0])]


def montar_resumo_abertas(abertas, agora=None):
    if not abertas:
        return None
    agora = agora or agora_brasilia()
    total = len(abertas)
    partes = [("1 licitação ainda aberta" if total == 1 else str(total) + " licitações ainda abertas") + " no seu filtro"]
    curtas = sum(1 for e in abertas if _encerramento(e) - agora <= timedelta(days=DIAS_PRAZO_CURTO))
    if curtas:
        partes.append(str(curtas) + (" encerra" if curtas == 1 else " encerram") + " nos próximos " + str(DIAS_PRAZO_CURTO) + " dias")
    partes.append("a próxima encerra em " + _encerramento(abertas[0]).strftime("%d/%m"))
    return partes


def montar_resumo_vencendo(vencendo, agora=None):
    # Bloco vermelho "Vencendo" (cartão Vencendo do painel): só números, separado da contagem do dia.
    if not vencendo:
        return None
    agora = agora or agora_brasilia()
    total = len(vencendo)
    partes = [("1 licitação do seu filtro vence" if total == 1 else str(total) + " licitações do seu filtro vencem")
              + " nos próximos " + str(DIAS_VENCENDO) + " dias"]
    hoje = sum(1 for e in vencendo if vence_em_ate_dias(e, 0, agora))
    if hoje:
        partes.append(("1 vence" if hoje == 1 else str(hoje) + " vencem") + " hoje")
    return partes


def deve_mandar_abertas(primeiro_boletim, agora=None):
    agora = agora or agora_brasilia()
    return primeiro_boletim or (agora.weekday() == 0 and e_rodada_dos_jornais(agora))


def _linhas_cabecalho(nome_empresa, filtro, cab):
    # Bloco do cliente, na ordem do boletim do ConLicitação. Linha sem dado não aparece.
    return [(rotulo, valor) for rotulo, valor in [
        ("Identificação do cliente", cab.get("codigo")), ("Empresa", nome_empresa), ("Filtro", filtro),
        ("Vigência da assinatura", cab.get("vigencia"))] if valor]


def _processado(cab):
    agora = cab.get("processado_em")
    return (data_por_extenso(agora) + ", " + agora.strftime("%H:%M") + " (horário de Brasília)") if agora else ""


# Layout de 23/11 (dono: no Gmail do computador estava "bagunçado" e no Gmail escuro do iPhone a faixa e o botão
# viravam lilás). Coluna única de 600px em tabelas com estilo inline (Gmail/Outlook) e fontes do sistema. Mesmo
# arranjo do ConLicitação: faixa "Edição nº / Data do processamento", identificação do cliente em 2 colunas,
# "Aos cuidados de" e o botão.
# 25/11 (print do dono, Gmail iOS escuro): o Gmail calcula a cor do texto contra o background-color invertido e
# ignora o background-image, então texto branco sobre marinho "protegido" virava escuro sobre escuro. Cabeçalho e
# faixa passam a ser claros com texto marinho: o Gmail inverte os dois juntos e o texto continua legível. O marinho
# protegido fica só no quadrado da logo (imagem branca, que o Gmail não mexe).
FONTE_EMAIL = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;"
COR_TEXTO, COR_ROTULO, COR_LINHA, COR_CORPO = "#14213D", "#4A5878", "#DCE5F5", "#2B3A5C"
VERMELHO = "#C81E1E"  # bloco "Vencendo", vermelho como o cartão do painel


def _fundo_fixo(cor):
    # Cor que o modo escuro do Gmail (iOS/Android) não inverte: a imagem de fundo é preservada.
    return "background-color:" + cor + ";background-image:linear-gradient(" + cor + "," + cor + ");"


def _botao(link, rotulo, cheio=True):
    fundo = _fundo_fixo(ROYAL) if cheio else "background-color:#ffffff;"
    return ('<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
            '<td align="center" bgcolor="' + (ROYAL if cheio else "#ffffff") + '" style="' + fundo + 'border-radius:999px;border:2px solid ' + ROYAL + ';">'
            '<a href="' + html.escape(link, quote=True) + '" class="lp-fixo" style="display:inline-block;' + FONTE_EMAIL
            + 'font-size:16px;font-weight:bold;line-height:20px;color:' + ("#ffffff" if cheio else ROYAL)
            + ';text-decoration:none;padding:13px 30px;border-radius:999px;">' + rotulo + '</a></td></tr></table>')


def montar_email_html(nome_empresa, filtro, edicao, quantidade, link, resumo=None, cab=None, abertas=None, vencendo=None, alteracoes=None):
    esc = html.escape
    cab = cab or {}
    f = FONTE_EMAIL
    faixa = ""
    if cab.get("numero") or cab.get("processado_em"):
        celula = '<td valign="top" style="' + f + 'font-size:13px;line-height:19px;color:' + MARINHO + ';padding:10px 28px;">'
        faixa = ('<tr><td bgcolor="' + CLARO + '" style="background-color:' + CLARO + ';border-top:1px solid ' + COR_LINHA + ';">'
                 '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
                 + (celula.replace('valign="top"', 'valign="top" width="1%"').replace('padding:10px 28px', 'white-space:nowrap;padding:10px 28px')
                    + '<span style="color:' + COR_ROTULO + ';">Edição nº</span><br><b style="color:' + MARINHO + ';font-size:15px;">'
                    + esc(str(cab["numero"])) + '</b></td>' if cab.get("numero") else "")
                 + (celula.replace('padding:10px 28px', 'padding:10px 28px 10px 0') + '<span style="color:' + COR_ROTULO + ';">Data do processamento</span><br>'
                    '<b style="color:' + MARINHO + ';font-size:15px;">' + esc(_processado(cab)) + '</b></td>' if cab.get("processado_em") else "")
                 + '</tr></table></td></tr>')
    linhas = _linhas_cabecalho(nome_empresa, filtro, cab)
    borda = 'border-bottom:1px solid ' + COR_LINHA + ';'
    identificacao = "".join(
        '<tr><td width="38%" valign="top" style="' + f + 'font-size:13px;line-height:20px;color:' + COR_ROTULO + ';padding:8px 12px 8px 0;'
        + (borda if i < len(linhas) - 1 else '') + '">' + esc(r) + '</td>'
        '<td valign="top" style="' + f + 'font-size:14px;line-height:20px;font-weight:bold;color:' + COR_TEXTO + ';padding:8px 0;'
        + (borda if i < len(linhas) - 1 else '') + '">' + esc(str(v)) + '</td></tr>'
        for i, (r, v) in enumerate(linhas))
    bloco_id = ('<tr><td style="padding:18px 28px 6px 28px;">'
                '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' + identificacao + '</table></td></tr>')
    if cab.get("responsavel"):
        bloco_id += ('<tr><td style="' + f + 'font-size:15px;line-height:22px;color:' + COR_TEXTO + ';padding:14px 28px 0 28px;">'
                     'Aos cuidados de <b>' + esc(cab["responsavel"]) + '</b>,</td></tr>')
    separador = '<tr><td style="padding:18px 28px 0 28px;"><div style="border-top:1px solid ' + COR_LINHA + ';font-size:0;line-height:0;">&nbsp;</div></td></tr>'
    if quantidade:
        resumo_html = ""
        if resumo:
            resumo_html = ('<div style="' + f + 'font-size:14px;line-height:20px;color:' + COR_CORPO + ';padding:0 0 18px 0;">'
                           + esc(" · ".join(resumo)) + '</div>')
        corpo = (
            '<tr><td style="padding:22px 28px 28px 28px;">'
            '<div style="' + f + 'font-size:24px;line-height:30px;font-weight:bold;color:' + COR_TEXTO + ';padding:0 0 6px 0;">'
            + _titulo_quantidade(quantidade) + '</div>'
            '<div style="' + f + 'font-size:15px;line-height:22px;color:' + COR_CORPO + ';padding:0 0 12px 0;">no filtro <b>' + esc(filtro)
            + '</b> da empresa <b>' + esc(nome_empresa) + '</b> · edição de ' + edicao.strftime("%d/%m/%Y") + '</div>'
            + resumo_html + _botao(link, "Acessar o boletim") +
            '<div style="' + f + 'font-size:12px;line-height:18px;color:' + COR_ROTULO + ';padding:10px 0 0 0;">'
            'Você entra com seu login e vê a lista completa.</div></td></tr>'
        )
    else:
        corpo = (
            '<tr><td style="padding:22px 28px 28px 28px;">'
            '<div style="' + f + 'font-size:20px;line-height:26px;font-weight:bold;color:' + COR_TEXTO + ';padding:0 0 6px 0;">'
            + esc(_titulo_sem_novo(alteracoes)) + '</div>'
            '<div style="' + f + 'font-size:15px;line-height:22px;color:' + COR_CORPO + ';padding:0 0 16px 0;">no filtro <b>' + esc(filtro)
            + '</b> da empresa <b>' + esc(nome_empresa) + '</b>.</div>' + _botao(URL_AJUSTAR_FILTROS, "Abrir o painel", cheio=False)
            + '</td></tr>'
        )
    if vencendo:
        corpo += ('<tr><td style="padding:0 28px 24px 28px;"><div style="border-left:4px solid ' + VERMELHO + ';padding:4px 0 4px 14px;">'
                  '<div style="' + f + 'font-size:16px;line-height:22px;font-weight:bold;color:' + VERMELHO + ';padding:0 0 4px 0;">Vencendo nos próximos '
                  + str(DIAS_VENCENDO) + ' dias</div>'
                  '<div style="' + f + 'font-size:14px;line-height:20px;color:' + COR_CORPO + ';padding:0 0 12px 0;">' + esc(" · ".join(vencendo)) + '</div>'
                  + _botao(URL_AJUSTAR_FILTROS, "Ver as que vencem no painel", cheio=False) + '</div></td></tr>')
    corpo += bloco_alteracoes_html(alteracoes)  # logo depois do Vencendo
    if abertas:
        corpo += ('<tr><td style="padding:0 28px 24px 28px;"><div style="border-top:1px solid ' + COR_LINHA + ';padding:16px 0 0 0;">'
                  '<div style="' + f + 'font-size:16px;line-height:22px;font-weight:bold;color:' + COR_TEXTO + ';padding:0 0 4px 0;">Ainda abertas para você</div>'
                  '<div style="' + f + 'font-size:14px;line-height:20px;color:' + COR_CORPO + ';padding:0 0 12px 0;">' + esc(" · ".join(abertas)) + '</div>'
                  + _botao(link, "Ver as abertas no painel", cheio=False) + '</div></td></tr>')
    estilo_link = 'color:' + COR_ROTULO + ';text-decoration:underline;'
    link_privacidade = '<a href="' + URL_PRIVACIDADE + '" style="' + estilo_link + '">Política de Privacidade</a>'
    itens = "".join(
        '<tr><td width="20" valign="top" style="' + f + 'font-size:12px;line-height:19px;font-weight:bold;color:' + COR_ROTULO + ';padding:0 0 10px 0;">'
        + str(i) + '.</td><td valign="top" style="' + f + 'font-size:12px;line-height:19px;color:' + COR_ROTULO + ';padding:0 0 10px 0;">'
        + esc(t).replace("Política de Privacidade", link_privacidade) + '</td></tr>'
        for i, t in enumerate(POLITICA_USO, 1))
    politica = (
        '<tr><td style="padding:0 28px 28px 28px;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + CLARO + '" '
        'style="background-color:' + CLARO + ';border:1px solid ' + COR_LINHA + ';border-radius:6px;"><tr><td style="padding:16px 18px 8px 18px;">'
        '<div style="' + f + 'font-size:11px;font-weight:bold;letter-spacing:1px;color:' + COR_CORPO + ';padding:0 0 10px 0;">POLÍTICA DE USO E RESPONSABILIDADE</div>'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' + itens + '</table>'
        '<div style="' + f + 'font-size:12px;line-height:19px;color:' + COR_ROTULO + ';padding:0 0 8px 0;">Apoio: <a href="mailto:'
        + EMAIL_SUPORTE + '" style="' + estilo_link + '">' + EMAIL_SUPORTE + '</a></div></td></tr></table></td></tr>'
    )
    rodape = (
        '<tr><td align="center" style="' + f + 'font-size:12px;line-height:19px;color:' + COR_ROTULO + ';padding:20px 16px 0 16px;">'
        'Você recebe este aviso porque cadastrou o filtro <b>' + esc(filtro) + '</b> no LicitaPlena.<br>'
        # Auditoria 27/12: o painel não tem como parar o boletim; o pedido vai por resposta (Reply-To é o dono).
        '<a href="' + esc(URL_AJUSTAR_FILTROS, quote=True) + '" style="' + estilo_link + '">Ajustar meus filtros</a><br>'
        'Para parar de receber, responda este e-mail pedindo o cancelamento.<br>'
        'Dúvidas? Escreva para <a href="mailto:' + EMAIL_SUPORTE + '" style="' + estilo_link + '">' + EMAIL_SUPORTE + '</a>.<br><br>'
        + esc(RODAPE_EMPRESA) + '</td></tr>'
    )
    return (
        '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">'
        '<title>LicitaPlena</title>'
        # Apple Mail/Outlook escuros respeitam isto; [data-ogsc] é o Outlook.com escuro. Texto da faixa e do botão fica branco.
        '<style>:root{color-scheme:light dark;supported-color-schemes:light dark;}'
        '@media (prefers-color-scheme: dark){.lp-fixo{color:#ffffff !important;}}'
        '[data-ogsc] .lp-fixo{color:#ffffff !important;}</style></head>'
        '<body style="margin:0;padding:0;background-color:' + CLARO + ';">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + CLARO + '"><tr>'
        '<td align="center" style="padding:24px 10px;">'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">'
        '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:16px 28px;border-radius:14px 14px 0 0;">'
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        '<td valign="middle" bgcolor="' + MARINHO + '" style="' + _fundo_fixo(MARINHO) + 'padding:5px;border-radius:9px;">'
        '<img src="' + URL_LOGO + '" width="30" height="30" alt="LicitaPlena" '
        'style="display:block;border:0;width:30px;height:30px;"></td>'
        '<td valign="middle" style="' + f + 'color:' + MARINHO + ';font-size:20px;font-weight:bold;padding-left:10px;">LicitaPlena</td>'
        '</tr></table></td></tr>' + faixa +
        '<tr><td height="3" bgcolor="' + CIANO + '" style="' + _fundo_fixo(CIANO) + 'font-size:0;line-height:0;height:3px;">&nbsp;</td></tr>'
        '<tr><td bgcolor="#ffffff" style="background-color:#ffffff;border-radius:0 0 14px 14px;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">'
        + bloco_id + separador + corpo + politica + '</table></td></tr>'
        + rodape + '</table></td></tr></table></body></html>'
    )


def montar_email_texto(nome_empresa, filtro, edicao, quantidade, link, resumo=None, cab=None, abertas=None, vencendo=None, alteracoes=None):
    cab = cab or {}
    topo = "LicitaPlena\n"
    if cab.get("numero"):
        topo += "Edição nº " + str(cab["numero"]) + "\n"
    if cab.get("processado_em"):
        topo += "Data do processamento: " + _processado(cab) + "\n"
    topo += "\n" + "".join(r + ": " + str(v) + "\n" for r, v in _linhas_cabecalho(nome_empresa, filtro, cab))
    if cab.get("responsavel"):
        topo += "\nAos cuidados de " + cab["responsavel"] + ",\n"
    politica = ("\nPOLÍTICA DE USO E RESPONSABILIDADE\n" + "".join(str(i) + ". " + t + "\n" for i, t in enumerate(POLITICA_USO, 1))
                + "Política de Privacidade: " + URL_PRIVACIDADE + "\nApoio: " + EMAIL_SUPORTE + "\n")
    if abertas:
        politica = "\nAinda abertas para você: " + " · ".join(abertas) + "\nVer no painel: " + link + "\n" + politica
    politica = bloco_alteracoes_texto(alteracoes) + politica  # fica logo depois do Vencendo, que entra na frente
    if vencendo:
        politica = ("\nVENCENDO NOS PRÓXIMOS " + str(DIAS_VENCENDO) + " DIAS: " + " · ".join(vencendo) + "\nVer no painel: "
                    + URL_AJUSTAR_FILTROS + "\n" + politica)
    rodape = politica + ("\n--\nVocê recebe este aviso porque cadastrou o filtro " + filtro + " no LicitaPlena.\n"
              "Ajustar meus filtros: " + URL_AJUSTAR_FILTROS + "\n"
              "Para parar de receber, responda este e-mail pedindo o cancelamento.\n"
              "Dúvidas: " + EMAIL_SUPORTE + "\n" + RODAPE_EMPRESA + "\n")
    if not quantidade:
        return (topo + "\n" + _titulo_sem_novo(alteracoes) + " no filtro " + filtro + " da empresa " + nome_empresa + ".\n"
                "Abrir o painel: " + URL_AJUSTAR_FILTROS + "\n" + rodape)
    return (topo + "\n" + _titulo_quantidade(quantidade) + " no filtro " + filtro + " da empresa " + nome_empresa + ".\n"
            "Edição de " + edicao.strftime("%d/%m/%Y") + ".\n"
            + ((" · ".join(resumo) + "\n") if resumo else "") + "\n"
            "Acessar o boletim: " + link + "\n" + rodape)


def destinatarios_do_teste(teste, destinatarios, jornais):
    # Devolve f(email, cliente_id) -> bool. Com "@": compara o e-mail; sem "@": compara o código do cliente.
    if "@" in teste:
        return lambda email, _id: (email or "").strip().lower() == teste
    ids = [d.get("id") for d in destinatarios] + [j.get("cliente_id") for j in jornais]
    codigos = {i: str(c.get("codigo") or "").strip().lower() for i, c in carregar_cabecalhos(ids).items()}
    return lambda _email, cid: bool(cid) and codigos.get(cid) == teste


def somente_email():
    # Modo de teste do workflow (input somente_email): e-mail em minúsculas, ou "" na rodada normal.
    return (os.environ.get("BOLETIM_SOMENTE_EMAIL") or "").strip().lower()


def registrar_log_boletim(destinatario, status, quantidade, mensagem_erro=None):
    # Cada tentativa de envio (sucesso, sem novidades ou erro) vira uma linha em
    # public.logs_boletim - e o que a secao "Envios do Boletim" do admin.html le.
    # Falha ao registrar o log nao pode derrubar o boletim, que ja foi enviado/tentado.
    if somente_email():
        return
    try:
        chave = _chave_servico()
        url = SUPABASE_URL + "/rest/v1/logs_boletim"
        corpo = json.dumps([{
            "cliente_id": destinatario.get("id"),
            "cliente_email": destinatario["email"],
            "cliente_nome": destinatario["nome"],
            "status": status,
            "quantidade_editais": quantidade,
            "mensagem_erro": mensagem_erro,
        }]).encode("utf-8")
        req = urllib.request.Request(url, data=corpo, method="POST", headers={
            "apikey": chave,
            "Authorization": "Bearer " + chave,
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        })
        with urllib.request.urlopen(req, timeout=20) as resp:
            resp.read()
    except Exception as e:
        log("AVISO: falha ao registrar log do boletim para " + destinatario["email"] + " (" + str(e) + ").")


def enviar_zeptomail(token, destino_email, nome_destinatario, assunto, texto, html_corpo):
    token = re.sub(r"^Zoho-enczapikey\s+", "", token.strip()).strip("\"'").strip()
    # 25/11: o nginx do ZeptoMail devolvia 400 em HTML (token inválido dá 401 em JSON), sinal de cabeçalho malformado:
    # token colado com quebra de linha, espaço ou caractere invisível no meio. O token é base64: fica só com esses caracteres
    # e registra no log o que foi descartado (sem mostrar o token).
    descartados = sorted({repr(c) for c in token if not re.match(r"[A-Za-z0-9+/=_.-]", c)})
    if descartados:
        log("AVISO: ZEPTOMAIL_TOKEN tinha caracteres estranhos (removidos): " + ", ".join(descartados))
        token = re.sub(r"[^A-Za-z0-9+/=_.-]", "", token)
    # Limites do ZeptoMail (TM_8001/SM_129): nome até 250 e assunto até 500 caracteres; nome vazio vai sem a chave,
    # como no envio do site (enviar-resumo-edital.js), em vez de "name": "" ou null.
    nome = (nome_destinatario or "").strip()[:250]
    destino = {"address": destino_email.strip(), **({"name": nome} if nome else {})}
    corpo = {
        "from": {"address": REMETENTE_ZEPTO, "name": NOME_ZEPTO},
        "reply_to": [{"address": RESPONDER_PARA, "name": "LicitaPlena"}],
        "to": [{"email_address": destino}],
        "subject": assunto[:500],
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
        # O motivo do 400 vem no corpo (código TM_/SM_ e mensagem): vai sempre para o log, sem nenhum e-mail.
        motivo = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "<e-mail>", corpo_erro)[:300]
        dica = ""
        if re.search(r"SM_111|SM_113|sender|domain", corpo_erro, re.I):
            dica = "remetente recusado pelo ZeptoMail: confirme " + REMETENTE_ZEPTO + " no Agent — "
        elif re.search(r"SM_128|SM_133", corpo_erro):
            dica = "conta do ZeptoMail ainda em análise ou no limite do teste — "
        e.msg = dica + (e.msg or "") + " — " + motivo
        raise


def enviar_gmail(destino_email, assunto, texto, html_corpo):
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


def enviar_email(destino_email, nome_destinatario, editais_novos, filtro="", filtro_id=FILTRO_ID_PADRAO, cab=None, abertas=None, vencendo=None,
                 total_dia=None, alteracoes=None):
    # Aviso curto: so a quantidade e o link do painel (a lista fica la, atras do login). cab: numero da edicao e
    # dados do cliente (carregar_cabecalhos); a hora do processamento e a de agora em Brasilia.
    quantidade = len(editais_novos)
    agora = agora_brasilia()
    edicao = agora.date()
    cab = dict(cab or {}, processado_em=agora)
    link = montar_link_boletim(edicao, filtro_id)
    assunto = montar_assunto(cab.get("numero"), agora)
    resumo = montar_resumo(editais_novos)
    if quantidade and total_dia and total_dia > quantidade:  # rodada seguinte do dia: o total bate com o selo do painel
        resumo = [str(total_dia) + " no total na edição de hoje"] + resumo
    resumo_abertas = montar_resumo_abertas(abertas, agora)
    resumo_vencendo = montar_resumo_vencendo(vencendo, agora)
    texto = montar_email_texto(nome_destinatario, filtro, edicao, quantidade, link, resumo, cab, resumo_abertas, resumo_vencendo, alteracoes)
    html_corpo = montar_email_html(nome_destinatario, filtro, edicao, quantidade, link, resumo, cab, resumo_abertas, resumo_vencendo, alteracoes)
    token = os.environ.get("ZEPTOMAIL_TOKEN")
    erro = RuntimeError("ZEPTOMAIL_TOKEN nao configurado (Settings > Secrets and variables > Actions no GitHub).")
    for tentativa in range(1, TENTATIVAS_ZEPTO + 1) if token else []:
        try:
            enviar_zeptomail(token, destino_email, nome_destinatario, assunto, texto, html_corpo)
            return
        except Exception as e:
            erro = e
            # Tipo, código HTTP e motivo do ZeptoMail (já sem e-mail); nunca o token.
            log("ZeptoMail falhou (tentativa " + str(tentativa) + "/" + str(TENTATIVAS_ZEPTO) + ": " + type(e).__name__
                + " " + str(getattr(e, "code", "")) + " " + str(getattr(e, "msg", e)) + ")")
            if tentativa < TENTATIVAS_ZEPTO:
                time.sleep(ESPERA_ZEPTO_SEGUNDOS)
    if os.environ.get("BOLETIM_GMAIL_RESERVA") == "1":
        log("BOLETIM_GMAIL_RESERVA=1: enviando pelo Gmail de reserva.")
        enviar_gmail(destino_email, assunto, texto, html_corpo)
        return
    raise erro


def registrar_edicao(destinatario, edicao, editais, filtro_id=FILTRO_ID_PADRAO, filtro_nome=None):
    # Guarda os numeros dos editais da edicao para o painel abrir pelo link do aviso e listar
    # os dias anteriores (supabase/boletim_edicoes.sql). Devolve o numero da edicao (None sem ele). Sem id de conta
    # (destinatario fixo) nao ha painel para abrir. Falha aqui nao pode derrubar o aviso.
    # Sem novidade a linha so e criada se o dia ainda nao tem edicao: nao apaga a lista de uma rodada anterior.
    if not destinatario.get("id") or somente_email():  # teste: não cria nem numera edição oficial
        return None
    try:
        numeros = [e.get("numeroControlePNCP") for e in editais if e.get("numeroControlePNCP")][:500]
        chave = _chave_servico()
        corpo = json.dumps([{
            "cliente_id": destinatario["id"],
            "edicao": edicao.isoformat(),
            "filtro_id": filtro_id,
            "filtro_nome": filtro_nome or nome_filtro(destinatario),
            "empresa": destinatario["nome"],
            "quantidade": len(editais),
            "numeros": numeros,
        }]).encode("utf-8")
        req = urllib.request.Request(SUPABASE_URL + "/rest/v1/boletim_edicoes?on_conflict=cliente_id,edicao,filtro_id",
            data=corpo, method="POST", headers={
                "apikey": chave, "Authorization": "Bearer " + chave, "Content-Type": "application/json",
                "Prefer": "resolution=" + ("merge-duplicates" if editais else "ignore-duplicates") + ",return=representation"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            linhas = json.loads(resp.read().decode("utf-8") or "[]")
        if not linhas:  # ja existia (ignore-duplicates nao devolve a linha): le o numero de antes
            linhas = _get_json("boletim_edicoes?select=numero&cliente_id=eq." + urllib.parse.quote(str(destinatario["id"]), safe="")
                               + "&edicao=eq." + edicao.isoformat() + "&filtro_id=eq." + urllib.parse.quote(filtro_id, safe=""))
        return (linhas[0] if linhas else {}).get("numero")
    except Exception as e:
        log("AVISO: falha ao registrar a edicao do boletim de " + destinatario["email"] + " (" + str(e) + ").")
        return None


# ---- WhatsApp via CallMeBot (API gratuita, nao-oficial) ----
# Manda so pro numero que autorizou o bot (ver instrucoes acima, junto de DESTINATARIOS).
CALLMEBOT_URL = "https://api.callmebot.com/whatsapp.php"


def montar_mensagem_whatsapp(nome_destinatario, editais_novos):
    # WhatsApp/CallMeBot nao tem HTML - mensagem em texto puro, com *negrito* (markdown do
    # proprio WhatsApp). Limita a quantidade de editais no corpo da mensagem pra nao ficar
    # gigante (o e-mail continua trazendo a lista completa).
    limite = 8
    linhas = [
        "🔔 *LicitaPlena* - Novas oportunidades",
        f"Ola, {nome_destinatario}! Encontramos {len(editais_novos)} nova(s) oportunidade(s):",
        "",
    ]
    for e in editais_novos[:limite]:
        orgao = e.get("orgaoEntidade", {}).get("razaoSocial") or "Orgao nao informado"
        objeto = e.get("objetoCompra") or "Objeto nao informado"
        if len(objeto) > 140:
            objeto = objeto[:140].rstrip() + "..."
        linhas.append(f"📌 *{orgao}*")
        linhas.append(objeto)
        linhas.append(link_pncp(e))
        linhas.append("")
    if len(editais_novos) > limite:
        linhas.append(f"...e mais {len(editais_novos) - limite} oportunidade(s). Lista completa no e-mail.")
    return "\n".join(linhas)


def enviar_whatsapp(telefone, apikey, mensagem):
    params = {"phone": telefone, "text": mensagem, "apikey": apikey}
    url = CALLMEBOT_URL + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read().decode("utf-8", errors="ignore")


# Boletim e de segunda a sexta (dono, 14/12/2026). O cron do GitHub chegou a atrasar 13-17 h (rodadas de sexta
# caindo no sabado, 12/12), por isso a agenda principal e o pg_cron do Supabase (supabase/boletim_agenda.sql) e as
# rodadas automaticas atrasadas ou repetidas sao puladas aqui.
INTERVALO_MINIMO_RODADAS = timedelta(minutes=150)


def motivo_para_pular(agora, nome_feriado=None, ultima_rodada=None, automatica=True):
    if agora.weekday() >= 5:
        return "fim de semana (boletim e de segunda a sexta)"
    if nome_feriado:
        return "feriado nacional (" + nome_feriado + ")"
    if not automatica:
        return None
    if agora.hour < 5:
        return "madrugada: rodada atrasada da agenda; a das 7h cobre"
    if ultima_rodada and agora - ultima_rodada < INTERVALO_MINIMO_RODADAS:
        return "ja houve rodada as " + ultima_rodada.astimezone(FUSO_BRASILIA).strftime("%H:%M")
    return None


def ler_ultima_rodada():
    try:
        linhas = _get_json("dados_robo?chave=eq.boletim_ultima_rodada&select=dado")
        em = (linhas[0].get("dado") or {}).get("em") if linhas else None
        return datetime.fromisoformat(em) if em else None
    except Exception as e:
        log("AVISO: nao li a ultima rodada do boletim (" + str(e) + "); segue sem a trava de repeticao.")
        return None


def gravar_ultima_rodada(agora):
    try:
        chave = _chave_servico()
        corpo = json.dumps([{"chave": "boletim_ultima_rodada", "dado": {"em": agora.isoformat()},
                             "atualizado_em": datetime.utcnow().isoformat() + "Z"}]).encode("utf-8")
        req = urllib.request.Request(SUPABASE_URL + "/rest/v1/dados_robo?on_conflict=chave", data=corpo, method="POST", headers={
            "apikey": chave, "Authorization": "Bearer " + chave, "Content-Type": "application/json",
            "Prefer": "resolution=merge-duplicates,return=minimal"})
        urllib.request.urlopen(req, timeout=20).close()
    except Exception as e:
        log("AVISO: nao gravei a ultima rodada do boletim (" + str(e) + ").")


def motivo_para_pular_rodada():
    if somente_email():  # teste manual: sempre roda e nao grava nada
        return None
    agora = agora_brasilia()
    automatica = os.environ.get("BOLETIM_ORIGEM") == "agenda"
    motivo = motivo_para_pular(agora, hoje_e_feriado_nacional(), ler_ultima_rodada() if automatica else None, automatica)
    if not motivo:
        gravar_ultima_rodada(agora)
    return motivo


def main():
    log("=== Iniciando busca de editais ===")
    motivo = motivo_para_pular_rodada()
    if motivo:
        log("Boletim nao sera enviado nesta rodada: " + motivo + ".")
        return
    historico = carregar_historico()
    if historico is None:
        if not somente_email():
            # Sem saber o que ja foi avisado nao da para mandar sem repetir e-mail: a proxima rodada da agenda tenta de novo.
            log("Boletim nao sera enviado nesta rodada: historico de editais vistos indisponivel (evita e-mail repetido).")
            return
        historico = {}  # teste manual nao grava nada: segue sem historico

    destinatarios = montar_lista_destinatarios()
    log("Destinatarios do boletim: " + str(len(destinatarios)) + " (" + str(len(DESTINATARIOS)) +
        " fixo(s) + " + str(len(destinatarios) - len(DESTINATARIOS)) + " cliente(s) aprovado(s) no Supabase).")

    jornais = carregar_jornais() if e_rodada_dos_jornais() else []
    teste = somente_email()
    if teste:
        # O repositório é público e o input do workflow aparece na página da rodada: aceita também o CÓDIGO do
        # cliente (clientes.codigo, o "Identificação do cliente" do cabeçalho), para o teste não expor e-mail.
        alvo = destinatarios_do_teste(teste, destinatarios, jornais)
        destinatarios = [d for d in destinatarios if alvo(d.get("email"), d.get("id"))]
        jornais = [j for j in jornais if alvo(j.get("email"), j.get("cliente_id"))]
        log("MODO TESTE (somente_email): " + str(len(destinatarios)) + " boletim(ns) e " + str(len(jornais))
            + " jornal(is) para " + teste + "; nada sera gravado.")
    log("Jornais nesta rodada: " + str(len(jornais)) + ".")

    ufs_necessarias = set()
    precisa_todas = False
    for j in jornais:
        if _ufs_do_filtro(j["filtro"]) is None:
            precisa_todas = True
        else:
            ufs_necessarias.update(_ufs_do_filtro(j["filtro"]))
    for d in destinatarios:
        if d["ufs"] is None:
            precisa_todas = True
        else:
            ufs_necessarias.update(d["ufs"])
    if precisa_todas:
        ufs_para_buscar = TODAS_UFS
    else:
        ufs_para_buscar = sorted(ufs_necessarias)

    pool = buscar_pool_por_uf(ufs_para_buscar)
    todas_palavras = [p for d in destinatarios for p in d["palavras_chave"]] + [p for j in jornais for p in _palavras_do_texto(j["filtro"].get("palavrasRaw"))]
    try:
        achados = buscar_achados_pncp(termos_para_buscar(todas_palavras), None if precisa_todas else ufs_para_buscar)
        achados = conferir_achados(achados, pool)
    except Exception as e:  # a busca por termo so soma achados: nunca segura os e-mails
        log("AVISO: busca do PNCP por termo indisponivel (" + str(e) + "); boletim segue sem ela.")
        achados = {}
    prospecta = carregar_prospecta()
    cabecalhos = carregar_cabecalhos([d.get("id") for d in destinatarios] + [j["cliente_id"] for j in jornais])
    # Um "agora" para a rodada toda: o dia do boletim é o dia em Brasília em que a rodada começou.
    agora_rodada = agora_brasilia()
    dia = agora_rodada.date()
    dias_publicacao = dias_da_edicao(dia)

    for d in destinatarios:
        try:
            if d["ufs"] is None:
                editais = []
                for uf in ufs_para_buscar:
                    editais.extend(pool.get(uf, []))
            else:
                editais = []
                for uf in d["ufs"]:
                    editais.extend(pool.get(uf, []))

            chave_hist = d.get("chave_historico") or d["email"]
            # Uma passada pela regra de palavras para tudo que está aberto; o dia e o Vencendo saem daí.
            do_filtro = filtrar_por_palavra_chave(filtrar_por_uf_exata(editais, d["ufs"]), d["palavras_chave"], achados)
            extras = {"excluir": d.get("excluir"), "limitar": d.get("limitar")}
            do_filtro = [e for e in do_filtro if _passa_no_jornal(e, extras)]
            # Idempotência por empresa/dia: as rodadas do dia acumulam na MESMA edição (numeros unidos) e cada e-mail conta
            # só o que entrou desde o aviso anterior. Marca só depois do envio: falha de envio tenta de novo na próxima.
            chave_envio = "enviado:" + chave_hist
            ja = historico.get(chave_envio) if isinstance(historico.get(chave_envio), dict) else {}
            ja_hoje = None if teste or ja.get("dia") != dia.isoformat() else list(ja.get("numeros") or [])
            # Atrasado já avisado em edição anterior não volta; o desta edição continua contando nela (E1, 26/12).
            vistos_antes = set(historico.get(chave_hist, [])) - set(ja_hoje or [])
            filtrados = editais_do_dia(do_filtro, dias_publicacao, agora_rodada, vistos_antes)
            vencendo = editais_vencendo(do_filtro, agora_rodada)
            abertas = ainda_abertas(_sem_repetidos(do_filtro), agora_rodada) if deve_mandar_abertas(chave_hist not in historico, agora_rodada) else None
            novos = [e for e in filtrados if e.get("numeroControlePNCP") not in set(ja_hoje or [])]
            uniao = list(ja_hoje or []) + [e.get("numeroControlePNCP") for e in novos if e.get("numeroControlePNCP")]
            alteracoes, retrato = alteracoes_do_cliente(do_filtro, {e.get("numeroControlePNCP") for e in editais},
                set(historico.get(chave_hist, [])) | set(uniao), historico.get(PREFIXO_RETRATO + chave_hist), agora_rodada,
                ler_estado_fora_do_pool)

            log(d["nome"] + ": " + str(len(filtrados)) + " publicado(s) no dia (" + str(len(novos)) + " novo(s)), "
                + str(len(vencendo)) + " vencendo.")

            # Sem edital novo nem alteração não há e-mail (26/12: boletim 3x ao dia, nunca aviso vazio). Exceção: o resumo
            # "Ainda abertas" do 1º boletim e da segunda de manhã, uma vez no dia.
            if teste or novos or alteracoes or (ja_hoje is None and abertas):
                filtro_id = d.get("chave_historico") or FILTRO_ID_PADRAO
                # Antes do aviso: o link já abre a edição. Quantidade gravada = publicados no dia (o "· N" do painel).
                numero = registrar_edicao(d, dia, [{"numeroControlePNCP": n} for n in uniao], filtro_id)
                cab = dict(cabecalhos.get(d.get("id")) or {}, numero=numero)
                enviar_email(d["email"], d["nome"], novos, nome_filtro(d), filtro_id, cab, abertas, vencendo, len(uniao), alteracoes)
                if not teste:
                    historico[chave_envio] = {"dia": dia.isoformat(), "numeros": uniao}
                    historico[chave_hist] = list(set(historico.get(chave_hist, [])) | {e.get("numeroControlePNCP") for e in filtrados})
                    historico[PREFIXO_RETRATO + chave_hist] = retrato
                    # Grava já, antes de log, WhatsApp e Prospecta: se o job cair depois daqui, a rodada seguinte não repete o e-mail.
                    try:
                        salvar_historico(historico)
                    except Exception as e:
                        log("AVISO: historico nao gravado apos o envio (" + str(e) + "); tenta de novo no fim da rodada.")
                log("E-mail enviado para " + d["email"] + " com " + str(len(novos)) + " edital(is) novo(s).")
                registrar_log_boletim(d, "enviado" if novos else "sem_novidades", len(novos))

                whatsapp_cfg = None if teste or not novos else d.get("whatsapp")
                if whatsapp_cfg and whatsapp_cfg.get("telefone") and whatsapp_cfg.get("apikey"):
                    try:
                        mensagem = montar_mensagem_whatsapp(d["nome"], novos)
                        enviar_whatsapp(whatsapp_cfg["telefone"], whatsapp_cfg["apikey"], mensagem)
                        log("WhatsApp enviado para " + whatsapp_cfg["telefone"] + ".")
                    except Exception as e:
                        # Falha no WhatsApp nao pode derrubar o e-mail, que ja foi enviado.
                        log("ERRO ao enviar WhatsApp para " + d["nome"] + ": " + str(e))
            else:
                log(d["nome"] + ": nada novo no dia desde o último aviso; sem e-mail.")

            empresa_id = (d.get("chave_historico") or "").partition("empresa:")[2]
            if empresa_id in prospecta and novos and not teste:
                try:
                    n = sugerir_no_funil(empresa_id, itens_prospecta(novos, d["palavras_chave"], prospecta[empresa_id]))
                    log(d["nome"] + ": Prospecta pos " + str(n) + " licitacao(oes) no Funil.")
                except Exception as e:
                    # Falha no Prospecta nao pode derrubar o boletim, que ja foi enviado.
                    log("ERRO no Prospecta de " + d["nome"] + ": " + str(e))

            vistos_deste = set(historico.get(chave_hist, []))
            for e in filtrados:
                vistos_deste.add(e.get("numeroControlePNCP"))
            historico[chave_hist] = list(vistos_deste)
            historico[PREFIXO_RETRATO + chave_hist] = retrato  # só aqui, depois do envio: a alteração avisada não volta
        except Exception as e:
            log("ERRO ao processar destinatario " + d["nome"] + ": " + str(e))
            registrar_log_boletim(d, "erro", 0, mensagem_erro=str(e))

    for j in jornais:
        enviar_jornal(j, pool, historico, cabecalhos, achados)

    if teste:
        log("MODO TESTE: historico de editais vistos nao foi alterado.")
    else:
        salvar_historico(historico)
    log("=== Fim da execucao ===")


# ---- Prospecta (funil_v3.sql): as melhores do boletim entram sozinhas no Funil da empresa ----
# Ligado por empresa em "Metas e automacao" (operacao_funil_preferencias.prospecta_ativo). O robo so calcula a nota e
# manda a lista ordenada; a funcao prospecta_sugerir (service_role) aplica a nota minima, o limite do dia e nao duplica.
def nota_oportunidade(e, palavras, valor_minimo=0, agora=None):
    # Ate 60 pelas palavras do filtro achadas no objeto, 25 pelo valor, 15 se ha pelo menos 3 dias ate o fim das propostas.
    objeto = _normalizar(e.get("objetoCompra") or "")
    achadas = len({_normalizar(p) for p in (palavras or []) if _normalizar(p) and _normalizar(p) in objeto})
    nota = {0: 0, 1: 40, 2: 50}.get(achadas, 60)
    valor = _numero(e.get("valorTotalEstimado"))
    if valor and valor > 0 and valor >= (valor_minimo or 0):
        nota += 25
    agora = agora or datetime.now(timezone(timedelta(hours=-3)))
    try:
        fim = datetime.fromisoformat(str(e.get("dataEncerramentoProposta"))[:19]).replace(tzinfo=timezone(timedelta(hours=-3)))
        if fim - agora >= timedelta(days=3):
            nota += 15
    except ValueError:
        pass
    return min(nota, 100)


def carregar_prospecta():
    # {empresa_id: valor minimo da meta}. Sem a tabela (SQL nao aplicado) ou erro: {} e o boletim segue normal.
    try:
        linhas = _get_json("operacao_funil_preferencias?prospecta_ativo=eq.true&select=empresa_id,meta")
    except Exception as e:
        log("AVISO: Prospecta indisponivel (" + str(e) + ").")
        return {}
    return {l["empresa_id"]: (_numero((l.get("meta") or {}).get("valor_minimo")) or 0) for l in linhas if l.get("empresa_id")}


def itens_prospecta(editais, palavras, valor_minimo=0, agora=None, limite=20):
    itens = []
    for e in editais:
        n = e.get("numeroControlePNCP") or ""
        if not re.match(r"^\d{14}-\d-\d{6}/\d{4}$", n):
            continue
        valor = _numero(e.get("valorTotalEstimado"))
        itens.append({
            "numero_controle": n, "objeto": (e.get("objetoCompra") or "")[:1000],
            "orgao": ((e.get("orgaoEntidade") or {}).get("razaoSocial") or "")[:300], "modalidade": (e.get("modalidadeNome") or "")[:120],
            "link": link_pncp(e), "valor": ("%.2f" % valor) if valor and valor > 0 else None,
            "publicacao": str(e.get("dataPublicacaoPncp") or "")[:10], "encerramento": str(e.get("dataEncerramentoProposta") or "")[:19],
            "nota": nota_oportunidade(e, palavras, valor_minimo, agora),
        })
    itens.sort(key=lambda i: -i["nota"])
    return itens[:limite]


def sugerir_no_funil(empresa_id, itens):
    chave = _chave_servico()
    corpo = json.dumps({"p_empresa": empresa_id, "p_itens": itens}).encode("utf-8")
    req = urllib.request.Request(SUPABASE_URL + "/rest/v1/rpc/prospecta_sugerir", data=corpo, method="POST",
                                 headers={"apikey": chave, "Authorization": "Bearer " + chave, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return int(json.loads(resp.read().decode("utf-8")) or 0)


def enviar_jornal(j, pool, historico, cabecalhos=None, achados=None):
    # Um e-mail por jornal, so com o que ainda nao foi mandado neste jornal.
    destino = {"id": j["cliente_id"], "email": j["email"], "nome": "Jornal " + j["nome"]}
    try:
        editais = []
        for uf in (_ufs_do_filtro(j["filtro"]) or TODAS_UFS):
            editais.extend(pool.get(uf, []))
        chave = "jornal:" + str(j["id"])
        vistos = set(historico.get(chave, []))
        # Mesmo recorte do boletim principal (regra do dono): o dia só com o publicado na edição (editais_do_dia) e o que
        # vence em até 7 dias no bloco vermelho. Vencendo ainda não avisado neste jornal também dispara o e-mail: senão a
        # dispensa publicada hoje com prazo de 3 dias nunca chegava (revisão 27/12).
        agora = agora_brasilia()
        do_dia = editais_do_dia(editais, dias_da_edicao(agora.date()), agora, vistos)
        novos = [e for e in filtrar_jornal(do_dia, j["filtro"], achados) if e.get("numeroControlePNCP") not in vistos]
        vencendo = filtrar_jornal(editais_vencendo(editais, agora), j["filtro"], achados)
        vencendo_novo = [e for e in vencendo if e.get("numeroControlePNCP") not in vistos]
        if not novos and not vencendo_novo:
            log("Jornal " + j["nome"] + ": nada novo, sem e-mail.")
            return
        numero = registrar_edicao({"id": j["cliente_id"], "email": j["email"], "nome": j["empresa"] or j["nome"], "palavras_chave": [j["nome"]]},
                                  hoje_brasilia(), novos, chave, j["nome"])
        cab = dict((cabecalhos or {}).get(j["cliente_id"]) or {}, numero=numero)
        enviar_email(j["email"], j["empresa"] or j["nome"], novos, j["nome"], chave, cab, vencendo=vencendo)
        registrar_log_boletim(destino, "enviado", len(novos))
        historico[chave] = list(vistos | {e.get("numeroControlePNCP") for e in novos + vencendo})
        log("Jornal " + j["nome"] + ": " + str(len(novos)) + " edital(is) enviado(s).")
    except Exception as e:
        log("ERRO no jornal " + j["nome"] + ": " + str(e))
        registrar_log_boletim(destino, "erro", 0, mensagem_erro=str(e))


# ---- Bloco "Alterações" (pedido do dono 26/12, como o ConLicitação) ----
# Edital que o cliente já recebeu, que ainda bate no filtro dele e que mudou depois: prorrogado, suspenso, retificado,
# revogado ou anulado. O histórico guarda por cliente o último estado já avisado (chave "retrato:<chave do histórico>",
# {numero: [prazo, situação, data de atualização, fonte da data de atualização]}). Cada rodada compara o estado de agora com esse retrato; o retrato
# novo só é gravado quando a rodada termina sem erro (depois do envio), então a mesma alteração não volta no boletim
# seguinte e uma falha de envio não perde a alteração. Fontes: o próprio pool do PNCP (situacaoCompraNome,
# dataEncerramentoProposta, dataAtualizacao) e, para edital que saiu do pool, o monitor de processos.
PREFIXO_RETRATO = "retrato:"
DIAS_RETRATO = 7  # depois de 7 dias do prazo vencido a alteração não interessa mais: o retrato esquece o edital
LIMITE_ALTERACOES = 20
LOTE_FORA_DO_POOL = 100  # números por consulta ao Supabase (tamanho da URL)
NUMERO_PNCP = re.compile(r"\d{14}-\d-\d{6}/\d{4}")  # use fullmatch: com match, "numero\n" passaria
SITUACOES_PARADAS = [(re.compile("revog", re.I), "Revogado"), (re.compile("anulad", re.I), "Anulado"),
                     (re.compile("suspens", re.I), "Suspenso")]


def estado_do_edital(e, fonte="pncp"):
    # fonte: de onde veio a data de atualização. O pool traz dataAtualizacao; o monitor grava dataAtualizacaoGlobal,
    # outro campo, então as duas não se comparam (a troca de fonte viraria "Retificado" falso).
    return [e.get("dataEncerramentoProposta") or e.get("dataSessao") or None,
            e.get("situacaoCompraNome") or None, e.get("dataAtualizacao") or None, fonte]


def _estado4(estado):
    # Retrato gravado antes da fonte (3 campos) era sempre do pool do PNCP.
    return list(estado) + ["pncp"] if len(estado) == 3 else list(estado)


def mesclar_estado(antes, agora):
    # Campo que veio vazio (coleta de reserva sem situação nem atualização) mantém o valor já avisado: senão a
    # revogação seguinte não teria com o que comparar. A data de atualização anda junto com a fonte dela.
    if not (isinstance(antes, list) and len(antes) in (3, 4)):
        return agora
    antes, agora = _estado4(antes), _estado4(agora)
    atu = agora[2:4] if agora[2] else antes[2:4]
    return [agora[0] or antes[0], agora[1] or antes[1]] + atu


def _situacao_parada(texto):
    return next((rotulo for padrao, rotulo in SITUACOES_PARADAS if padrao.search(texto or "")), None)


SITUACAO_FINAL = re.compile(r"revogad|anulad|homologad|fracassad|desert|cancelad|encerrad", re.I)


def tipo_da_alteracao(antes, agora):
    # Só compara o campo que existe nos dois lados: a coleta de reserva (abertas_da_coleta) não traz situação nem
    # data de atualização, e isso não pode virar alteração. Uma linha por edital, a mudança mais forte primeiro.
    if not (isinstance(antes, list) and len(antes) in (3, 4)):
        return None
    (fim_a, sit_a, atu_a, fonte_a), (fim_b, sit_b, atu_b, fonte_b) = _estado4(antes), _estado4(agora)
    parada = _situacao_parada(sit_b)
    if sit_a and parada and parada != _situacao_parada(sit_a):
        return parada
    prazo_a = _instante_prazo({"dataEncerramentoProposta": fim_a})
    prazo_b = _instante_prazo({"dataEncerramentoProposta": fim_b})
    if prazo_a and prazo_b and prazo_a != prazo_b:
        return "Prorrogado" if prazo_b > prazo_a else "Data alterada"
    # No PNCP toda edição da contratação pelo órgão é uma retificação e muda dataAtualizacao. Só no pool: o monitor grava
    # dataAtualizacaoGlobal, que muda também com resultado e homologação (não é retificação).
    if atu_a and atu_b and fonte_a == fonte_b == "pncp" and atu_a != atu_b:
        return "Retificado"
    return None


def _data_curta(valor):
    prazo = _instante_prazo({"dataEncerramentoProposta": valor})
    return prazo.astimezone(FUSO_BRASILIA).strftime("%d/%m/%Y") if prazo else ""


def ler_estado_fora_do_pool(numeros):
    # Edital que saiu do pool do PNCP (prazo vencido, revogado) e virou processo de algum cliente: o monitor de
    # processos (operacao_monitor_processos) segue conferindo a compra no PNCP. Órgão e objeto vêm da coleta gravada.
    numeros = [n for n in numeros if NUMERO_PNCP.fullmatch(n or "")]
    saida = {}
    for i in range(0, len(numeros), LOTE_FORA_DO_POOL):
        lista = ",".join(urllib.parse.quote(n, safe="") for n in numeros[i:i + LOTE_FORA_DO_POOL])
        # Só o retrato da consulta ao PNCP: encerramento_propostas pode ter sido digitado à mão por outra empresa.
        processos = _get_json("operacao_monitor_processos?select=numero_controle_pncp,situacao:retrato->compra->>situacao,"
                              "encerramento:retrato->compra->>encerramento,verificado_em,atualizacao:retrato->compra->>atualizacao"
                              "&verificado_em=not.is.null"
                              "&numero_controle_pncp=in.(" + lista + ")")
        if not processos:
            continue
        coleta = {c.get("chave"): c for c in _get_json("oportunidades_abertas?select=chave,objeto,orgao:dado->>orgao"
                                                        "&chave=in.(" + lista + ")")}
        # Mesmo edital em duas empresas: vale o processo verificado por último.
        for p in sorted(processos, key=lambda p: str(p.get("verificado_em") or "")):
            n = p.get("numero_controle_pncp")
            c = coleta.get(n) or {}
            saida[n] = {"numeroControlePNCP": n, "dataEncerramentoProposta": p.get("encerramento"),
                        "situacaoCompraNome": p.get("situacao"), "dataAtualizacao": p.get("atualizacao"),
                        "objetoCompra": c.get("objeto") or "", "orgaoEntidade": {"razaoSocial": c.get("orgao") or ""}}
    return saida


def alteracoes_do_cliente(do_filtro, no_pool, recebidos, retrato, agora, ler_fora=None):
    # do_filtro: editais de agora que batem no filtro; no_pool: números de tudo que veio da UF (com ou sem filtro);
    # recebidos: números já mandados ao cliente (com os desta rodada). Devolve (alterações, retrato novo).
    retrato = retrato if isinstance(retrato, dict) else {}
    atuais = {e.get("numeroControlePNCP"): e for e in do_filtro if e.get("numeroControlePNCP") in recebidos}
    # Edital ainda no pool mas fora do filtro (o cliente mudou o filtro) não entra: só o que sumiu do pool vai ao monitor.
    sumidos = [n for n in retrato if n not in no_pool]
    fora = {}
    if sumidos and ler_fora:
        try:
            fora = ler_fora(sumidos)
        except Exception as e:  # fonte extra: sem ela o bloco sai só com o que está no pool
            log("AVISO: monitor de processos indisponível para o bloco Alterações (" + str(e) + ").")
    alteracoes, novo = [], {}
    for n, antes in retrato.items():
        e, fonte = atuais.get(n), "pncp"
        if e is None:
            e, fonte = fora.get(n), "monitor"
        if e is None:
            prazo = _instante_prazo({"dataEncerramentoProposta": (antes or [None])[0]}) if isinstance(antes, list) else None
            if n not in no_pool and prazo and prazo >= agora - timedelta(days=DIAS_RETRATO):
                novo[n] = antes  # sumiu e ninguém confere: guarda até o prazo ficar velho
            continue
        estado = estado_do_edital(e, fonte)
        mesclado = mesclar_estado(antes, estado)
        # Avisa antes de decidir se esquece: a revogação é justamente o que tira o edital do pool.
        tipo = tipo_da_alteracao(antes, estado)
        if tipo:
            datas = tipo in ("Prorrogado", "Data alterada")
            alteracoes.append({"tipo": tipo, "orgao": ((e.get("orgaoEntidade") or {}).get("razaoSocial") or "").strip(),
                               "objeto": " ".join(str(e.get("objetoCompra") or "").split())[:90],
                               "de": _data_curta(antes[0]) if datas else "", "para": _data_curta(estado[0]) if datas else "",
                               "link": montar_link_pncp(e)})
        if fonte == "monitor":
            prazo = _instante_prazo({"dataEncerramentoProposta": mesclado[0]})
            if prazo and prazo < agora - timedelta(days=DIAS_RETRATO):
                continue  # fora do pool e vencido há mais de 7 dias: o retrato esquece (não cresce sem limite)
            if not prazo and SITUACAO_FINAL.search(str(mesclado[1] or "")):
                continue  # sem prazo: fica enquanto o monitor confere; sai quando a situação é final
        novo[n] = mesclado
    for n, e in atuais.items():
        novo.setdefault(n, estado_do_edital(e))
    # Todas contam como avisadas: o e-mail mostra LIMITE_ALTERACOES e diz quantas ficaram de fora, com o link do painel.
    return alteracoes, novo


def _linha_alteracao_texto(a):
    datas = (": de " + a["de"] + " para " + a["para"]) if a.get("de") and a.get("para") else ""
    return a["tipo"] + datas + " · " + (a["orgao"] or "Órgão não informado") + " · " + a["objeto"]


def _resto_alteracoes(resto):
    # O painel não lista alterações: o aviso diz quantas ficaram de fora e pede para conferir cada edital.
    return ("E mais " + str(resto) + (" alteração" if resto == 1 else " alterações")
            + " em editais que você recebeu; confira cada edital no painel.")


def bloco_alteracoes_html(alteracoes):
    if not alteracoes:
        return ""
    esc, f = html.escape, FONTE_EMAIL
    linhas = "".join(
        '<div style="' + f + 'font-size:14px;line-height:20px;color:' + COR_CORPO + ';padding:0 0 10px 0;">'
        '<b style="color:' + COR_TEXTO + ';">' + esc(a["tipo"]) + '</b>'
        + (' de ' + esc(a["de"]) + ' para <b>' + esc(a["para"]) + '</b>' if a.get("de") and a.get("para") else '')
        + '<br>' + esc(a["orgao"] or "Órgão não informado") + ' · ' + esc(a["objeto"])
        + '<br><a href="' + esc(a["link"], quote=True) + '" style="color:' + ROYAL + ';text-decoration:underline;">Ver o edital</a></div>'
        for a in alteracoes[:LIMITE_ALTERACOES])
    resto = len(alteracoes) - LIMITE_ALTERACOES
    if resto > 0:
        linhas += ('<div style="' + f + 'font-size:14px;line-height:20px;color:' + COR_CORPO + ';padding:0 0 10px 0;">'
                   + esc(_resto_alteracoes(resto)) + ' <a href="' + esc(URL_AJUSTAR_FILTROS, quote=True) + '" style="color:' + ROYAL
                   + ';text-decoration:underline;">Abrir o painel</a></div>')
    return ('<tr><td style="padding:0 28px 24px 28px;"><div style="border-left:4px solid ' + ROYAL + ';padding:4px 0 4px 14px;">'
            '<div style="' + f + 'font-size:16px;line-height:22px;font-weight:bold;color:' + COR_TEXTO + ';padding:0 0 8px 0;">'
            'Alterações em editais que você já recebeu</div>' + linhas + '</div></td></tr>')


def bloco_alteracoes_texto(alteracoes):
    if not alteracoes:
        return ""
    return ("\nALTERAÇÕES EM EDITAIS QUE VOCÊ JÁ RECEBEU:\n"
            + "".join("- " + _linha_alteracao_texto(a) + "\n  " + a["link"] + "\n" for a in alteracoes[:LIMITE_ALTERACOES])
            + (_resto_alteracoes(len(alteracoes) - LIMITE_ALTERACOES) + " Painel: " + URL_AJUSTAR_FILTROS + "\n"
               if len(alteracoes) > LIMITE_ALTERACOES else ""))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log("ERRO FATAL: " + str(e))
        raise
