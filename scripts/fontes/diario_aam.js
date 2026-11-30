// Adaptador do Diário Oficial dos Municípios do Amazonas (AAM), plataforma SIGPub (Vox Tecnologia).
// Quem roda: scripts/coletar_diarios_am.js. A mesma plataforma serve outras associações (/agm, /ama, /bahia...):
// trocar SLUG cobre outra UF sem código novo.
//
// De onde vêm os dados (conferido em 25/11/2026; robots.txt de diariomunicipal.com.br libera tudo, sem login nem captcha):
//   GET /aam/pesquisar?busca_avancada[titulo]=<termo>&busca_avancada[dataInicio]=AAAA-MM-DD&busca_avancada[dataFim]=...
//       &busca_avancada[pagina]=N  -> HTML com cartões <li class="materia-card"> (25 por página): título, entidade,
//       órgão, data de circulação, edição e código identificador (8 hex).
//       A busca por título casa palavra inteira SEM acento ("licitacao", "pregao"); "licitação" e "preg" voltam vazio.
//       Sem termo nenhum a busca não devolve nada, por isso vários termos (o mesmo cartão vem em mais de um termo).
//   GET /aam/download/materia/<código> -> HTML só da matéria (texto do aviso). Link público: /aam/materia/<código>.
//   GET /aam/download/edicao/<código>  -> PDF assinado da edição inteira (não usado: a matéria em HTML já basta).
const { classificar, textoDoHtml, decodificarEntidades, municipioNoTexto, TIPOS_OPORTUNIDADE } = require("./diario_extracao");
const { limparEspacos } = require("./comum");

const BASE = "https://www.diariomunicipal.com.br";
const TERMOS = ["aviso", "licitacao", "pregao", "dispensa", "inexigibilidade", "chamamento", "concorrencia", "cotacao", "edital", "credenciamento", "homologacao", "adjudicacao", "resultado", "extrato"];
// Associações municipais: só os termos que trazem aviso de abertura (menos pedidos; o site responde 429 por volume).
// Sem os de resultado, homologação publicada no diário não tira o aviso do painel; a retenção (abertura vencida) tira.
const TERMOS_ABERTURA = ["aviso", "pregao", "concorrencia", "dispensa", "cotacao", "credenciamento", "chamamento", "tomada", "leilao", "rdc"];
const POR_PAGINA = 25;
const MAX_PAGINAS_TERMO = 8;

const dataBr = (txt) => {
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(txt || "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const campo = (html, classe) => {
  const m = new RegExp(`class="${classe}"[^>]*>([\\s\\S]*?)</`, "i").exec(html);
  return m ? limparEspacos(decodificarEntidades(m[1].replace(/<[^>]+>/g, " "))) : "";
};

// HTML da busca -> { cartoes, total }.
function lerBusca(html) {
  const total = /de\s*<strong>\s*(\d+)\s*<\/strong>\s*mat/i.exec(html);
  const cartoes = [];
  for (const parte of String(html).split(/<li class="materia-card">/).slice(1)) {
    const codigo = /\/materia\/([0-9A-F]{6,12})"/i.exec(parte);
    const titulo = /class="materia-card__titulo">\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(parte);
    const dds = [...parte.matchAll(/<dd>([\s\S]*?)<\/dd>/gi)].map((m) => limparEspacos(m[1].replace(/<[^>]+>/g, " ")));
    if (!codigo || !titulo) continue;
    cartoes.push({
      codigo: codigo[1].toUpperCase(),
      titulo: limparEspacos(decodificarEntidades(titulo[1].replace(/<[^>]+>/g, " "))),
      entidade: campo(parte, "materia-card__entidade"),
      orgaoInterno: campo(parte, "materia-card__orgao"),
      publicacao: dataBr(dds[0]),
      edicao: dds[1] || null,
    });
  }
  return { cartoes, total: total ? Number(total[1]) : cartoes.length };
}

// "Prefeitura Municipal de Morro Agudo de Goiás" -> "Morro Agudo de Goiás". Fundo, autarquia, consórcio: null.
const MUNICIPIO_ENTIDADE = /^\s*(?:prefeitura(?:\s+municipal)?|munic[ií]pio|c[aâ]mara\s+municipal)\s+d[eoa]s?\s+(.+?)\s*(?:[-–/]\s*[A-Z]{2})?\s*$/i;
const municipioDaEntidade = (entidade) => (MUNICIPIO_ENTIDADE.exec(entidade || "") || [])[1] || null;

// Um adaptador por associação: { slug, uf, nome, id?, rotulo? }. A AAM (padrão do módulo) acha o município pela
// lista do IBGE do AM; as outras UFs, pelo nome da entidade ("Prefeitura Municipal de X").
function criar({ slug, uf, nome, id = `diario-mun-${slug}`, rotulo = `Diário ${slug.toUpperCase()}`, termos = TERMOS }) {
  const SLUG = slug;
  const FONTE = { id, nome, rotulo, portal: nome, paginaOficial: `${BASE}/${SLUG}/`, uf };
  const acharMunicipio = uf === "AM" ? municipioNoTexto : municipioDaEntidade;
  const nomeSemEntidade = uf === "AM" ? "Município do Amazonas" : `Município (${uf})`;

  function urlBusca(termo, desde, ate, pagina) {
    const p = new URLSearchParams({
      "busca_avancada[titulo]": termo, "busca_avancada[dataInicio]": desde, "busca_avancada[dataFim]": ate,
      "busca_avancada[ordenacao]": "recente", "busca_avancada[pagina]": String(pagina),
    });
    return `${BASE}/${SLUG}/pesquisar?${p}`;
  }

  // ctx: { cliente, desde, ate, lidos (Set de códigos já lidos), tempoRestanteMs }.
  async function listar(ctx) {
    const porCodigo = new Map();
    let buscasOk = 0;
    let erroBusca = null;
    termos: for (const termo of termos) {
      for (let pagina = 1; pagina <= MAX_PAGINAS_TERMO; pagina++) {
        if (ctx.tempoRestanteMs() < 60000) break;
        let lido;
        try {
          lido = lerBusca(await ctx.cliente.texto(urlBusca(termo, ctx.desde, ctx.ate, pagina)));
          buscasOk += 1;
        } catch (e) {
          // Uma página que falha (429, queda) perde só o resto deste termo, não a associação inteira.
          erroBusca = e;
          // 429 mesmo depois das esperas: o site pediu para parar; insistir nos outros termos só piora.
          const limite = /^HTTP 429 /.test(e.message);
          console.log(`[${FONTE.id}] Busca "${termo}" página ${pagina} falhou (${e.message}); ${limite ? "para as buscas deste diário" : "segue para o próximo termo"}.`);
          if (limite) break termos;
          break;
        }
        for (const c of lido.cartoes) porCodigo.set(c.codigo, c);
        if (pagina * POR_PAGINA >= lido.total || !lido.cartoes.length) break;
        if (pagina === MAX_PAGINAS_TERMO) console.log(`[${FONTE.id}] Busca "${termo}" tem ${lido.total} cartões; lidos só ${MAX_PAGINAS_TERMO * POR_PAGINA}.`);
      }
    }
    // Nenhuma busca respondeu: é falha do diário, não "dia sem licitação".
    if (!buscasOk && erroBusca) throw erroBusca;
    const publicacoes = [];
    const lidas = [];
    for (const c of porCodigo.values()) {
      const tipo = classificar(c.titulo);
      if (!tipo) continue;
      const base = {
        idExterno: c.codigo, titulo: c.titulo, tipo, publicacao: c.publicacao, edicao: c.edicao, pagina: null,
        orgao: { nome: c.entidade || nomeSemEntidade, municipio: acharMunicipio(c.entidade), uf, esfera: "M", setor: c.orgaoInterno },
        linkOficial: `${BASE}/${SLUG}/materia/${c.codigo}`,
        linkEdicao: `${BASE}/${SLUG}/download/edicao/${c.codigo}`,
        texto: null,
      };
      // Só a oportunidade precisa do texto; resultado/extrato basta o título (fecha o aviso pelo número).
      if (!TIPOS_OPORTUNIDADE.has(tipo) || ctx.lidos.has(c.codigo)) { publicacoes.push({ ...base, jaLida: ctx.lidos.has(c.codigo) }); continue; }
      if (ctx.tempoRestanteMs() < 30000) break;
      try {
        // O rodapé ("Publicado por: <nome do servidor>", código, edição) não é do aviso: fica fora do texto (LGPD e tokens da IA).
        const texto = textoDoHtml(await ctx.cliente.texto(`${BASE}/${SLUG}/download/materia/${c.codigo}`)).split(/\nPublicado por:/)[0];
        publicacoes.push({ ...base, texto });
        lidas.push(c.codigo);
      } catch (e) {
        console.log(`[${FONTE.id}] Matéria ${c.codigo} não abriu (${e.message}); fica para a próxima rodada.`);
      }
    }
    return { publicacoes, lidas };
  }
  return { FONTE, listar, urlBusca };
}

const AAM = criar({ slug: "aam", uf: "AM", id: "diario-aam", nome: "Diário Oficial dos Municípios do Amazonas (AAM)", rotulo: "Diário AAM" });
module.exports = { ...AAM, criar, lerBusca, municipioDaEntidade, TERMOS_ABERTURA };
