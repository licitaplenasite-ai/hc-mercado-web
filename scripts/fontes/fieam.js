// Adaptadores dos portais de licitações do Sistema Indústria feitos no mesmo produto (Django, API JSON pública):
// FIEAM (SESI, SENAI, IEL e FIEAM no Amazonas) e FIEPI (SESI e SENAI no Piauí). Contrato em scripts/fontes/README.md.
// SESI e SENAI compram pelo regulamento próprio e não publicam no PNCP: sem esta fonte os processos deles
// (mobiliário, cadeiras, equipamentos de laboratório...) não chegavam ao painel nem ao boletim.
//
// De onde vêm os dados (FIEAM conferido em 10/12/2026, FIEPI em 27/12/2026; sem robots.txt — /robots.txt dá 404;
// públicos, sem login nem captcha):
//   GET https://<portal>/api/licitacoes/?status=A&page=N  -> { count, next, results: [licitação] }
//   É o mesmo pedido que a página inicial faz para montar a lista "Em andamento". Cada licitação traz número, ano,
//   entidade(s), modalidade, objeto, data de abertura (dia da sessão) e os documentos (/media/...docx do edital).
//   A FIEAM manda a data como "2026-12-17"; a FIEPI como "23/12/2026". A lista "Em andamento" da FIEPI também traz
//   chamamentos antigos ainda "Em execução": a data de abertura vencida tira esses do painel (vigente() do robô).
//   A página oficial é a lista (não há URL própria por processo).

// "2026-12-17" (FIEAM) ou "23/12/2026" (FIEPI) -> "2026-12-17T00:00:00".
function dataDaSessao(txt) {
  const s = String(txt || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00`;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  return br ? `${br[3]}-${br[2]}-${br[1]}T00:00:00` : null;
}

function criarAdaptador(portal) {
  const FONTE = { id: portal.id, nome: portal.nome, portal: `Portal de Licitações ${portal.sigla}`, paginaOficial: `${portal.base}/` };
  const ORGAO = { nome: `Sistema ${portal.sigla} (SESI/SENAI ${portal.estado})`, uf: portal.uf, municipio: portal.municipio };

  // "SESI", "SENAI", "SISTEMA FIEAM" -> nome do órgão que o cliente reconhece.
  function nomeDoOrgao(empresas) {
    const nomes = (empresas || []).map((e) => String(e.nome || "").trim()).filter(Boolean);
    return nomes.length ? `${nomes.join("/")} - ${portal.estado}` : ORGAO.nome;
  }

  function itemDaLicitacao(l) {
    const objeto = String(l.objeto || l.titulo || "").trim();
    const modalidade = String(l.modalidade || "").replace(/^RCA/, "").trim();
    const anexos = (l.documentos || []).filter((d) => d.arquivo).map((d) => ({ nome: d.descricao || d.tipo || "Documento", url: new URL(d.arquivo, portal.base).href }));
    const edital = anexos.find((a) => /edital/i.test(a.nome));
    const numero = l.numero != null ? String(l.numero).padStart(3, "0") : null;
    return {
      idExterno: String(l.id),
      aberto: /andamento|aberto/i.test(l.status || ""),
      objeto,
      modalidade,
      numero,
      ano: l.ano ? Number(l.ano) : null,
      processo: numero && l.ano ? `${modalidade} ${numero}/${l.ano}` : null,
      srp: /registro\s+de\s+pre[cç]o/i.test(objeto),
      publicacao: null,
      encerramento: dataDaSessao(l.data_abertura),
      orgao: { ...ORGAO, nome: nomeDoOrgao(l.empresas), cnpj: null },
      linkOficial: FONTE.paginaOficial,
      linkEdital: edital ? edital.url : null,
      anexos,
      versao: `${l.status}|${l.data_abertura}|${anexos.length}`,
    };
  }

  async function listar({ cliente, maxPaginas = 5 }) {
    const itens = [];
    for (let pagina = 1; pagina <= maxPaginas; pagina++) {
      const resp = await cliente.json(`${portal.base}/api/licitacoes/?status=A&current=1&page=${pagina}`);
      if (!resp || !Array.isArray(resp.results)) throw new Error(`${portal.sigla}: API de licitações sem lista (a estrutura mudou?)`);
      itens.push(...resp.results.map(itemDaLicitacao));
      if (!resp.next) break;
    }
    return itens;
  }

  return { FONTE, ORGAO, listar, detalhe: async (item) => item, anexos: (item) => item.anexos || [], itemDaLicitacao, nomeDoOrgao };
}

const fieam = criarAdaptador({ id: "fieam", sigla: "FIEAM", nome: "SESI/SENAI Amazonas — Portal de Licitações FIEAM", estado: "Amazonas", uf: "AM", municipio: "Manaus", base: "https://licitacoes.fieam.com.br" });
const fiepi = criarAdaptador({ id: "fiepi", sigla: "FIEPI", nome: "SESI/SENAI Piauí — Portal de Licitações FIEPI", estado: "Piauí", uf: "PI", municipio: "Teresina", base: "https://licitacao.fiepi.com.br" });

module.exports = { ...fieam, fiepi, criarAdaptador, dataDaSessao };
