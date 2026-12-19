# Roda os robôs de e-mail contra o Supabase LOCAL com o envio trocado por uma captura (usado por e2e-jornada-automatica.cjs).
#   python ambiente-teste/robos-sem-envio.py boletim <e-mail do cliente> <dia útil>   duas rodadas do boletim, com o PNCP fora do ar
#   python ambiente-teste/robos-sem-envio.py mudancas <link do portal>     avisos do chat daquele processo
# A última linha da saída é o JSON com os e-mails capturados por rodada.
import json
import os
import sys
import urllib.error
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
URL = os.environ["SUPABASE_URL"]
if not URL.startswith("http://127.0.0.1:"):
    sys.exit("SUPABASE_URL não é local")


def sem_rede(*_a, **_k):
    raise urllib.error.URLError("PNCP fora do ar (simulado)")


def boletim(email, dia):
    import boletim_editais as be
    enviados = []
    be.SUPABASE_URL = URL
    be.buscar_todos_editais = sem_rede
    be._ler_busca_pncp = sem_rede
    be.ZEPTOMAIL_URL = "http://127.0.0.1:1/"
    be.motivo_para_pular_rodada = lambda: None
    be.carregar_jornais = lambda: []
    de_verdade = be.montar_lista_destinatarios
    be.montar_lista_destinatarios = lambda: [d for d in de_verdade() if d["email"] == email]
    # Dia útil e horário fixos: o resultado não muda com o relógio de quem roda (sábado não tem boletim).
    agora = datetime.fromisoformat(dia + "T12:20:00-03:00")
    be.agora_brasilia = lambda: agora
    os.environ["ZEPTOMAIL_TOKEN"] = "captura"
    be.enviar_zeptomail = lambda token, para, nome, assunto, texto, html: enviados.append(
        {"para": para, "assunto": assunto})
    rodadas = []
    for _ in range(2):
        enviados.clear()
        be.main()
        rodadas.append(list(enviados))
    return rodadas


def mudancas(link):
    import lembretes_licitacoes as ll
    enviados = []
    todas = ll.carregar_mudancas_pendentes
    ll.carregar_mudancas_pendentes = lambda: [m for m in todas() if (m.get("detalhe") or {}).get("link") == link]
    ll.enviar_mensagem = lambda para, nome, assunto, texto, html, *a: enviados.append({"para": para, "assunto": assunto})
    ll.avisar_mudancas_edital()
    return [enviados]


print(json.dumps({"boletim": boletim, "mudancas": mudancas}[sys.argv[1]](*sys.argv[2:]), ensure_ascii=False))
