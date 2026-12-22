'use strict';
// Todas as páginas com menu lateral precisam trazer os mesmos itens, na mesma ordem (Prospecção, Orçamento de obra, Hoje,
// Processos, Extensão e Consultoria incluídos; Calendário e Licitação anterior viraram atalhos de hash, fora do menu).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const paginas = ['painel', 'sistema', 'operacao', 'processos', 'prospeccao', 'bdi', 'sinapi', 'quadros', 'mao-de-obra', 'orcamento-obra', 'orgao', 'propostas'];

for (const p of paginas) {
  test(`menu lateral de ${p}.html tem Prospecção e Orçamento de obra (sem SINAPI, BDI e Mão de obra)`, () => {
    const html = fs.readFileSync(`${p}.html`, 'utf8');
    const nav = html.match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
    assert.match(nav, /<a href="prospeccao\.html"[^>]*>[\s\S]*?Prospecção/);
    // 23/11 (dono): SINAPI, BDI e Mão de obra saem do menu lateral e ficam dentro da tela do Orçamento de obra (obra-abas.css).
    assert.match(nav, /<a href="orcamento-obra\.html"[^>]*>[\s\S]*?ph-toolbox[\s\S]*?Orçamento de obra/);
    assert.doesNotMatch(nav, /nav-sub|href="(sinapi|bdi|mao-de-obra)\.html"/, 'SINAPI, BDI e Mão de obra fora do menu lateral');
    assert.ok(nav.indexOf('Inteligência de Mercado') < nav.indexOf('Prospecção'), 'Prospecção logo após Inteligência de Mercado');
    // Consultoria abre o site da HC em nova aba: hc.html enquanto LICITAPLENA_HC_SITE estiver vazia (ajuda-ui.js troca o href).
    assert.ok(nav.includes('<a href="hc.html" target="_blank" rel="noopener" data-hc-site title="Consultoria">'), 'Consultoria');
    assert.match(html, /<script src="supabase-config\.js"><\/script>/);
    assert.match(html, /<script src="ajuda-ui\.js"/);
    // As ferramentas de obra (e a própria tela) marcam o Orçamento de obra como item ativo.
    const ativos = { prospeccao: 'prospeccao.html', bdi: 'orcamento-obra.html', sinapi: 'orcamento-obra.html', 'mao-de-obra': 'orcamento-obra.html', 'orcamento-obra': 'orcamento-obra.html' };
    if (ativos[p]) assert.ok(nav.includes(`<a href="${ativos[p]}" class="ativo" aria-current="page"`), `${p}: ${ativos[p]} ativo`);
    else assert.doesNotMatch(nav, /href="(prospeccao|orcamento-obra)\.html" class="ativo"/);
    if (['bdi', 'sinapi', 'mao-de-obra', 'orcamento-obra'].includes(p)) {
      const barra = html.match(/<nav class="abas-obra"[\s\S]*?<\/nav>/)?.[0] || '';
      for (const h of ['sinapi.html', 'bdi.html', 'mao-de-obra.html']) assert.ok(barra.includes(`<a href="${h}"`), `${p}: atalho ${h} na barra do Orçamento de obra`);
      if (p !== 'orcamento-obra') {
        assert.ok(barra.includes('<a href="orcamento-obra.html">Montar meu orçamento</a>') && barra.includes('<a href="orcamento-obra.html#concorrente">Conferir planilha do concorrente</a>'), `${p}: volta ao Orçamento de obra`);
        assert.ok(barra.includes(`<a href="${p}.html" aria-current="page">`), `${p}: ferramenta atual marcada`);
      }
      assert.match(html, /<link rel="stylesheet" href="obra-abas\.css">/);
    }
  });
}

const rotulos = (p) => {
  const nav = fs.readFileSync(`${p}.html`, 'utf8').match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
  return [...nav.matchAll(/<span class="nav-label">([^<]+)<\/span>/g)].map((m) => m[1]).filter((r) => r !== 'Recolher');
};

test('todas as páginas têm o mesmo conjunto e ordem de itens no menu (Dashboard incluído)', () => {
  const referencia = rotulos('sistema');
  for (const item of ['Hoje', 'Dashboard', 'Processos', 'Extensão', 'Orçamento de obra', 'Consultoria']) assert.ok(referencia.includes(item), item);
  // 23/11 (dono): Calendário abria a mesma tela do Boletim; sai do menu (o link antigo painel.html#calendario continua abrindo o Boletim).
  assert.ok(!referencia.includes('Calendário'), 'menu sem Calendário duplicado');
  // 23/11 (dono): Licitação anterior aparecia no menu e dentro da Inteligência de Mercado; fica só como aba de lá.
  assert.ok(!referencia.includes('Licitação anterior'), 'menu sem Licitação anterior duplicada');
  for (const p of paginas) {
    const lista = rotulos(p);
    // Status das Ferramentas é controle interno desde 23/11: fica só na aba Saúde do sistema do admin.
    assert.ok(!lista.some((r) => /^Status/.test(r)), `${p}: menu do cliente sem Status`);
    assert.deepEqual(lista, referencia, p);
  }
});

test('painel leva Hoje, Processos e Extensão para as páginas certas e Calendário/Licitação anterior para atalhos do próprio painel', () => {
  const nav = fs.readFileSync('painel.html', 'utf8').match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
  for (const [href, rotulo] of [['/sistema', 'Hoje'], ['processos.html', 'Processos']]) {
    assert.ok(nav.includes(`<a href="${href}" title="${rotulo}">`), rotulo);
  }
  const html = fs.readFileSync('painel.html', 'utf8');
  assert.match(html, /ATALHOS_DO_HASH = \{ calendario: "boletim", "licitacao-anterior": "diagnostico" \}/);
  assert.match(html, /data-subaba="licitacao-anterior"/);
  assert.match(html, /id="bol-calendario"/);
});

test('cada item do menu tem ícone próprio, e o tema usa lua/sol do sprite', () => {
  for (const p of paginas) {
    const nav = fs.readFileSync(`${p}.html`, 'utf8').match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
    const icones = [...nav.matchAll(/<use href=['"](?:menu-icones\.svg)?#(ph-[a-z-]+)['"]/g)].map((m) => m[1]).filter((i) => i !== 'ph-arrow-square-out');
    assert.equal(new Set(icones).size, icones.length, `${p}: ícone repetido no menu (${icones.join(', ')})`);
  }
  const sprite = fs.readFileSync('menu-icones.svg', 'utf8');
  for (const id of ['ph-squares-four', 'ph-target', 'ph-funnel', 'ph-kanban', 'ph-briefcase', 'ph-moon', 'ph-sun']) assert.match(sprite, new RegExp(`<symbol id="${id}"`), id);
  // Topo igual ao do painel: menu-lateral.js monta empresa/plano/nome e o Sair que encerra a sessão.
  const js = fs.readFileSync('menu-lateral.js', 'utf8');
  assert.match(js, /auth\.signOut\(\)/);
  assert.match(js, /login\.html/);
});

test('ícones novos do menu existem nos dois sprites', () => {
  const sprite = fs.readFileSync('menu-icones.svg', 'utf8');
  const painel = fs.readFileSync('painel.html', 'utf8');
  for (const id of ['ph-calendar', 'ph-clock-counter-clockwise', 'ph-puzzle-piece', 'ph-clipboard-text', 'ph-handshake', 'ph-toolbox', 'ph-bank']) {
    assert.match(sprite, new RegExp(`<symbol id="${id}"`), id);
    assert.match(painel, new RegExp(`<symbol id="${id}"`), id);
  }
});

// 24/11 (dono): a ficha do órgão (orgao.html) não tinha item no menu e o dono não achava o caminho de volta.
test('Órgãos no menu de todas as páginas, logo depois de Analisar concorrente, com o ícone do banco', () => {
  for (const p of paginas) {
    const nav = fs.readFileSync(`${p}.html`, 'utf8').match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
    const lista = rotulos(p);
    assert.equal(lista[lista.indexOf('Analisar concorrente') + 1], 'Órgãos', p);
    const ativo = p === 'orgao' ? ' class="ativo" aria-current="page"' : '';
    const link = nav.match(/<a href="orgao\.html"[\s\S]*?<\/a>/)[0];
    assert.ok(link.startsWith(`<a href="orgao.html"${ativo} title="Órgãos">`), p);
    assert.match(link, /#ph-bank['"]/, `${p}: ícone do banco`);
  }
});

// 24/11 (dono): Extensão abria na mesma aba e o sistema "sumia"; agora abre em nova guia, com o ícone "abre fora".
test('Extensão do menu abre em nova guia em todas as páginas', () => {
  for (const p of paginas) {
    const nav = fs.readFileSync(`${p}.html`, 'utf8').match(/<nav id="menu-principal"[\s\S]*?<\/nav>/)[0];
    const link = nav.match(/<a href="extensao\.html"[\s\S]*?<\/a>/)[0];
    assert.ok(link.startsWith('<a href="extensao.html" target="_blank" rel="noopener" class="nav-externo" title="Extensão (abre em nova guia)" aria-label="Extensão (abre em nova guia)">'), p);
    assert.match(link, /nav-externo-ico[\s\S]*?ph-arrow-square-out/, `${p}: ícone abre fora`);
  }
  assert.match(fs.readFileSync('menu-icones.svg', 'utf8'), /<symbol id="ph-arrow-square-out"/);
});

// 24/11: um espaço faltando em `<symbol id="ph-puzzle-piece"viewBox=` quebrou o XML do sprite e apagou do menu
// todos os ícones dali em diante (Dashboard, Prospecção, Orçamento de obra, Funil, Quadros, Extensão, Consultoria).
test('todo <symbol> dos sprites do menu é bem formado e tem path preenchido', () => {
  const simbolo = /^<symbol id="ph-[a-z-]+" viewBox="0 0 256 256"><path (?:fill-rule="evenodd" )?d="[^"]{10,}"\/><\/symbol>$/;
  const sprite = fs.readFileSync('menu-icones.svg', 'utf8');
  const linhas = sprite.split(/\r?\n/).filter((l) => l.includes('<symbol'));
  assert.ok(linhas.length >= 20);
  for (const l of linhas) assert.match(l, simbolo, l.slice(0, 60));
  assert.doesNotMatch(sprite, /fill="none"|stroke=/, 'menu usa só ícones preenchidos');
  const painel = [...fs.readFileSync('painel.html', 'utf8').matchAll(/<symbol id="ph-[^>]*>[\s\S]*?<\/symbol>/g)].map((m) => m[0]);
  assert.ok(painel.length >= 20);
  for (const s of painel) assert.match(s, /^<symbol id="ph-[a-z-]+" viewBox="[^"]+"><path [^>]*d="[^"]{10,}"/, s.slice(0, 60));
});

test('extensao.html: logado ganha Voltar ao LicitaPlena; visitante mantém Entrar/Testar grátis', () => {
  const html = fs.readFileSync('extensao.html', 'utf8');
  assert.match(html, /<a id="ext-voltar" class="ext-voltar" data-voltar hidden>/);
  assert.match(html, /a\.href = "painel\.html"/);
  assert.match(html, /<p id="ext-rodape-publico"><a href="\/login">Entrar no LicitaPlena<\/a> · <a href="\/cadastro">Testar grátis por 14 dias<\/a><\/p>/);
  assert.match(html, /<p id="ext-rodape-logado" hidden>/);
  assert.match(html, /\/\^sb-\.\+-auth-token\$\//);
});

test('extensao.html baixa o pacote da versão atual do manifesto', () => {
  const { version } = JSON.parse(fs.readFileSync('extensao-leitura/manifest.json', 'utf8'));
  const html = fs.readFileSync('extensao.html', 'utf8');
  assert.ok(html.includes(`<a class="btn-baixar" href="extensao/licitaplena-extensao-${version}.zip" download>Baixar a extensão (versão ${version})</a>`));
  // A página cita a versão em vários lugares (selo, passos, prints): todos têm de bater com o manifesto.
  assert.deepEqual([...new Set(html.match(/\b\d+\.\d+\.\d+\b/g))], [version]);
  assert.doesNotMatch(html, /Receba da equipe/);
  assert.match(fs.readFileSync('_headers', 'utf8'), /\/extensao\/\*\r?\n {2}Content-Type: application\/zip\r?\n {2}Content-Disposition: attachment/);
});
