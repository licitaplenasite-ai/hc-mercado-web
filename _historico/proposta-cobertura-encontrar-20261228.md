# Encontrar licitações: auditoria e cobertura de fontes (28/12/2026)

## Situação dos robôs (gh run list, últimos ~300)

- Todos verdes. As falhas são só "cancelled" por concorrência (Varredura de segurança, Chat vigia: rodada nova cancela a anterior, por desenho).
- Uma falha isolada do "Coletar Convenios" (26/12 21:16), as rodadas seguintes passaram. Nada a consertar.

## Fontes que já entram (oportunidades_abertas)

- PNCP (atualizar_dados.js + recuperar UFs), ComprasNet legado, Sistema S AM.
- Portais (coletar_fontes_extras.js): AADC, FAEPI (2), BLL-AM, SEBRAE, SENAC-AM, SENAR e SENAR-AM, SEST SENAT, FIEAM/FIEPI, Paradigma (FIEMG, FIRJAN, FIESC, FIEB, SFIEC, FIEMS, FINDES, CETIQT), Petrobras, Cemig, Itaipu, Banrisul, Correios, TCE-CE, TCE-SE, TCE-RN, CAIXA imóveis, DETRAN-AM, Portal de Compras Públicas, CSC-AM, Contrata+Brasil.
- Diários: AAM, DOE-AM, DOM Manaus, SIGPub (associações), DOM/SC, AMM-MT, FAMEM, DOU, Querido Diário.

## Propostas (não ligadas nesta leva: nenhuma é "simples e legítima" de uma vez)

| Fonte | Por que não foi agora | Próximo passo |
|---|---|---|
| TCE-PI (Licitações Web) e TCM-PA | modelo do tce_ce.js, mas 2 a 3 dias cada; no CE, 19 de 20 abertas já estavam no PNCP | medir a lacuna (amostra de 20 contra o PNCP) antes de construir |
| Caixa Escolar MG | maior falta em MG (amostra ConLicitação); portal de Compras MG proíbe robô no robots.txt | procurar dados abertos da SEE-MG; não raspar o portal |
| BEC-SP dispensa | página ASP.NET pública; pregão tem captcha (não coletar) | adaptador só da dispensa, 1 pedido a cada 10 s |
| BBMNET área pública | robots libera | medir quanto não chega pelo PNCP |
| diariomunicipal.com.br | libera tudo | ver quais UFs não temos pelo SIGPub |
| Licitações-e, Licitanet, Licitar Digital, BNC | JavaScript, 403 ou reCAPTCHA | não forçar; já chegam pelo PNCP |

## Desempenho que fica para decisão

- Encontrar licitações lê `oportunidades_abertas` inteiro das UFs marcadas (sem UF: o Brasil todo, até 20.000 linhas com o `dado` completo) e filtra a palavra no navegador. Com o teto batido, aparece "Muitos resultados" mesmo numa busca com 3 achados.
- Correção certa: função no banco (security definer, unaccent + trigram em `objeto`, como `mercado_buscar`) que já devolve só as linhas da palavra. Precisa de SQL novo no Supabase e de casar plural e sinônimos (casar-termos.js) dos dois lados; não cabe numa correção rápida.
- Busca só por UASG (sem palavra-chave) não existe: o campo palavra-chave é obrigatório. "UASG + número" funciona pelo "Já tenho o número" e pela busca livre.
