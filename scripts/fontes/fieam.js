// Adaptador do portal de licitações do Sistema FIEAM (SESI, SENAI, IEL e FIEAM no Amazonas), contrato em
// scripts/fontes/README.md. SESI e SENAI compram pelo regulamento próprio e não publicam no PNCP: sem esta fonte
// os processos deles (mobiliário, cadeiras, equipamentos de laboratório...) não chegavam ao painel nem ao boletim.
//
// De onde vêm os dados (conferido em 10/12/2026; sem robots.txt — /robots.txt dá 404; público, sem login nem captcha):
//   GET https://licitacoes.fieam.com.br/api/licitacoes/?status=A&page=N  -> { count, next, results: [licitação] }
//   É o mesmo pedido que a página inicial faz para montar a lista "Em andamento". Cada licitação traz número, ano,
//   entidade(s), modalidade, objeto, data de abertura (dia da sessão) e os documentos (/media/...docx do edital).
//   A sessão é presencial na sede da FIEAM em Manaus; a página oficial é a lista (não há URL própria por processo).
const BASE = "https://licitacoes.fieam.com.br";
const FONTE = { id: "fieam", nome: "SESI/SENAI Amazonas — Portal de Licitações FIEAM", portal: "Portal de Licitações FIEAM", paginaOficial: `${BASE}/` };
const ORGAO = { nome: "Sistema FIEAM (SESI/SENAI/IEL Amazonas)", uf: "AM", municipio: "Manaus" };

// "SESI", "SENAI", "SISTEMA FIEAM" -> nome do órgão que o cliente reconhece.
function nomeDoOrgao(empresas) {
  const nomes = (empresas || []).map((e) => String(e.nome || "").trim()).filter(Boolean);
  return nomes.length ? `${nomes.join("/")} - Amazonas` : ORGAO.nome;
}

const linkDoDocumento = (arquivo) => (arquivo ? new URL(arquivo, BASE).href : null);

function itemDaLicitacao(l) {
  const objeto = String(l.objeto || l.titulo || "").trim();
  const modalidade = String(l.modalidade || "").replace(/^RCA/, "").trim();
  const anexos = (l.documentos || []).filter((d) => d.arquivo).map((d) => ({ nome: d.descricao || d.tipo || "Documento", url: linkDoDocumento(d.arquivo) }));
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
    encerramento: /^\d{4}-\d{2}-\d{2}$/.test(l.data_abertura || "") ? `${l.data_abertura}T00:00:00` : null,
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
    const resp = await cliente.json(`${BASE}/api/licitacoes/?status=A&current=1&page=${pagina}`);
    if (!resp || !Array.isArray(resp.results)) throw new Error("FIEAM: API de licitações sem lista (a estrutura mudou?)");
    itens.push(...resp.results.map(itemDaLicitacao));
    if (!resp.next) break;
  }
  return itens;
}

const detalhe = async (item) => item;
const anexos = (item) => item.anexos || [];

module.exports = { FONTE, ORGAO, listar, detalhe, anexos, itemDaLicitacao, nomeDoOrgao };
