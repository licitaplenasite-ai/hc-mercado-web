// E2E da jornada sem ninguém da equipe: cadastro aprovado sozinho -> teste de 14 dias -> primeiro boletim com o PNCP fora
// do ar; e mensagem nova do pregoeiro -> e-mail (sem repetir). O aviso no celular está em e2e-avisos-celular.cjs.
//   node ambiente-teste/e2e-jornada-automatica.cjs   (depois do subir.cjs; não precisa do servidor.cjs)
// Nada sai para fora: o envio de e-mail é trocado por uma captura (robos-sem-envio.py) e a página do chat é a fixture real.
// Não rodar junto com outro e2e: enquanto dura, todo usuário novo do Supabase local vira cliente, como em produção.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const { passo, exigir, seed, chaves, resultados } = require('./e2e.cjs');

const RAIZ = path.resolve(__dirname, '..');
const LINK = 'https://www.portaldecompraspublicas.com.br/processos/RN/Prefeitura-Municipal-de-Fernando-Pedroza-1357/RPE-12-2026-2026-524092';
const EMAIL = 'jornada@teste-licitaplena.example.com', EDITAL = '11222333000181-1-009901/2026';
// Dia útil mais recente (Brasília): sábado e domingo não têm boletim.
const DIA = (() => { const d = new Date(Date.now() - 3 * 3600000); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

function rodar(cmd, args, op = {}) {
  const r = spawnSync(cmd, args, { cwd: RAIZ, encoding: 'utf8', ...op });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || String(r.error)).slice(0, 1200));
  return r.stdout.trim();
}
const psql = (sql) => rodar('docker', ['exec', '-i', 'supabase_db_licitaplena-teste', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qtA'], { input: sql });
const robo = (qual, ...args) => JSON.parse(rodar(process.env.PYTHON || 'python', [path.join(__dirname, 'robos-sem-envio.py'), qual, ...args],
  { env: { ...process.env, PYTHONIOENCODING: 'utf-8', SUPABASE_URL: chaves.API_URL, SUPABASE_SERVICE_ROLE_KEY: chaves.SERVICE_ROLE_KEY } }).split('\n').at(-1));
const limpar = () => psql(`drop trigger if exists jornada_cria_cliente on auth.users;
  delete from public.oportunidades_abertas where chave=${q(EDITAL)};
  delete from public.operacao_processos where url_origem=${q(LINK)};
  update public.dados_robo set dado = dado - ${q(EMAIL)} - ${q('enviado:' + EMAIL)} where chave='editais_vistos';
  delete from public.clientes where email=${q(EMAIL)}; delete from auth.users where email=${q(EMAIL)};`);

// Leitura do chat pelo robô de verdade, no banco local, com a página salva e o relógio do dia dela (30/11, 14h05).
const lerChat = () => rodar(process.execPath, ['-r', './ambiente-teste/redirecionar-fetch.cjs', '-e', `
  const html = require("node:fs").readFileSync("scripts/fixtures/chat_portais/pcp-524092-sessao.html", "utf8");
  require("./scripts/chat_portais").rodar({ vigia: true, agora: () => Date.parse("2026-11-30T14:05:00-03:00"),
    ler: async (u) => { if (u !== ${JSON.stringify(LINK)}) throw new Error("fora do teste"); return html; } })
    .then((c) => console.log(JSON.stringify({ links: c.links, lidos: c.lidos, novas: c.novas, falhas: c.falhas })));`],
{ env: { ...process.env, AMBIENTE_TESTE_REDIRECIONAR: '1' } });

async function main() {
  limpar();
  const antes = psql(`select coalesce(dado->>'aprovacao_automatica','false') from public.dados_robo where chave='config_admin'`);
  psql(fs.readFileSync(path.join(RAIZ, 'supabase/aprovacao_automatica_cadastro.sql'), 'utf8') + `
    update public.dados_robo set dado = dado || '{"aprovacao_automatica": true}' where chave = 'config_admin';
    create trigger jornada_cria_cliente after insert on auth.users for each row execute function public.criar_cliente_no_cadastro();`);
  try {
    await passo('cadastro pelo site entra aprovado e com 14 dias de teste, sem ninguém da equipe', null, async () => {
      const r = await fetch(chaves.API_URL + '/auth/v1/signup', { method: 'POST', headers: { apikey: chaves.ANON_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: crypto.randomBytes(15).toString('base64url') + 'a1!', data: { nome: 'Cliente Jornada', empresa: 'JORNADA LTDA (fictícia)',
          segmento: ['ALIMENTAÇÃO'], estados_interesse: ['RR'], aceite_termos: true, plano_desejado: 'empresa' } }) });
      exigir(r.ok, `signup ${r.status} ${(await r.text()).slice(0, 200)}`);
      const t = psql(`select c.status, c.aprovado_por, a.plano, a.situacao, round(extract(epoch from a.teste_ate - now())/86400)
        from public.clientes c join public.assinaturas a on a.usuario_id=c.id where c.email=${q(EMAIL)}`);
      exigir(t === 'aprovado|automatico|empresa|teste|14', 'conta: ' + t);
      return t;
    });
    await passo('chave de aprovação automática desligada: o cadastro fica pendente', null, async () => {
      const t = psql(`begin; update public.dados_robo set dado = dado || '{"aprovacao_automatica": false}' where chave='config_admin';
        insert into auth.users(id,email) values ('f9100000-0000-4000-8000-000000000001','pendente@teste-licitaplena.example.com');
        select status from public.clientes where id='f9100000-0000-4000-8000-000000000001'; rollback;`);
      exigir(t === 'pendente', 'status: ' + t);
    });
    await passo('primeiro boletim sai com o PNCP fora do ar, pela coleta gravada; a 2ª rodada não repete', null, async () => {
      psql(`insert into public.oportunidades_abertas(chave,numero_controle_pncp,objeto,uf,publicacao,encerramento,dado)
        select ${q(EDITAL)},${q(EDITAL)},'Gêneros alimentícios para merenda escolar','RR',d,d+20,jsonb_build_object('objeto','Gêneros alimentícios para merenda escolar',
          'orgao','PREFEITURA FICTÍCIA','uf','RR','municipio','Boa Vista','publicacao',to_char(d,'YYYY-MM-DD')||'T08:00:00','encerramento',to_char(d+20,'YYYY-MM-DD')||'T09:00:00',
          'numeroControlePNCP',${q(EDITAL)}) from (select ${q(DIA)}::date d) x`);
      const [a, b] = robo('boletim', EMAIL, DIA);
      const edicao = psql(`select e.quantidade, e.numeros[1] from public.boletim_edicoes e join public.clientes c on c.id=e.cliente_id where c.email=${q(EMAIL)}`);
      exigir(a.length === 1 && edicao === '1|' + EDITAL, '1ª rodada: ' + JSON.stringify(a) + ' edição: ' + edicao);
      exigir(b.length === 0, '2ª rodada repetiu: ' + JSON.stringify(b));
      return a[0].assunto;
    });
    await passo('mensagem nova do pregoeiro vira e-mail para quem cadastrou o processo; a 2ª leitura não repete', null, async () => {
      psql(`insert into public.operacao_processos(organizacao_id,empresa_id,numero,objeto,orgao,url_origem,status,data_sessao,criado_por)
        select organizacao_id,empresa_id,'PE 12/2026','Pregão da jornada (fictício)','Prefeitura fictícia',${q(LINK)},'preparacao','2026-11-30 09:00-03',${q(seed.usuarios.gestor.id)}
        from public.operacao_documentos where criado_por=${q(seed.usuarios.gestor.id)} limit 1`);
      const l1 = lerChat();
      exigir(/"lidos":1/.test(l1) && !/"novas":0/.test(l1), 'leitura: ' + l1);
      const [e1] = robo('mudancas', LINK);
      exigir(e1.length === 1 && e1[0].para === seed.usuarios.gestor.email && /pregoeiro/i.test(e1[0].assunto), 'e-mail: ' + JSON.stringify(e1));
      const l2 = lerChat();
      const [e2] = robo('mudancas', LINK);
      exigir(e2.length === 0, 'repetiu: ' + l2 + JSON.stringify(e2));
      return `${l1.split('\n').at(-1)} · ${e1[0].assunto}`;
    });
  } finally {
    limpar();
    psql(`update public.dados_robo set dado = dado || '{"aprovacao_automatica": ${antes === 'true'}}' where chave='config_admin'`);
  }
  const falhas = resultados.filter((r) => !r.ok);
  console.log(falhas.length ? `FALHOU: ${falhas.length} de ${resultados.length}` : `OK: ${resultados.length} de ${resultados.length}`);
  process.exit(falhas.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
