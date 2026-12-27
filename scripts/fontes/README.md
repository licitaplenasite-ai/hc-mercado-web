# Fontes fora do PNCP

Órgãos que publicam licitação só no próprio site, em portal próprio ou em diário oficial, e não no PNCP. Cada
portal é um **adaptador** nesta pasta; três robôs rodam os adaptadores e gravam o resultado onde o painel e o
boletim já leem (`oportunidades_abertas`, chave `fonte:<id>:...`).

## Adaptadores atuais

| Arquivo | `FONTE.id` (prefixo da chave) | O que lê | Robô |
|---|---|---|---|
| `aadc.js` | `aadc` | AADC — Agência Amazonense de Desenvolvimento Cultural (portal SISTP) | `coletar_fontes_extras.js` |
| `faepi.js` | `faepi` | FAEPI — Fundação de Apoio do IFAM (editais) | `coletar_fontes_extras.js` |
| `faepi_cotacoes.js` | `faepi_cotacoes` | FAEPI — processos de compra no Conveniar | `coletar_fontes_extras.js` |
| `bll.js` | `bll` | BLL Compras — processos do AM fora do PNCP | `coletar_fontes_extras.js` |
| `sebrae.js` | `sebrae` | SEBRAE — Canal do Fornecedor (todas as UFs) | `coletar_fontes_extras.js` |
| `senac_am.js` | `senac_am` | SENAC Amazonas — lista de licitações do site regional | `coletar_fontes_extras.js` |
| `senar_am.js` | `senar_am` | SENAR Amazonas — licitações em andamento (Transparência CNA/SENAR) | `coletar_fontes_extras.js` |
| `sest_senat.js` | `sest_senat` | SEST SENAT — E-Compras (nacional e todas as unidades) | `coletar_fontes_extras.js` |
| `fieam.js` | `fieam`, `fiepi` | SESI/SENAI Amazonas e Piauí — Portais de Licitações FIEAM e FIEPI (mesma API JSON) | `coletar_fontes_extras.js` |
| `senar.js` | `senar` | SENAR — licitações em andamento das Administrações Regionais (Transparência CNA/SENAR) | `coletar_fontes_extras.js` |
| `paradigma_wbc.js` | `fiemg`, `firjan`, `fiesc`, `fieb`, `sfiec`, `fiems`, `findes`, `cetiqt` | Portais de compras das federações de indústria (SESI, SENAI, IEL) em MG, RJ, SC, BA, CE, MS, ES e do SENAI CETIQT (RJ) | `coletar_fontes_extras.js` |
| `petrobras.js` | `petrobras` | Petrobras — oportunidades do Petronect | `coletar_fontes_extras.js` |
| `cemig.js` | `cemig` | Cemig — Portal de Compras (Licitar Digital) | `coletar_fontes_extras.js` |
| `itaipu.js` | `itaipu` | Itaipu Binacional — Portal de Compras Eletrônicas | `coletar_fontes_extras.js` |
| `banrisul.js` | `banrisul` | Banrisul — Pregão Online Banrisul | `coletar_fontes_extras.js` |
| `correios.js` | `correios` | Correios — Portal do Fornecedor (licitações a ser abertas) | `coletar_fontes_extras.js` |
| `tce_ce.js` | `tce_ce` | TCE-CE — licitações dos municípios do Ceará | `coletar_fontes_extras.js` |
| `tce_se.js` | `tce_se` | TCE-SE — editais dos jurisdicionados de Sergipe (SAGRES) | `coletar_fontes_extras.js` |
| `tce_rn.js` | `tce_rn` | TCE-RN — editais dos jurisdicionados do RN (Anexo 38 / Licita Fácil) | `coletar_fontes_extras.js` |
| `caixa_imoveis.js` | `caixa_imoveis` | CAIXA — imóveis em Leilão SFI e Licitação Aberta | `coletar_fontes_extras.js` |
| `detran_am.js` | `detran_am` | DETRAN-AM — leilões de veículos | `coletar_fontes_extras.js` |
| `pcp.js` | `pcp` | Portal de Compras Públicas — processos abertos que o portal não envia ao PNCP (aviso do próprio portal) ou fora da Lei 14.133, Brasil todo; triagem em `dados_robo` `pcp_triagem` | `coletar_fontes_extras.js` |
| `csc_am.js` | `csc_am` | CSC/AM — concorrências presenciais do Governo do Amazonas (site do CSC) | `coletar_fontes_extras.js` |
| `contrata_mais_brasil.js` | `contrata_mais_brasil` | Contrata+Brasil (Marketplace do Governo Federal) — demandas abertas de serviços e alimentos, Brasil todo | `coletar_fontes_extras.js` |
| `diario_aam.js` | `diario-aam` | Diário Oficial dos Municípios do Amazonas (AAM) | `coletar_diarios_am.js` |
| `diario_aam.js` (`criar`) | `diario-mun-<slug>` | Diários das associações de municípios no SIGPub (AMUPE, FAMEP, AMM-MG...) | `coletar_diarios_municipais.js` |
| `diario_sc.js` | `diario-mun-sc` | Diário Oficial dos Municípios de SC (DOM/SC, dados abertos do CIGA, 10 s entre pedidos) | `coletar_diarios_municipais.js` |
| `diario_amm_mt.js` | `diario-mun-amm-mt` | Jornal Oficial da AMM-MT (DexaTec, substituiu o SIGPub em MT) | `coletar_diarios_municipais.js` |
| `diario_famem.js` | `diario-mun-famem` | Diário Oficial dos Municípios do Maranhão (FAMEM, SIGANET) | `coletar_diarios_municipais.js` |
| `doe_am.js` | `diario-doe-am` | Diário Oficial do Estado do Amazonas (Imprensa Oficial) | `coletar_diarios_am.js` |
| `dom_manaus.js` | `diario-dom-manaus` | Diário Oficial do Município de Manaus (DOM) | `coletar_diarios_am.js` |
| `dou.js` | `dou` | Diário Oficial da União — Seção 3 (INLABS) | `coletar_diarios_oficiais.js` |
| `querido_diario.js` | `qd` | Diários municipais do Querido Diário (Open Knowledge Brasil) | `coletar_diarios_oficiais.js` |

Apoio (não são adaptadores): `comum.js` (cliente HTTP, PDF, `paraLinha`), `tc_pncp.js` (cruzamento com o PNCP da UF para TCE-SE/RN), `diario_extracao.js`, `avisos_texto.js`,
`html_texto.js` (extração de avisos dos diários).

## Robôs e workflows

| Robô | Workflow (cron UTC) | Adaptadores | Situação da rodada |
|---|---|---|---|
| `scripts/coletar_fontes_extras.js` | `coletar-fontes-extras.yml` (`17 3,9,15,20 * * *`) | portais: `aadc`, `faepi`, `faepi_cotacoes`, `bll`, `sebrae`, `senac_am`, `senar_am`, `sest_senat`, `fieam`, `fiepi`, `senar`, `fiemg`, `firjan`, `fiesc`, `fieb`, `sfiec`, `fiems`, `findes`, `cetiqt`, `petrobras`, `cemig`, `itaipu`, `banrisul`, `correios`, `tce_ce`, `tce_se`, `tce_rn`, `caixa_imoveis`, `detran_am`, `pcp`, `csc_am`, `contrata_mais_brasil` | `dados_robo` `fontes_extras_status` |
| `scripts/coletar_diarios_am.js` | `coletar-diarios-am.yml` (`23 9,14 * * *`) | `diario-aam`, `diario-dom-manaus`, `diario-doe-am` | ver cabeçalho do robô (`diarios_am_lidos`, `diarios_am_revisao`) |
| `scripts/coletar_diarios_municipais.js` | `coletar-diarios-municipais.yml` (`11 8 * * *`, `51 14 * * *`) | `diario-mun-<slug>` (SIGPub) e `diario-mun-sc` | `dados_robo` `diarios_mun_status` |
| `scripts/coletar_diarios_oficiais.js` | `coletar-diarios-oficiais.yml` (`41 9 * * *`) | `dou`, `qd` | ver cabeçalho do robô (`diarios_visto_primeiro`) |

O contrato abaixo (`listar`/`detalhe`/`anexos`) é o dos portais (`coletar_fontes_extras.js`). Os diários seguem o
cabeçalho dos próprios robôs, mas gravam no mesmo formato (`comum.paraLinha`).

## Fluxo

```
adaptador.listar()  ->  itens normalizados (1 por processo, com "aberto")
adaptador.detalhe() ->  só para item novo ou com publicação nova (dado.versao mudou): lê o PDF/página do aviso
comum.paraLinha()   ->  linha de public.oportunidades_abertas
```

- Chave da linha: `fonte:<id>:<idExterno>` (ex.: `fonte:aadc:PP-014/2026`). A mesma chave vai em
  `dado.numeroControlePNCP`, porque o painel abre a edição do boletim por ela; `numero_controle_pncp`
  (coluna) fica nulo.
- `dado` segue o formato do robô do PNCP (`objeto`, `orgao`, `uf`, `municipio`, `publicacao`,
  `encerramento`, `modalidadeNome`, `link`...) mais `fonte: "Portal do órgão, fora do PNCP"`, que o painel
  mostra como selo, com o rótulo "Abertura" e o botão "Ver edital completo (...)".
- Onde aparece: "Encontrar licitações" e as edições do boletim no painel (leem `oportunidades_abertas`), e o
  boletim por e-mail, os jornais e o aviso no celular (`scripts/boletim_editais.py`, `somar_fontes_fora_pncp`,
  pega as chaves `fonte:*` publicadas nos últimos 7 dias nas UFs dos clientes, paginando por chave de 1.000 em
  1.000; falha só registra no log e o boletim do PNCP segue).
- Duplicata: se o mesmo órgão (CNPJ) publicar o processo no PNCP (mesma família de modalidade, número e
  ano), a linha da fonte sai e fica só a do PNCP.
- Encerrado: processo cuja publicação mais nova é resultado (homologação, resultado, recurso...) sai da
  tabela. Retenção: `RETENCAO_DIAS` (120) pela data de publicação, só das linhas da fonte.
- Não precisa de SQL novo: a tabela já existe (`supabase/schema_oportunidades.sql`).

## Contrato do adaptador

Um módulo CommonJS em `scripts/fontes/<id>.js` que exporta:

| Nome | O que é |
|---|---|
| `FONTE` | `{ id, nome, portal, paginaOficial }`. `id` curto e estável (vira parte da chave). `portal` aparece no selo "Portal: ..." do cartão. |
| `ORGAO` | `{ nome, cnpj, uf, municipio }` quando a fonte é de um órgão só. `cnpj` (só dígitos) liga a deduplicação contra o PNCP. Fonte com vários órgãos (diário oficial, portal agregador) põe o órgão em cada item e deixa `ORGAO` sem `cnpj`. |
| `listar(ctx)` | `Promise<Item[]>`. Lê a listagem do portal desde `ctx.desdeIso` (AAAA-MM-DD), agrupa por processo e devolve itens normalizados. Lança erro com mensagem clara se a estrutura do portal mudou: o robô marca a fonte como falha e a rodada fica vermelha. |
| `detalhe(item, ctx)` | `Promise<Item>`. Completa o item (data da sessão, modalidade exata) lendo o aviso. Pode falhar: o robô segue com o item da listagem. Não muda `idExterno` nem `versao`. |
| `anexos(item)` | `Array<{ nome, url, publicadoEm }>`. Documentos públicos do processo. |

`ctx` = `{ cliente, textoDoPdf, desdeIso, tempoRestanteMs, maxPaginas }`:

- `cliente` (de `comum.criarCliente`): `texto(url)`, `json(url)`, `bytes(url)` (até 15 MB) e
  `postForm(url, campos, headers)`. Um pedido por vez, pelo menos 1 s entre pedidos, cookie de sessão
  guardado, nova tentativa com espera em 5xx/429/rede, User-Agent `LicitaPlenaBot/1.0` (sem dado pessoal).
  O adaptador nunca chama `fetch` direto.
- `textoDoPdf(bytes)`: texto do PDF, ou `""` se for imagem escaneada ou não abrir.
- `tempoRestanteMs()`: pare de paginar abaixo de ~20 s.

### Item normalizado

| Campo | Obrigatório | Observação |
|---|---|---|
| `idExterno` | sim | Estável por processo (`PP-014/2026`). Sem número no portal: `PUB-<id da publicação>`. |
| `aberto` | sim | `false` quando a publicação mais nova é resultado/encerramento. |
| `objeto` | sim | Sem o prefixo do número do processo. |
| `publicacao` | sim | `AAAA-MM-DDTHH:MM:SS`, hora de Brasília (mesmo formato do PNCP). É o que o boletim usa para "novidade". |
| `orgao` | sim | `{ nome, cnpj, uf, municipio }`. |
| `encerramento` | não | Data da sessão ou fim do prazo de proposta, mesmo formato. Portal sem hora: só `AAAA-MM-DD` (painel e boletim valem até o fim do dia; não inventar `00:00`). `null` se o portal não informa. |
| `modalidade`, `processo`, `numero`, `ano`, `srp` | não | `numero` + `ano` + `modalidade` ligam a deduplicação. |
| `linkOficial` | sim | Página pública do processo/modalidade no portal (vira "Acessar local da disputa"). |
| `linkEdital` | não | Documento do aviso/edital (vira "Ver edital completo"). Só http(s) do próprio portal. |
| `versao` | sim | Muda quando sai publicação nova do processo (ex.: id da publicação mais recente). Controla a releitura do `detalhe`. |
| `anexos` | não | Ver `anexos(item)`. |
| `pdfSemTexto` | não | `true` quando o aviso é escaneado (sem data legível). |

## Como criar um adaptador novo

1. Conferir `robots.txt` e os termos do site; anotar no cabeçalho do arquivo a data, as URLs e o formato.
2. Salvar a listagem real em `scripts/fixtures/fontes/<id>/` (sem token, cookie, link assinado nem CPF).
3. Escrever `scripts/fontes/<id>.js` com as peças puras exportadas e `scripts/fontes/<id>.test.js` lendo a
   fixture (mais um teste `TESTE_AO_VIVO=1` opcional).
4. Registrar em `ADAPTADORES` no topo do robô (`scripts/coletar_fontes_extras.js` para portal) e na tabela "Adaptadores atuais" acima.
5. Conferir ao vivo sem gravar: `SIMULAR=1 FONTES=<id> node scripts/coletar_fontes_extras.js`.

## Operação

- Portais: `.github/workflows/coletar-fontes-extras.yml` (03:17, 09:17, 15:17 e 20:17 UTC, ~30 min antes do boletim).
  Rodar uma fonte só, à mão: Actions > "Coletar fontes fora do PNCP" > Run workflow > `fontes = aadc`.
- Diários: `coletar-diarios-am.yml` e `coletar-diarios-oficiais.yml` (horários na tabela acima).
- Situação da última rodada: `dados_robo`, chave `fontes_extras_status` (`{ em, fontes: { aadc: { ok, abertas, publicadas, erro, falhasSeguidas, pulada } } }`).
  Com menos de 30 s no orçamento (`LIMITE_MINUTOS`) a fonte não é chamada: fica `pulada: "sem tempo"` com o registro e as
  `falhasSeguidas` da rodada anterior, e roda primeiro na rodada seguinte (rodízio).

## Rodar do Brasil (CAIXA e Correios)

O runner do GitHub Actions (`ubuntu-latest`) fica nos EUA. Dois portais recusam IP de fora do Brasil, com ou sem
cookie, cabeçalho de navegador ou Referer (conferido em 30/11/2026 com check-host.net: mesmo pedido, 200 do nó de
São Paulo e erro dos nós dos EUA, Europa e Ásia):

| Fonte | O que o portal faz fora do Brasil | Mensagem do robô |
|---|---|---|
| `caixa_imoveis` | 403 no firewall (Azion + ShieldSquare) já no CSV público | `CAIXA: bloqueado fora do Brasil (...) — HTTP 403 em ...` |
| `correios` | 302 para outra página no lugar da lista (F5) | `Correios: bloqueado fora do Brasil (...) — HTTP 302 em ...` |
| `diario-dom-manaus` (coletar_diarios_am.js) | conexão derrubada ("fetch failed") em todas as rodadas do Actions desde 30/11; do Brasil, 200 (03/12/2026) | `[diario-dom-manaus] ERRO: fetch failed` |
| `SEINFRA-CE` (coletar_bases_oficiais.js) | 403 fora do Brasil (check-host.net 22/12/2026); o runner recebe a conexão derrubada | `SEINFRA-CE: indisponivel (...): fetch failed (...) em https://www.ce.gov.br/...` |
| `tce_rn` (pulado desde 26/12/2026) | conexão esgotada em ~10 s nas 2 primeiras rodadas do Actions (26/12/2026); do Brasil, as 6 listas respondem; check-host.net: 200 de EUA (Los Angeles) e Alemanha, tempo esgotado na Holanda | `TCE-RN: o servidor do tribunal não respondeu ao robô (...). De IP no Brasil responde normal: provável bloqueio de IP de datacenter...` |
| `CAIXA-SINAPI` (vigia_normas_obra.js) | 403 na página do SINAPI, mesmo firewall da CAIXA | `CAIXA-SINAPI (...): CAIXA: HTTP 403 na página do SINAPI` |

O workflow pula essas fontes (`FONTES_PULAR` em coletar-fontes-extras.yml, `DIARIOS_PULAR` em coletar-diarios-am.yml,
`BASES_PULAR` em bases-oficiais.yml, `VIGIA_PULAR` em vigia-normas-obra.yml) até
existir um runner no Brasil; aí basta tirar o nome da lista.

Não há caminho legítimo de contornar isso de fora (não usamos proxy de terceiros nem forjamos IP). Enquanto essas
duas fontes rodarem no Actions hospedado, a rodada fica vermelha com essa mensagem; o resto grava normalmente.
Para coletá-las, rodar o robô de uma máquina com IP brasileiro. Opções, da mais simples à mais cara:

1. **Runner próprio do GitHub numa VPS no Brasil** (recomendado): VPS pequena em São Paulo (Magalu Cloud, Locaweb,
   Hostinger BR, Oracle Cloud São Paulo no nível gratuito, AWS Lightsail `sa-east-1`), com o GitHub Actions runner
   instalado e o rótulo `brasil`. Um job separado no `coletar-fontes-extras.yml` com `runs-on: [self-hosted, brasil]`
   e `FONTES: caixa_imoveis,correios`; o job atual segue no `ubuntu-latest` sem essas duas. Os segredos continuam no
   GitHub. Atenção: IP de datacenter brasileiro passou no teste (nó de São Paulo do check-host), mas conferir da VPS
   antes de ligar.
2. **Cron na própria VPS** (`node scripts/coletar_fontes_extras.js` com `FONTES` e `SUPABASE_SERVICE_ROLE_KEY` no
   ambiente), sem passar pelo Actions; perde o aviso por e-mail e o batimento da "Saúde do sistema".

Cloudflare Workers e Netlify Functions não resolvem: saem por IPs de borda sem garantia de país.

`itaipu` não é bloqueio de país (o Mural abre dos EUA). Na 1ª rodada o webservice devolveu HTML no lugar do JSON;
o adaptador agora abre o Mural antes (cookies de idioma e sessão, como o navegador) e pede JSON como o jQuery da
página. Se voltar a falhar, a mensagem traz o título da página recebida ("Erro" = exceção no portal).

## Portais avaliados e ainda fora (03/12/2026)

| Portal | Situação | Motivo / próximo passo |
|---|---|---|
| BEC-SP pregão (`bec_pregao_UI/OC/pesquisa_publica.aspx`) | fora | a pesquisa pública exige captcha: não coletar |
| BEC-SP dispensa (`BEC_Dispensa_UI/ui/BEC_DL_Pesquisa.aspx`) | fora (26/12/2026) | testado: GET + postback da pesquisa (sem captcha, ~850 KB de `__VIEWSTATE` por pedido, atrás do Incapsula) com "Dispensa em Andamento" devolve 1 oferta de compra, de 29/06/2023, presa em "Prorrogada". A home confirma: "Dispensa Licitação Materiais: 1 oferta de compra". Os órgãos estaduais de SP fazem a dispensa da Lei 14.133 no Compras.gov.br (Dispensa Eletrônica federal, ex.: Aviso 146/2026 da SEMIL), que publica no PNCP. Nada aberto para coletar |
| BEC-SP convite (`becsp/aspx/DetalheOCItens.aspx?detalhe=7`) | fora (26/12/2026) | modalidade extinta pela Lei 14.133; a lista "em negociação" (74 ofertas) traz só ofertas antigas (ex.: 090149000012022OC00096, de 2022, em "Homologação") |
| BEC-SP pregão, lista "Negociações em andamento" (`DetalheOCItens.aspx?detalhe=1`) | fora | sem captcha, mas é uma lista por item (28 mil itens, 9,6 mil ofertas): 1 pedido por item para chegar às ofertas; o pregão está fora do escopo (a pesquisa por oferta tem captcha) e o pregão estadual da Lei 14.133 vai ao PNCP |
| Licitações-e (BB) | fora | 26/12/2026: a pesquisa pública do site novo (`licitacoes-e2.bb.com.br`, `pesquisar-processo-publico`) exige Cloudflare Turnstile (captcha) antes de cada busca. Não burlamos captcha; só parceria ou API |
| Caixas Escolares MG (SEE-MG) | fora | 26/12/2026: desde 13/02/2026 toda compra das caixas escolares é feita só no SGD (`caixaescolar.educacao.mg.gov.br`, comunicado da SEE-MG aos fornecedores), que exige login de fornecedor com cadastro aprovado pela Regional; todas as rotas do SGD ficam atrás do login. As páginas "Licitações" das SREs (`sre<cidade>.educacao.mg.gov.br`, WordPress, robots.txt libera) estão vazias (REST `aq-contratacoes` = 0 em 7 SREs). Obras e chamada pública seguem fora do SGD, sem lista central. Só com conta de fornecedor do cliente, o que não fazemos |
| PE Integrado (`peintegrado.pe.gov.br`) | fora | 26/12/2026: robots.txt 404 e a lista "Licitações em andamento" responde sem captcha (`LicitacoesEmAndamento.aspx/PesquisarLicitacoesEmAndamento`, POST JSON, 166 processos). Mas são órgãos do Estado de PE pela Lei 14.133, que publicam no PNCP (conferido: EMPETUR edital 2079/2026 está no PNCP), e a lista não tem CNPJ para deduplicar: ligar só duplicaria o PNCP |
| Licitanet (`licitanet.com.br`) | fora | 26/12/2026: HTTP 403 (AWS WAF) para qualquer cliente que não seja navegador, inclusive no robots.txt e de IP no Brasil. Não forjamos navegador |
| Compras MG | fora | o robots.txt proíbe tudo |
| E-Compras AM (`e-compras.am.gov.br`, pregões do Governo do AM) | fora | conferido em 26/12/2026: o robots.txt diz `User-Agent: *` / `Disallow: /`. Não coletar; as concorrências presenciais do Estado entram pelo `csc_am` |
| Compras Manaus (`compras.manaus.am.gov.br`, Prefeitura de Manaus) | fora (precisa de runner no Brasil) | conferido em 26/12/2026: sem robots.txt (404), sem login nem captcha, mas a conexão TCP cai em 12 nós do check-host.net fora do Brasil (EUA, Europa, Ásia) e responde 200 do nó de São Paulo: mesmo geobloqueio do DOM Manaus. Não ligado. Para quando houver runner no Brasil: a página inicial `/publico/` traz a tabela "Prazo de inscrição" com os processos em inscrição (8 em 26/12, ex.: PE 119/2026 até 28/12/2026 08:45, CC 018/2026 até 01/02/2027 08:15) e `item_em_andamento.asp?id=N` tem unidade promotora, período de inscrição, abertura, status e o PDF do edital (página em ISO-8859-1). Metade já está no PNCP com o CNPJ da secretaria (SEMSA 04461836000144, FMS 07583812000156), não da "CASA CIVIL" que o portal mostra: deduplicar por família + número + ano contra órgãos municipais de Manaus no PNCP, não pelo `ORGAO.cnpj` |

Diários municipais (`coletar_diarios_municipais.js` + AAM + DOM/SC), conferido em 26/12/2026: 18 UFs com diário
ativo — AL, AM, CE, GO, MA, MG, MT, PA, PB, PE, PR, RJ, RN, RO, RR, RS, SC, SP. MT e MA entraram em 26/12
(`diario_amm_mt.js`: robots.txt só com o preâmbulo "content signals" da Cloudflare, sem sinal nem Disallow;
`diario_famem.js`: robots.txt 404). Em diariomunicipal.com.br, amm-mt, appm (PI), ms (MS), sergipe (SE), bahia e
amurc (BA) e amunes (ES) seguem sem matéria em 12/2026. UFs que continuam fora, e por quê:

| UF | Fonte achada | Por que fica fora |
|---|---|---|
| MS | `diariooficialms.com.br/assomasul` (robots.txt libera tudo) | A lista pública só traz título e data; o texto da matéria só baixa com reCAPTCHA. Não burlamos captcha |
| PI | `diariooficialdasprefeituras.org/piaui` (robots.txt sem regra) | Lista por edição e categoria funciona, mas o texto só existe em PDF da página da edição, quase sempre escaneado: o OCR sai ilegível e mistura publicações vizinhas. Ligar exige OCR próprio |
| ES | `ioes.dio.es.gov.br/dom` (DOM-AMUNES, robots.txt 404) | Busca por JavaScript (a URL direta responde 500) e edição só em PDF inteiro; dá para fazer como o DOM Manaus (`segmentarPaginas`), 1 a 2 dias |
| BA | nenhuma | Sem diário único das associações (UPB não publica diário); cada município usa um fornecedor. Coberto só pelo Querido Diário |
| SE, TO, AC, AP | nenhuma | Sites das associações (FAMES, ATM, AMAC, AMAP) sem diário próprio; municípios publicam em diários individuais ou no do Estado |


## Sistema S: cobertura por UF (27/12/2026)

Sebrae entra em todas as UFs (`sebrae.js`), SENAR em todas (`senar.js` + `senar_am.js`), SEST SENAT pelo E-Compras
(`sest_senat.js`, pulado no GitHub). SESI/SENAI (federação da indústria de cada UF):

| UF | Portal | Sistema | Situação | Teste ao vivo (27/12/2026) |
|---|---|---|---|---|
| AM | `licitacoes.fieam.com.br` | API Django própria | ligada (`fieam`) | 39 processos em andamento, 0 com sessão futura |
| PI | `licitacao.fiepi.com.br` | mesma API da FIEAM (data em dd/mm/aaaa) | ligada (`fiepi`, 27/12) | 150 lidos (5 páginas), último com sessão em 23/12; 0 com sessão futura hoje. A lista "Aberto/Em execução" também traz chamamentos antigos: a data da sessão vencida tira do painel |
| MG, RJ, SC, BA, CE, MS | portais Paradigma WBC | Paradigma WBC | ligadas | (30/11) |
| ES | `portaldecompras.findes.org.br` | Paradigma WBC | ligada (`findes`, 27/12) | 31 publicados na janela, 6 abertos (ex.: CH 004/2027 SESI-ES, sessão 11/01/2027) |
| RJ (SENAI CETIQT, unidade nacional) | `compras.cetiqt.senai.br` | Paradigma WBC; robots.txt só proíbe `/WBCPublic/` | ligada (`cetiqt`, 27/12) | 50 no mural, 1 publicado na janela, 0 aberto hoje |
| RS | `compras.sistemafiergs.org.br` | Paradigma WBC | em espera | HTTP 403 com desafio JavaScript (anti-robô) no mural. Não forjamos navegador |
| PR | `portaldecompras.sistemafiep.org.br` | Paradigma WBC | em espera | mesmo 403 com desafio JavaScript |
| SP | Portal do Fornecedor SESI-SP/SENAI-SP | SAP SRM | em espera | proposta e lista de processos ficam no portal com pré-cadastro (login) de fornecedor. Os processos de SESI-SP e SENAI-SP com edital no PNCP já chegam pelo robô do PNCP (5 abertos em 27/12: SENAI-SP 3, SESI-SP 2) |
| AP | "Cotações e Compras" do SESI/SENAI-AP | portal próprio | em espera | exige login de fornecedor |
| AL | e-compras (cotações) FIEA | portal próprio | em espera | cotação eletrônica só com cadastro de fornecedor |
| GO | `fieg.com.br/.../licitacao` | site próprio | a avaliar | sem lista estruturada achada; manual do fornecedor fala em pré-cadastro |
| PA | site da FIEPA (`fiepa.org.br`) | site próprio | a avaliar | editais da COCEL em PDF no site, sem lista estruturada achada |
| MT, PE, PB, RN, MA, SE, TO, RO, RR, AC, DF | — | — | a avaliar | portal de compras não achado em 27/12 (busca e `compras.`/`portaldecompras.` nos domínios das federações sem resposta; `compras.fier.org.br` dá 404) |

SESC e SENAC (comércio): não há portal comum. Vários regionais fazem pregão no Compras.gov.br e publicam no PNCP,
que o robô do PNCP já lê. Busca no PNCP em 27/12/2026 ("recebendo proposta"): SESC em AM (7), PE (7), DF (4), MG (4),
CE e RN; SENAC em DF (3), AM (2), AP, ES, MS e PE. Fora do PNCP, ligados: `senac_am`. Ficam fora: SENAC-SP e SESC-SP
(robots.txt da nuvem Paradigma proíbe tudo, ver o cabeçalho de `paradigma_wbc.js`). Os demais regionais publicam
editais em PDF no site de cada um (WordPress/Liferay, ex.: `sescdf.com.br`, `sescrn.com.br/licitacoes`,
`licitacao.sc.senac.br`), sem API: a avaliar um a um, depois de medir o que já chega pelo PNCP.

## Tribunais de Contas avaliados e não ligados — PR, RS, SP, PE, MT, MS, PB (26/12/2026)

Testado do Brasil com o User-Agent do robô, um pedido por vez. Nenhum dos sete tem hoje uma lista aberta de editais
**em aberto** que caiba no robô de portais sem burlar nada; por isso nenhum adaptador foi ligado.

| TC | O que existe (testado) | Por que não ligou |
|---|---|---|
| TCE-PR | Dados abertos do Mural de Licitações: `servicos.tce.pr.gov.br/servicos/arquivos/dadosabertos/MuralDeLicitacoes/2026_mural_de_licitacoes_base_de_dados.csv` (CSV `;`, UTF-8, atualizado todo dia, com CNPJ do órgão e data de abertura). `pncp.tce.pr.gov.br/ConsultaPublicaEditais/List` é só a compra do próprio TCE-PR (já no PNCP); a consulta municipal `ConsultarProcessoCompraWeb.aspx` deu 503. | CSV de 19 MB baixado a ~120 KB/s (2,5 min; não cabe no tempo de 25 s por pedido nem no teto de 3 min por fonte) para 14 processos com abertura de hoje em diante entre 32.985 linhas, 11 deles credenciamentos por inexigibilidade. Desde a Lei 14.133 os municípios publicam no PNCP e o Mural esvaziou. Sem ordem por data de registro, `Range` no fim do arquivo não resolve. |
| TCE-RS (LicitaCon) | `dados.tce.rs.gov.br/dados/licitacon/licitacao/ano/2026.csv.zip` (atualizado todo dia; robots.txt pede `Crawl-Delay: 10` e proíbe `/api/`). O LicitaCon Cidadão fica em `portal.tce.rs.gov.br/aplicprod/`, que o robots.txt proíbe. | O ZIP tem 305 MB; só o `licitacao.csv` dentro dele são 26,6 MB comprimidos (lidos por `Range` a partir do diretório central do ZIP), e o download não terminou em 5 min. Os conjuntos por órgão são ~1.340 (um pedido a cada 10 s). |
| TCE-SP | `transparencia.tce.sp.gov.br/apis`: só despesas, receitas e municípios (exercícios até 2019). | Sem licitações nos dados abertos; o Audesp é sistema do jurisdicionado. |
| TCE-PE | API de dados abertos documentada (`sistemas.tce.pe.gov.br/DadosAbertos/<metodo>!json` e `sistemas.tcepe.tc.br`). | Todas as URLs, inclusive os exemplos da própria documentação (`UnidadesJurisdicionadas!xml?NATUREZA=prefeitura`, `Exemplo!listar`), devolvem 404 do Brasil. Tome Conta é painel (Qlik/Looker), sem lista. O LICON é envio de dados do jurisdicionado, sendo trocado pelo RemessaTCEPE. Reavaliar se a API voltar. |
| TCE-MT | Radar de Controle Público (`radarlicitacao.tce.mt.gov.br`, `radarobraslicitacoes.tce.mt.gov.br`). | As páginas respondem com o desafio JavaScript anti-robô do F5 (`APM_DO_NOT_TOUCH`): não contornar. Sem portal de dados abertos (`www.tce.mt.gov.br/dados-abertos` 404). |
| TCE-MS | `compras.tce.ms.gov.br` (compras do próprio tribunal), `transparencia.tce.ms.gov.br` (do tribunal) e `portaljurisdicionado.tce.ms.gov.br` (login). | Sem consulta pública de licitações dos municípios. |
| TCE-PB | Dados abertos: `download.tce.pb.gov.br/dados-abertos/dados-consolidados/licitacoes/licitacoes-2026.zip` (3,9 MB, atualizado todo dia). | Só licitações **homologadas** com a proposta vencedora (40.414 linhas, todas com `data_homologacao`): é resultado, não edital aberto. Serve para histórico/preço vencedor, não para o boletim. |

## Tribunais de Contas avaliados (26/12/2026, lote BA/MA/SE/AL/RJ/RN/PA)

| TC | Situação | O que foi testado / motivo |
|---|---|---|
| TCE-SE | ligado (`tce_se`) | Relatório SAGRES `VisualizadorRelatorios/EditaisLicitacoes.aspx`: 1 GET, tabela no HTML, 108 editais com sessão futura; robots.txt libera; responde dos EUA. |
| TCE-RN | bloqueada (IP fora do Brasil): robô pronto, em `FONTES_PULAR` desde 26/12/2026 | API do Licita Fácil (`siaiconsultas.tce.rn.gov.br/api/v1/Anexo38Edital`): sem login; lista sem filtro de data (~8 MB comprimidos por rodada nas 6 modalidades usadas); detalhe com prazo e edital, lido com memória em `dados_robo` (`fontes_tce_rn_editais`). Respondeu dos EUA no check-host.net, mas não do runner do GitHub (ver "Rodar do Brasil"). `apidadosabertos.tce.rn.gov.br` deu 503. |
| TCM-BA | fora | `controle-social/edital-licitacao-municipio/` só responde com reCAPTCHA v3 no formulário: não coletar. Sem API aberta de editais. |
| TCE-BA | fora | Só as licitações do próprio tribunal; municípios são do TCM-BA e o Estado publica no Compras BA. |
| TCE-MA | fora | Mural SACOP (`sacop-mural.apps.tcema.tc.br/api/v1/mural/licitacoes`) é aberto, mas só tem o legado até 2022 (SACOP foi substituído pelo Sinc-Contrata, IN 73/2022): com sessão a partir de hoje só 7 registros, todos homologados e com data digitada errada. `tce-api.apps.tcema.tc.br` deu 503. |
| TCE-AL | fora | `licitacao.tceal.tc.br/consulta.php` lista só as licitações do próprio TCE-AL (já vão ao PNCP); não há mural público dos municípios. |
| TCE-RJ | fora | API `dados.tcerj.tc.br/api/v1/licitacoes` (SIGFIS) é aberta, mas o município informa depois da homologação: as 1.000 de 2026 lidas tinham `DataHomologacao`; não serve para edital aberto. |
| TCM-PA | fora | `www.tcm.pa.gov.br` (Mural de Licitações): 403 do Cloudflare para EUA/Alemanha (check-host.net) e 522 (origem fora do ar) do Brasil em 26/12. Geobloqueado: só com runner no Brasil, e quando o site voltar. |
