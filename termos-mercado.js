/* global module */
// Termos de mercado (pedido do dono, 30/11; ampliado no mesmo dia para todos os mercados, ~150 temas): o cliente escreve como pensa ("merenda", "computador") e a tela sugere
// como os órgãos escrevem nos editais ("alimentação escolar", "PNAE", "equipamentos de informática"), com caixas para marcar.
// Regras puras, sem DOM: termos-mercado-ui.js desenha; termos-mercado.test.js testa.
// Cada tema: gatilhos = jeito popular de falar (só para achar o tema); termos = como aparece no objeto do edital.
// A busca procura cada termo como frase exata (painel.html, bateComSegmento), então os termos são trechos que de fato
// aparecem nos objetos. Conferidos contra os objetos de data/*.json com scripts/termos_mercado_ngramas.js.
(function (raiz) {
  "use strict";
  const TEMAS = [
    // --- Alimentação ---
    { tema: "Gêneros alimentícios", gatilhos: ["alimento", "alimentos", "comida", "gênero alimentício", "genero alimenticio", "rancho", "cesta básica", "mercearia", "estivas"],
      termos: ["gêneros alimentícios", "aquisição de gêneros alimentícios", "gêneros alimentícios perecíveis", "gêneros alimentícios não perecíveis", "credenciamento de gêneros alimentícios", "cestas básicas", "estivas", "hortifrutigranjeiros"] },
    { tema: "Alimentação escolar (merenda)", gatilhos: ["merenda", "merenda escolar", "comida de escola", "lanche escolar"],
      termos: ["alimentação escolar", "merenda escolar", "PNAE", "agricultura familiar", "chamada pública agricultura familiar", "gêneros alimentícios", "aquisição de gêneros alimentícios", "hortifrutigranjeiros"] },
    { tema: "Agricultura familiar", gatilhos: ["agricultor", "produtor rural", "pequeno produtor", "cooperativa", "feira"],
      termos: ["agricultura familiar", "chamada pública", "empreendedor familiar rural", "PNAE", "PAA", "alimentação escolar"] },
    { tema: "Hortifrúti", gatilhos: ["hortifruti", "hortifrúti", "verdura", "legume", "fruta", "sacolão", "verduras e legumes"],
      termos: ["hortifrutigranjeiros", "hortifruti", "frutas, verduras e legumes", "gêneros alimentícios perecíveis", "agricultura familiar"] },
    { tema: "Carnes e frios", gatilhos: ["carne", "frango", "açougue", "peixe", "frios", "linguiça"],
      termos: ["carnes", "carne bovina", "carne de frango", "pescado", "frios e embutidos", "gêneros alimentícios perecíveis", "proteína animal"] },
    { tema: "Pães e panificação", gatilhos: ["pão", "padaria", "bolo", "biscoito", "panificadora"],
      termos: ["panificação", "pães", "produtos de panificação", "gêneros alimentícios", "biscoitos"] },
    { tema: "Água mineral e gás de cozinha", gatilhos: ["água", "agua mineral", "galão", "gás de cozinha", "botijão", "glp"],
      termos: ["água mineral", "água mineral em garrafão de 20 litros", "gás liquefeito de petróleo", "GLP", "recarga de gás", "botijão de gás"] },
    { tema: "Refeições e marmitas", gatilhos: ["marmita", "marmitex", "quentinha", "refeição", "restaurante", "almoço", "comida pronta"],
      termos: ["refeições", "fornecimento de refeições", "refeições prontas", "marmitex", "alimentação preparada", "restaurante popular", "alimentação para presos"] },
    { tema: "Coffee break e lanches", gatilhos: ["lanche", "salgado", "coffee", "coffee break", "buffet", "café da manhã"],
      termos: ["coffee break", "lanches", "buffet", "serviço de buffet", "kit lanche", "alimentação para eventos"] },
    { tema: "Café, açúcar e copa", gatilhos: ["café", "açúcar", "copa", "cozinha", "chá"],
      termos: ["café", "café torrado e moído", "açúcar", "material de copa e cozinha", "copa e cozinha", "gêneros alimentícios"] },

    // --- Limpeza e higiene ---
    { tema: "Material de limpeza", gatilhos: ["limpeza", "produto de limpeza", "detergente", "desinfetante", "sabão", "água sanitária", "vassoura", "pano de chão"],
      termos: ["material de limpeza", "produtos de limpeza", "material de limpeza e higienização", "material de higiene e limpeza", "saneantes", "domissanitários", "material de consumo"] },
    { tema: "Serviço de limpeza e conservação", gatilhos: ["faxina", "faxineira", "servente", "limpeza predial", "zeladoria"],
      termos: ["limpeza e conservação", "serviços de limpeza", "limpeza predial", "asseio e conservação", "zeladoria", "dedicação exclusiva de mão de obra"] },
    { tema: "Higiene e descartáveis", gatilhos: ["papel higiênico", "papel toalha", "sabonete", "copo descartável", "descartável", "fralda", "absorvente"],
      termos: ["material de higiene", "higiene pessoal", "descartáveis", "copos descartáveis", "papel higiênico", "papel toalha", "fraldas descartáveis"] },
    { tema: "Coleta de lixo e resíduos", gatilhos: ["lixo", "coleta de lixo", "entulho", "caçamba", "reciclagem", "aterro"],
      termos: ["coleta de resíduos", "resíduos sólidos", "resíduos sólidos urbanos", "resíduos de serviços de saúde", "limpeza urbana", "coleta seletiva", "destinação final"] },
    { tema: "Dedetização", gatilhos: ["dedetização", "dedetizar", "praga", "cupim", "rato", "barata", "desratização"],
      termos: ["dedetização", "desinsetização", "desratização", "controle de pragas", "controle integrado de pragas", "descupinização", "limpeza de caixa d'água"] },
    { tema: "Jardinagem e roçagem", gatilhos: ["jardim", "jardinagem", "grama", "roçada", "capina", "poda"],
      termos: ["jardinagem", "roçagem", "roçada", "capina", "poda de árvores", "manutenção de áreas verdes", "paisagismo"] },
    { tema: "Lavanderia e enxoval", gatilhos: ["lavanderia", "lavar roupa", "lençol", "toalha", "cama mesa e banho"],
      termos: ["lavanderia", "processamento de roupas", "enxoval hospitalar", "rouparia", "cama, mesa e banho", "roupas hospitalares"] },

    // --- Informática e comunicação ---
    { tema: "Computadores e informática", gatilhos: ["computador", "pc", "notebook", "laptop", "informática", "monitor", "tablet", "desktop"],
      termos: ["equipamentos de informática", "computadores", "microcomputadores", "estações de trabalho", "notebooks", "material de informática", "periféricos", "tablets"] },
    { tema: "Impressoras e toner", gatilhos: ["impressora", "toner", "cartucho", "tinta de impressora", "xerox", "copiadora"],
      termos: ["toner", "cartuchos", "suprimentos de informática", "suprimentos de impressão", "outsourcing de impressão", "locação de impressoras", "serviço de impressão", "reprografia"] },
    { tema: "Software e sistemas", gatilhos: ["software", "sistema", "programa", "licença", "aplicativo", "app", "nuvem"],
      termos: ["licenças de software", "licenciamento de software", "sistema de gestão", "sistemas integrados de gestão pública", "locação de software", "solução de tecnologia da informação", "computação em nuvem"] },
    { tema: "Suporte de TI", gatilhos: ["ti", "suporte técnico", "técnico de informática", "help desk", "rede de computador"],
      termos: ["tecnologia da informação", "suporte técnico", "service desk", "manutenção de computadores", "infraestrutura de rede", "cabeamento estruturado", "serviços de TI"] },
    { tema: "Internet e telefonia", gatilhos: ["internet", "wifi", "wi-fi", "telefone", "celular", "chip", "fibra", "link"],
      termos: ["link de internet", "acesso à internet", "telefonia móvel", "telefonia fixa", "serviço móvel pessoal", "fibra óptica", "telecomunicações", "PABX"] },
    { tema: "Câmeras e segurança eletrônica", gatilhos: ["câmera", "camera", "cftv", "monitoramento", "alarme", "catraca", "controle de acesso"],
      termos: ["CFTV", "videomonitoramento", "circuito fechado de televisão", "segurança eletrônica", "monitoramento eletrônico", "controle de acesso", "sistema de alarme"] },

    // --- Obras e engenharia ---
    { tema: "Obras e construção", gatilhos: ["obra", "construção", "construtora", "engenharia", "construir", "edificação"],
      termos: ["obras", "execução de obra", "obras e serviços de engenharia", "construção", "serviços de engenharia", "empreitada", "construção civil"] },
    { tema: "Reforma e manutenção predial", gatilhos: ["reforma", "manutenção predial", "pintura", "pedreiro", "eletricista", "encanador", "conserto de prédio"],
      termos: ["reforma", "manutenção predial", "manutenção preventiva e corretiva", "reforma e ampliação", "conservação predial", "serviços comuns de engenharia", "pintura predial"] },
    { tema: "Pavimentação e estradas", gatilhos: ["asfalto", "pavimentação", "rua", "estrada", "tapa buraco", "calçamento", "bloquete", "paralelepípedo"],
      termos: ["pavimentação", "pavimentação asfáltica", "recapeamento", "operação tapa-buraco", "drenagem", "calçamento", "pavimentação em bloquetes", "estradas vicinais"] },
    { tema: "Saneamento", gatilhos: ["esgoto", "saneamento", "água encanada", "poço", "cisterna"],
      termos: ["saneamento", "esgotamento sanitário", "abastecimento de água", "rede de esgoto", "poço artesiano", "sistema de abastecimento"] },
    { tema: "Material de construção", gatilhos: ["material de construção", "cimento", "areia", "tijolo", "brita", "ferragem", "madeira", "tinta"],
      termos: ["material de construção", "materiais de construção", "material hidráulico", "material de pintura", "tintas", "cimento", "agregados", "ferragens"] },
    { tema: "Material elétrico", gatilhos: ["material elétrico", "fio", "cabo", "tomada", "disjuntor", "lâmpada", "lampada"],
      termos: ["material elétrico", "materiais elétricos", "lâmpadas", "lâmpadas de LED", "cabos elétricos", "material elétrico e hidráulico"] },
    { tema: "Iluminação pública", gatilhos: ["iluminação", "poste", "luminária", "led", "luz da rua"],
      termos: ["iluminação pública", "luminárias de LED", "manutenção da iluminação pública", "parque de iluminação", "eficientização energética", "postes"] },
    { tema: "Energia solar", gatilhos: ["energia solar", "placa solar", "painel solar", "fotovoltaico", "solar"],
      termos: ["energia solar", "sistema fotovoltaico", "usina fotovoltaica", "geração de energia solar", "energia renovável", "eficiência energética"] },
    { tema: "Ar-condicionado", gatilhos: ["ar condicionado", "ar-condicionado", "split", "climatização", "refrigeração"],
      termos: ["ar condicionado", "aparelhos de ar condicionado", "condicionadores de ar", "climatização", "manutenção de ar condicionado", "PMOC", "refrigeração"] },
    { tema: "Elevadores", gatilhos: ["elevador", "plataforma elevatória", "escada rolante"],
      termos: ["elevadores", "manutenção de elevadores", "plataforma elevatória", "acessibilidade"] },

    // --- Saúde ---
    { tema: "Material hospitalar", gatilhos: ["hospital", "hospitalar", "material médico", "seringa", "luva", "gaze", "curativo", "agulha", "posto de saúde"],
      termos: ["material médico-hospitalar", "material hospitalar", "insumos hospitalares", "material médico hospitalar", "correlatos", "material de consumo hospitalar", "material penso"] },
    { tema: "Medicamentos", gatilhos: ["remédio", "remedio", "medicamento", "farmácia", "farmacia", "drogaria"],
      termos: ["medicamentos", "aquisição de medicamentos", "medicamentos da atenção básica", "farmácia básica", "assistência farmacêutica", "medicamentos controlados", "medicamentos excepcionais"] },
    { tema: "Equipamentos médicos", gatilhos: ["equipamento médico", "aparelho hospitalar", "maca", "raio x", "ultrassom", "desfibrilador"],
      termos: ["equipamentos médico-hospitalares", "equipamentos médicos", "equipamentos hospitalares", "mobiliário hospitalar", "manutenção de equipamentos médicos", "engenharia clínica"] },
    { tema: "Odontologia", gatilhos: ["dentista", "odontológico", "odontologico", "dente", "consultório dentário"],
      termos: ["material odontológico", "insumos odontológicos", "equipamentos odontológicos", "próteses dentárias", "saúde bucal"] },
    { tema: "Laboratório e exames", gatilhos: ["laboratório", "exame", "exames", "reagente", "análises clínicas"],
      termos: ["exames laboratoriais", "análises clínicas", "reagentes", "reagentes laboratoriais", "material de laboratório", "comodato de equipamentos", "exames de imagem"] },
    { tema: "Oxigênio e gases medicinais", gatilhos: ["oxigênio", "oxigenio", "gás medicinal", "cilindro", "ar comprimido"],
      termos: ["gases medicinais", "oxigênio medicinal", "locação de cilindros", "oxigênio", "ar comprimido medicinal", "concentrador de oxigênio"] },
    { tema: "Órteses e próteses", gatilhos: ["prótese", "protese", "órtese", "cadeira de rodas", "muleta", "aparelho auditivo"],
      termos: ["órteses, próteses e materiais especiais", "OPME", "órteses e próteses", "cadeiras de rodas", "aparelhos auditivos"] },
    { tema: "Serviços de saúde", gatilhos: ["médico", "plantão", "enfermeiro", "clínica", "consulta", "uti"],
      termos: ["credenciamento de serviços médicos", "serviços médicos", "plantões médicos", "credenciamento de clínicas", "procedimentos médicos", "consultas especializadas"] },

    // --- Veículos e transporte ---
    { tema: "Compra de veículos", gatilhos: ["carro", "veículo", "veiculo", "caminhonete", "picape", "pick up", "ambulância", "moto", "ônibus novo", "van"],
      termos: ["aquisição de veículos", "veículos automotores", "veículo zero quilômetro", "veículo 0km", "ambulância", "veículo tipo pick-up", "micro-ônibus"] },
    { tema: "Aluguel de veículos", gatilhos: ["aluguel de carro", "locação de carro", "alugar carro", "locadora"],
      termos: ["locação de veículos", "locação de veículos com motorista", "locação de veículos sem motorista", "veículos locados", "frota locada"] },
    { tema: "Manutenção de veículos e peças", gatilhos: ["oficina", "mecânica", "mecanico", "peça", "autopeça", "conserto de carro", "revisão"],
      termos: ["manutenção de veículos", "manutenção preventiva e corretiva de veículos", "peças automotivas", "peças e acessórios", "autopeças", "gestão de manutenção de frota", "serviços mecânicos"] },
    { tema: "Pneus", gatilhos: ["pneu", "borracharia", "câmara de ar", "recapagem"],
      termos: ["pneus", "pneus novos", "câmaras de ar", "protetores", "recapagem de pneus", "pneus para veículos"] },
    { tema: "Combustível", gatilhos: ["combustível", "combustivel", "gasolina", "diesel", "álcool", "etanol", "posto", "posto de gasolina"],
      termos: ["combustíveis", "gasolina comum", "óleo diesel", "óleo diesel S10", "etanol", "gerenciamento de abastecimento", "lubrificantes", "cartão combustível"] },
    { tema: "Transporte escolar", gatilhos: ["transporte escolar", "ônibus escolar", "levar aluno", "van escolar"],
      termos: ["transporte escolar", "transporte de alunos", "transporte escolar rural", "locação de veículos para transporte escolar", "rotas do transporte escolar", "PNATE"] },
    { tema: "Fretamento e transporte de pessoas", gatilhos: ["ônibus", "onibus", "fretamento", "viagem", "excursão", "transporte de passageiro"],
      termos: ["fretamento", "transporte de passageiros", "locação de ônibus", "transporte de pacientes", "transporte intermunicipal", "TFD"] },
    { tema: "Máquinas pesadas", gatilhos: ["máquina", "trator", "retroescavadeira", "patrol", "motoniveladora", "caçamba", "escavadeira"],
      termos: ["máquinas pesadas", "locação de máquinas", "retroescavadeira", "motoniveladora", "caminhão caçamba", "trator", "máquinas e equipamentos"] },
    { tema: "Passagens e hospedagem", gatilhos: ["passagem", "hotel", "hospedagem", "agência de viagem", "diária"],
      termos: ["passagens aéreas", "agenciamento de viagens", "hospedagem", "hotelaria", "passagens rodoviárias", "reserva de hotéis"] },

    // --- Escritório, escola e mobiliário ---
    { tema: "Material de expediente", gatilhos: ["escritório", "papelaria", "caneta", "grampeador", "expediente", "material de escritório"],
      termos: ["material de expediente", "material de escritório", "materiais de expediente", "material de consumo", "papelaria", "suprimentos de escritório"] },
    { tema: "Papel", gatilhos: ["papel", "papel a4", "resma", "sulfite", "chamex"],
      termos: ["papel sulfite", "papel A4", "resmas de papel", "papel A4 75g", "material de expediente"] },
    { tema: "Material escolar", gatilhos: ["material escolar", "caderno", "lápis", "mochila", "kit escolar", "escola"],
      termos: ["material escolar", "kits escolares", "kit escolar", "material pedagógico", "material didático-pedagógico", "mochilas escolares"] },
    { tema: "Livros e material didático", gatilhos: ["livro", "apostila", "didático", "sistema de ensino", "plataforma educacional"],
      termos: ["material didático", "livros didáticos", "livros", "sistema de ensino", "apostilas", "acervo bibliográfico", "plataforma educacional"] },
    { tema: "Móveis", gatilhos: ["móvel", "movel", "móveis", "moveis", "cadeira", "mesa", "armário", "estante", "carteira escolar"],
      termos: ["mobiliário", "mobiliário escolar", "mobiliário de escritório", "móveis", "conjunto aluno", "cadeiras", "armários", "mobiliário em geral"] },
    { tema: "Eletrodomésticos", gatilhos: ["geladeira", "fogão", "fogao", "micro-ondas", "microondas", "bebedouro", "freezer", "televisão", "tv", "ventilador"],
      termos: ["eletrodomésticos", "eletroeletrônicos", "refrigerador", "bebedouro", "fogão industrial", "freezer", "televisor", "equipamentos de cozinha industrial"] },
    { tema: "Brinquedos e playground", gatilhos: ["brinquedo", "parquinho", "playground", "pula pula", "educação infantil"],
      termos: ["brinquedos", "brinquedos pedagógicos", "parque infantil", "playground", "material lúdico", "educação infantil"] },
    { tema: "Material esportivo", gatilhos: ["esporte", "bola", "academia", "ginástica", "quadra", "uniforme esportivo"],
      termos: ["material esportivo", "materiais esportivos", "equipamentos esportivos", "academia ao ar livre", "quadra poliesportiva", "artigos esportivos"] },
    { tema: "Instrumentos musicais", gatilhos: ["instrumento", "fanfarra", "banda", "violão", "música"],
      termos: ["instrumentos musicais", "fanfarra", "banda marcial", "equipamentos de som"] },

    // --- Vestuário e proteção ---
    { tema: "Uniformes e fardamento", gatilhos: ["uniforme", "farda", "camiseta", "camisa", "roupa", "jaleco", "calçado", "sapato", "bota"],
      termos: ["uniformes", "fardamento", "uniformes escolares", "confecção de uniformes", "vestuário", "calçados", "jalecos", "camisetas"] },
    { tema: "EPI", gatilhos: ["epi", "equipamento de proteção", "capacete", "luva de proteção", "bota de segurança", "colete", "protetor auricular"],
      termos: ["equipamentos de proteção individual", "EPI", "EPIs", "equipamentos de proteção coletiva", "EPC", "segurança do trabalho", "vestimentas de proteção"] },
    { tema: "Tecidos e cama/mesa/banho", gatilhos: ["tecido", "lençol", "colchão", "travesseiro", "cobertor", "enxoval"],
      termos: ["enxoval", "colchões", "roupa de cama", "tecidos", "cama, mesa e banho", "aviamentos"] },

    // --- Serviços ---
    { tema: "Eventos", gatilhos: ["evento", "festa", "show", "palco", "som", "tenda", "decoração", "formatura", "carnaval", "réveillon"],
      termos: ["eventos", "organização de eventos", "estrutura para eventos", "sonorização", "iluminação cênica", "palco", "tendas", "locação de estrutura"] },
    { tema: "Vigilância e portaria", gatilhos: ["segurança", "vigilante", "vigia", "porteiro", "portaria", "guarda"],
      termos: ["vigilância", "vigilância armada", "vigilância desarmada", "segurança patrimonial", "portaria", "controlador de acesso", "vigia"] },
    { tema: "Mão de obra terceirizada", gatilhos: ["terceirização", "terceirizado", "mão de obra", "recepcionista", "copeira", "motorista", "auxiliar"],
      termos: ["mão de obra", "terceirização", "dedicação exclusiva de mão de obra", "regime de dedicação exclusiva", "postos de trabalho", "recepção", "apoio administrativo"] },
    { tema: "Publicidade e comunicação", gatilhos: ["publicidade", "propaganda", "marketing", "agência", "divulgação", "rádio", "jornal"],
      termos: ["publicidade", "serviços de publicidade", "agência de propaganda", "comunicação institucional", "publicidade legal", "publicações oficiais", "divulgação"] },
    { tema: "Gráfica e impressos", gatilhos: ["gráfica", "grafica", "gráfico", "produtos gráficos", "impresso", "impressão gráfica", "panfleto", "banner", "folder", "cartaz", "adesivo", "comunicação visual"],
      termos: ["serviços gráficos", "material gráfico", "impressos", "confecção de impressos", "banners", "material de divulgação", "comunicação visual"] },
    { tema: "Sinalização", gatilhos: ["placa", "sinalização", "faixa de pedestre", "semáforo", "pintura de rua", "trânsito"],
      termos: ["sinalização viária", "sinalização horizontal", "sinalização vertical", "placas de sinalização", "sinalização semafórica", "comunicação visual"] },
    { tema: "Consultoria e assessoria", gatilhos: ["consultoria", "assessoria", "contabilidade", "advogado", "jurídico", "auditoria", "projeto"],
      termos: ["consultoria", "assessoria", "assessoria e consultoria", "assessoria jurídica", "assessoria contábil", "auditoria", "elaboração de projetos"] },
    { tema: "Cursos e treinamento", gatilhos: ["curso", "treinamento", "capacitação", "palestra", "qualificação"],
      termos: ["capacitação", "treinamento", "cursos", "qualificação profissional", "formação continuada", "palestras"] },
    { tema: "Funerária", gatilhos: ["funeral", "caixão", "urna", "velório", "auxílio funeral"],
      termos: ["serviços funerários", "urnas funerárias", "auxílio funeral", "translado de corpos"] },

    // --- Campo e animais ---
    { tema: "Insumos agrícolas", gatilhos: ["agrícola", "agricola", "semente", "adubo", "fertilizante", "calcário", "muda", "trator agrícola"],
      termos: ["insumos agrícolas", "sementes", "fertilizantes", "calcário", "mudas", "implementos agrícolas", "patrulha mecanizada"] },
    { tema: "Veterinária e ração", gatilhos: ["veterinário", "veterinario", "ração", "racao", "animal", "cachorro", "castração", "canil"],
      termos: ["medicamentos veterinários", "ração", "serviços veterinários", "castração", "zoonoses", "bem-estar animal"] },

    // --- Obras e engenharia (ampliação 30/11: todos os mercados) ---
    { tema: "Instalações elétricas", gatilhos: ["instalação elétrica", "rede elétrica", "subestação", "quadro elétrico", "para-raio", "spda"],
      termos: ["instalações elétricas", "manutenção elétrica", "rede de distribuição de energia", "subestação", "serviços de eletricidade", "SPDA"] },
    { tema: "Drenagem e terraplenagem", gatilhos: ["terraplenagem", "drenagem", "galeria pluvial", "bueiro", "meio-fio", "sarjeta"],
      termos: ["terraplenagem", "drenagem pluvial", "drenagem urbana", "meio-fio e sarjeta", "galerias de águas pluviais", "bueiros"] },
    { tema: "Pontes e contenções", gatilhos: ["ponte", "muro de arrimo", "contenção", "encosta", "passarela"],
      termos: ["construção de ponte", "pontes", "contenção de encostas", "muro de arrimo", "obras de arte especiais", "passarela"] },
    { tema: "Projetos e fiscalização de obras", gatilhos: ["projeto de engenharia", "arquiteto", "engenheiro", "topografia", "sondagem", "georreferenciamento"],
      termos: ["elaboração de projetos", "projetos executivos", "projeto básico", "levantamento topográfico", "fiscalização de obras", "gerenciamento de obras", "georreferenciamento"] },
    { tema: "Prédios públicos (escola, creche, UBS, praça)", gatilhos: ["creche", "escola nova", "ubs", "posto de saúde novo", "praça", "ginásio", "cobertura de quadra"],
      termos: ["construção de creche", "construção de escola", "construção de unidade básica de saúde", "cobertura de quadra", "quadra poliesportiva", "construção de praça", "Proinfância"] },
    { tema: "Habitação", gatilhos: ["casa popular", "habitação", "moradia", "melhoria habitacional", "regularização fundiária"],
      termos: ["unidades habitacionais", "habitação de interesse social", "melhorias habitacionais", "construção de casas populares", "regularização fundiária"] },
    { tema: "Hidráulica e bombas", gatilhos: ["bomba", "bomba de água", "motobomba", "hidráulica", "cano", "tubo", "conexão"],
      termos: ["material hidráulico", "conjunto motobomba", "bombas submersas", "manutenção de bombas", "tubos e conexões"] },
    { tema: "Serralheria e esquadrias", gatilhos: ["serralheria", "vidro", "grade", "portão", "esquadria", "toldo", "estrutura metálica"],
      termos: ["serralheria", "esquadrias", "vidraçaria", "estruturas metálicas", "grades e portões", "toldos"] },
    { tema: "Divisórias, forro e piso", gatilhos: ["divisória", "forro", "gesso", "drywall", "piso", "carpete", "porcelanato"],
      termos: ["divisórias", "forro", "drywall", "piso vinílico", "revestimento cerâmico", "carpete"] },
    { tema: "Prevenção de incêndio", gatilhos: ["extintor", "incêndio", "hidrante", "alarme de incêndio", "brigada", "avcb", "ppci"],
      termos: ["extintores", "recarga de extintores", "prevenção e combate a incêndio", "PPCI", "sistema de combate a incêndio", "brigada de incêndio", "AVCB"] },
    { tema: "Geradores e nobreak", gatilhos: ["gerador", "nobreak", "no-break", "estabilizador", "bateria estacionária"],
      termos: ["grupo gerador", "grupos geradores", "nobreak", "manutenção de geradores", "estabilizadores", "baterias"] },
    { tema: "Limpeza de fossa e desentupimento", gatilhos: ["fossa", "desentupimento", "limpa fossa", "sumidouro", "caixa de gordura"],
      termos: ["limpeza de fossas", "desentupimento", "esgotamento de fossas", "sucção de fossas", "limpeza de caixa de gordura"] },

    { tema: "Telhado e cobertura", gatilhos: ["telhado", "telha", "calha", "goteira", "impermeabilização"],
      termos: ["cobertura", "substituição de telhado", "telhas", "calhas", "impermeabilização"] },
    { tema: "Persianas e cortinas", gatilhos: ["persiana", "cortina", "película", "insulfilm"],
      termos: ["persianas", "cortinas", "películas de controle solar", "cortinas e persianas"] },

    // --- Serviços (ampliação) ---
    { tema: "Banheiro químico", gatilhos: ["banheiro químico", "sanitário químico", "banheiro móvel"],
      termos: ["banheiros químicos", "locação de banheiros químicos", "sanitários químicos", "estrutura para eventos"] },
    { tema: "Rastreamento de frota", gatilhos: ["rastreador", "rastreamento", "gps", "telemetria", "gestão de frota"],
      termos: ["rastreamento veicular", "monitoramento de frota", "telemetria", "gestão de frota", "gerenciamento de frota"] },
    { tema: "Vale-alimentação e benefícios", gatilhos: ["vale alimentação", "vale refeição", "ticket", "cartão alimentação", "vale transporte", "cartão benefício"],
      termos: ["vale-alimentação", "auxílio-alimentação", "cartão alimentação", "vale-refeição", "vale-transporte", "cartão magnético"] },
    { tema: "Seguros", gatilhos: ["seguro", "seguradora", "apólice"],
      termos: ["seguro", "seguro de veículos", "seguro predial", "seguro de vida", "seguro patrimonial", "seguro de frota"] },
    { tema: "Correio, malote e entregas", gatilhos: ["correio", "entrega", "motoboy", "malote", "logística", "armazenagem"],
      termos: ["serviços postais", "malote", "motofrete", "entrega de documentos", "logística", "armazenagem"] },
    { tema: "Frete e mudança", gatilhos: ["mudança", "carregador", "frete", "transporte de carga", "caminhão baú"],
      termos: ["transporte de cargas", "serviços de mudança", "frete", "carga e descarga", "transporte de materiais"] },
    { tema: "Digitalização e arquivo", gatilhos: ["digitalização", "digitalizar", "arquivo", "scanner", "microfilmagem", "gestão de documentos"],
      termos: ["digitalização de documentos", "gestão documental", "guarda de documentos", "organização de arquivos", "gestão eletrônica de documentos"] },
    { tema: "Libras e tradução", gatilhos: ["libras", "intérprete", "tradução", "tradutor", "legenda"],
      termos: ["intérprete de Libras", "tradução", "tradutor e intérprete", "acessibilidade comunicacional", "audiodescrição"] },
    { tema: "Concurso público", gatilhos: ["concurso", "processo seletivo", "banca", "prova"],
      termos: ["concurso público", "processo seletivo", "organização de concurso público", "banca organizadora", "processo seletivo simplificado"] },
    { tema: "Saúde ocupacional", gatilhos: ["exame admissional", "medicina do trabalho", "pcmso", "ppra", "pgr", "ltcat", "segurança do trabalho"],
      termos: ["medicina do trabalho", "saúde ocupacional", "PCMSO", "PGR", "LTCAT", "exames admissionais"] },
    { tema: "Foto, filmagem e audiovisual", gatilhos: ["foto", "fotografia", "filmagem", "vídeo", "transmissão ao vivo", "live"],
      termos: ["filmagem", "produção audiovisual", "cobertura fotográfica", "transmissão ao vivo", "serviços de fotografia"] },
    { tema: "Shows e atrações artísticas", gatilhos: ["cantor", "artista", "atração", "banda musical", "show musical", "dupla"],
      termos: ["apresentação artística", "show musical", "contratação de banda", "atrações artísticas", "inexigibilidade"] },
    { tema: "Lavagem de veículos", gatilhos: ["lava jato", "lavagem de carro", "lavagem", "higienização de carro"],
      termos: ["lavagem de veículos", "higienização de veículos", "lavagem automotiva"] },
    { tema: "Guincho e reboque", gatilhos: ["guincho", "reboque", "socorro mecânico", "remoção de carro"],
      termos: ["guincho", "reboque de veículos", "serviço de guincho", "remoção de veículos", "pátio de veículos"] },
    { tema: "Manutenção de equipamentos", gatilhos: ["conserto", "manutenção de equipamento", "assistência técnica", "reparo"],
      termos: ["manutenção preventiva e corretiva", "assistência técnica", "manutenção de equipamentos", "peças de reposição"] },

    // --- TI (ampliação) ---
    { tema: "Servidores e rede", gatilhos: ["servidor", "storage", "data center", "rack", "switch", "roteador", "firewall", "access point"],
      termos: ["servidores", "storage", "equipamentos de rede", "switches", "firewall", "data center", "solução de backup"] },
    { tema: "Segurança da informação", gatilhos: ["antivírus", "antivirus", "segurança da informação", "certificado digital", "backup", "ataque hacker"],
      termos: ["antivírus", "segurança da informação", "certificado digital", "solução de backup", "proteção de endpoint", "LGPD"] },
    { tema: "Sites e desenvolvimento de sistemas", gatilhos: ["site", "portal", "desenvolvimento de sistema", "aplicativo celular", "transparência", "hospedagem de site"],
      termos: ["desenvolvimento de software", "portal da transparência", "desenvolvimento de sistemas", "hospedagem de site", "fábrica de software", "sítio eletrônico"] },
    { tema: "Ponto eletrônico", gatilhos: ["relógio de ponto", "ponto eletrônico", "biometria", "frequência"],
      termos: ["relógio de ponto", "registro eletrônico de ponto", "controle de frequência", "biometria", "controle de jornada"] },
    { tema: "Tecnologia educacional", gatilhos: ["lousa digital", "projetor", "datashow", "robótica", "laboratório de informática", "chromebook"],
      termos: ["lousa digital", "projetores multimídia", "robótica educacional", "tecnologia educacional", "laboratório de informática", "tablets educacionais"] },
    { tema: "Áudio, vídeo e videoconferência", gatilhos: ["caixa de som", "microfone", "videoconferência", "telão", "painel de led"],
      termos: ["equipamentos de áudio e vídeo", "videoconferência", "sistema de som", "equipamentos audiovisuais", "painel de LED"] },

    // --- Saúde (ampliação) ---
    { tema: "Exames de imagem", gatilhos: ["tomografia", "ressonância", "ultrassonografia", "mamografia", "raio-x", "radiologia"],
      termos: ["exames de imagem", "tomografia computadorizada", "ressonância magnética", "ultrassonografia", "mamografia", "credenciamento de clínicas"] },
    { tema: "Remoção de pacientes", gatilhos: ["remoção de paciente", "uti móvel", "ambulância locada", "transporte de doente"],
      termos: ["remoção de pacientes", "transporte sanitário", "locação de ambulância", "UTI móvel", "transporte de pacientes"] },
    { tema: "Dietas e fórmulas", gatilhos: ["leite", "fórmula infantil", "dieta", "suplemento", "leite especial", "sonda"],
      termos: ["fórmulas infantis", "dietas enterais", "suplementos alimentares", "leites especiais", "nutrição enteral"] },
    { tema: "Insumos para diabetes", gatilhos: ["fita de glicemia", "glicosímetro", "insulina", "diabetes", "lanceta"],
      termos: ["tiras reagentes", "glicosímetros", "insumos para diabéticos", "lancetas", "insulina"] },
    { tema: "Fisioterapia e reabilitação", gatilhos: ["fisioterapia", "fisioterapeuta", "reabilitação", "fonoaudiologia", "terapia ocupacional"],
      termos: ["fisioterapia", "serviços de fisioterapia", "reabilitação", "credenciamento de fisioterapia", "fonoaudiologia"] },
    { tema: "Saúde mental e acolhimento", gatilhos: ["caps", "dependente químico", "comunidade terapêutica", "abrigo", "casa de acolhimento", "idoso"],
      termos: ["comunidade terapêutica", "acolhimento institucional", "instituição de longa permanência", "saúde mental", "serviço de acolhimento"] },

    { tema: "Hemodiálise", gatilhos: ["hemodiálise", "hemodialise", "diálise", "nefrologia", "rim"],
      termos: ["hemodiálise", "terapia renal substitutiva", "serviços de nefrologia"] },
    { tema: "Oftalmologia e óculos", gatilhos: ["óculos", "oculos", "oftalmologista", "catarata", "lente de óculos"],
      termos: ["óculos", "consultas oftalmológicas", "cirurgia de catarata", "lentes corretivas", "mutirão de oftalmologia"] },

    // --- Educação (ampliação) ---
    { tema: "Estágio", gatilhos: ["estágio", "estagiário", "agente de integração", "jovem aprendiz"],
      termos: ["agente de integração", "programa de estágio", "estagiários", "jovem aprendiz"] },

    // --- Segurança pública ---
    { tema: "Armamento e munição", gatilhos: ["arma", "pistola", "munição", "fuzil", "colete balístico", "algema", "taser"],
      termos: ["armamento", "munições", "armas de fogo", "coletes balísticos", "equipamentos de segurança pública", "armas de incapacitação neuromuscular", "algemas"] },
    { tema: "Viaturas", gatilhos: ["viatura", "carro de polícia", "guarda municipal", "viatura policial", "giroflex"],
      termos: ["viaturas", "viaturas policiais", "veículos caracterizados", "caracterização de viaturas", "guarda municipal"] },
    { tema: "Defesa civil e emergência", gatilhos: ["enchente", "defesa civil", "calamidade", "emergência", "desastre", "seca", "carro-pipa"],
      termos: ["defesa civil", "situação de emergência", "calamidade pública", "ajuda humanitária", "assistência humanitária", "carro-pipa"] },

    // --- Veículos (ampliação) ---
    { tema: "Embarcações", gatilhos: ["barco", "lancha", "voadeira", "motor de popa", "embarcação", "balsa", "rabeta"],
      termos: ["embarcações", "lancha", "motor de popa", "voadeira", "transporte fluvial", "embarcação"] },
    { tema: "Caminhões e ônibus", gatilhos: ["caminhão", "caminhao", "compactador", "caminhão pipa", "ônibus zero", "basculante"],
      termos: ["caminhões", "caminhão compactador", "caminhão pipa", "caminhão basculante", "ônibus escolar", "aquisição de ônibus"] },

    // --- Agro (ampliação) ---
    { tema: "Máquinas e implementos agrícolas", gatilhos: ["trator agrícola", "grade aradora", "plantadeira", "implemento", "patrulha agrícola", "colheitadeira"],
      termos: ["máquinas agrícolas", "implementos agrícolas", "trator agrícola", "grade aradora", "patrulha agrícola mecanizada", "plantadeira"] },
    { tema: "Mudas e arborização", gatilhos: ["muda", "árvore", "arborização", "viveiro", "flor", "reflorestamento"],
      termos: ["mudas", "mudas de árvores", "arborização urbana", "mudas frutíferas", "plantas ornamentais", "reflorestamento"] },
    { tema: "Assistência técnica rural", gatilhos: ["ater", "assistência técnica rural", "extensão rural", "agrônomo"],
      termos: ["assistência técnica e extensão rural", "ATER", "extensão rural", "assistência técnica rural"] },
    { tema: "Pesca e piscicultura", gatilhos: ["alevino", "piscicultura", "ração de peixe", "pesca", "tanque de peixe"],
      termos: ["alevinos", "piscicultura", "aquicultura", "ração para peixes", "pescado"] },

    // --- Materiais diversos (ampliação) ---
    { tema: "Utensílios de cozinha", gatilhos: ["panela", "utensílio", "talher", "prato", "caldeirão", "louça"],
      termos: ["utensílios de cozinha", "material de copa e cozinha", "utensílios domésticos", "panelas industriais", "louças"] },
    { tema: "Ferramentas", gatilhos: ["ferramenta", "furadeira", "martelo", "chave de fenda", "roçadeira", "motosserra", "esmerilhadeira"],
      termos: ["ferramentas", "ferramentas manuais", "ferramentas elétricas", "roçadeiras", "motosserras", "equipamentos e ferramentas"] },
    { tema: "Troféus e medalhas", gatilhos: ["troféu", "medalha", "bandeira", "premiação", "placa de homenagem"],
      termos: ["troféus", "medalhas", "bandeiras", "premiações", "placas de homenagem"] },
    { tema: "Brindes e material promocional", gatilhos: ["brinde", "caneca", "sacola", "ecobag", "chaveiro", "camiseta personalizada"],
      termos: ["brindes", "material promocional", "sacolas personalizadas", "camisetas personalizadas", "material de divulgação"] },
    { tema: "Sacos de lixo e embalagens", gatilhos: ["saco de lixo", "saco plástico", "embalagem", "bobina", "lixeira", "contêiner de lixo"],
      termos: ["sacos de lixo", "sacos plásticos", "embalagens", "bobinas plásticas", "lixeiras", "contêineres"] },
    { tema: "Energia elétrica (fornecimento)", gatilhos: ["conta de luz", "energia elétrica", "mercado livre", "fornecimento de energia"],
      termos: ["fornecimento de energia elétrica", "mercado livre de energia", "compensação de energia", "geração distribuída"] },

    // --- Leilão ---
    { tema: "Leilão de bens inservíveis", gatilhos: ["leilão", "leilao", "inservível", "inservivel", "arremate", "bens usados", "alienação"],
      termos: ["leilão", "bens inservíveis", "alienação de bens", "bens móveis inservíveis", "leilão público", "sucatas"] },
    { tema: "Leilão de veículos", gatilhos: ["leilão de carro", "carro de leilão", "veículo apreendido", "veículo removido", "leilão de veículo"],
      termos: ["leilão de veículos", "veículos inservíveis", "veículos apreendidos", "veículos conservados", "sucatas de veículos"] },
    { tema: "Leilão de imóveis", gatilhos: ["leilão de imóvel", "terreno", "lote", "venda de imóvel", "alienação de imóvel"],
      termos: ["leilão de imóveis", "alienação de imóveis", "venda de imóveis", "imóveis", "terrenos"] },
    { tema: "Sucata e recicláveis", gatilhos: ["sucata", "ferro velho", "reciclável", "reciclavel", "material reciclável", "papelão"],
      termos: ["sucata", "sucatas ferrosas", "materiais recicláveis", "alienação de sucata", "resíduos recicláveis"] },
    { tema: "Madeira apreendida", gatilhos: ["madeira apreendida", "tora", "madeira em tora", "produto florestal"],
      termos: ["madeira apreendida", "alienação de madeira", "produtos florestais", "madeira em tora"] },
    { tema: "Leiloeiros", gatilhos: ["leiloeiro", "leiloeira"],
      termos: ["credenciamento de leiloeiros", "leiloeiro oficial", "leiloeiros oficiais", "leilão"] },

    // --- Credenciamento, concessão e locação de imóvel ---
    { tema: "Credenciamento", gatilhos: ["credenciamento", "credenciar", "cadastro de prestador", "chamamento"],
      termos: ["credenciamento", "chamamento público", "credenciamento de pessoas jurídicas", "credenciamento de prestadores de serviço", "edital de credenciamento"] },
    { tema: "Concessão e permissão de uso", gatilhos: ["concessão", "permissão de uso", "lanchonete", "cantina", "quiosque", "box", "espaço público"],
      termos: ["concessão de uso", "permissão de uso", "concessão de espaço público", "exploração de lanchonete", "cessão de uso", "concessão onerosa"] },
    { tema: "Concessão de serviço público", gatilhos: ["transporte coletivo", "ppp", "parceria público-privada", "cemitério", "estacionamento rotativo", "zona azul"],
      termos: ["concessão de serviço público", "parceria público-privada", "PPP", "transporte coletivo", "estacionamento rotativo", "zona azul"] },
    { tema: "Locação de imóvel", gatilhos: ["aluguel", "alugar", "imóvel", "prédio", "sala comercial", "galpão"],
      termos: ["locação de imóvel", "locação de imóveis", "imóvel para funcionamento", "aluguel de imóvel", "chamamento público para locação"] },

    // --- Modalidade e tipo: a busca procura no texto do objeto, onde a modalidade às vezes aparece ---
    { tema: "Pregão", gatilhos: ["pregão", "pregao", "pregão eletrônico", "pregão presencial"],
      termos: ["pregão eletrônico", "pregão presencial", "menor preço", "registro de preços"] },
    { tema: "Dispensa", gatilhos: ["dispensa", "compra direta", "dispensa de licitação", "cotação", "contratação direta"],
      termos: ["dispensa eletrônica", "dispensa de licitação", "contratação direta", "cotação eletrônica", "aviso de dispensa"] },
    { tema: "Chamada pública", gatilhos: ["chamada pública", "chamada publica", "chamamento público"],
      termos: ["chamada pública", "chamamento público", "agricultura familiar", "credenciamento"] },
    { tema: "Concorrência", gatilhos: ["concorrência", "concorrencia", "tomada de preço", "tomada de preços"],
      termos: ["concorrência", "concorrência eletrônica", "tomada de preços", "menor preço global", "técnica e preço"] },
    { tema: "RDC", gatilhos: ["rdc", "regime diferenciado"],
      termos: ["RDC", "regime diferenciado de contratações", "contratação integrada"] },
    { tema: "Inexigibilidade", gatilhos: ["inexigibilidade", "inexigível", "inexigivel", "exclusividade", "fornecedor exclusivo"],
      termos: ["inexigibilidade", "inexigibilidade de licitação", "fornecedor exclusivo", "notória especialização", "credenciamento"] },
    { tema: "Registro de preços (SRP)", gatilhos: ["registro de preço", "ata", "srp", "ata de registro", "arp"],
      termos: ["registro de preços", "ata de registro de preços", "SRP", "sistema de registro de preços", "eventual aquisição", "futura e eventual aquisição"] },
    { tema: "Adesão a ata (carona)", gatilhos: ["carona", "adesão", "adesao", "aderir", "adesão à ata"],
      termos: ["adesão à ata de registro de preços", "adesão", "órgão não participante", "carona", "intenção de registro de preços", "IRP"] },
    { tema: "Exclusivo ME/EPP", gatilhos: ["me epp", "me/epp", "microempresa", "exclusivo me", "pequena empresa", "mei"],
      termos: ["exclusiva para ME/EPP", "exclusivo para microempresas", "cota reservada", "ME/EPP", "tratamento diferenciado"] },
  ];

  // Normaliza para comparar: sem acento, minúsculo, sem pontuação, sem palavras de ligação e cada palavra no singular.
  const LIGACAO = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "as", "os", "para", "em", "com", "na", "no"]);
  function singular(p) {
    if (p.length <= 3) return p;
    if (/[oa]es$/.test(p)) return p.slice(0, -3) + "ao"; // refeições, pães
    if (/eis$/.test(p)) return p.slice(0, -3) + "el"; // papéis, combustíveis, móveis
    if (/ais$/.test(p)) return p.slice(0, -3) + "al"; // materiais, medicinais
    if (/(r|z|s)es$/.test(p)) return p.slice(0, -2); // computadores, luzes, gases
    if (/ns$/.test(p)) return p.slice(0, -2) + "m"; // bens, viagens
    if (/[^su]s$/.test(p)) return p.slice(0, -1); // gêneros, alimentícios
    return p;
  }
  // NFKD como o boletim em Python (_normalizar): "º" e ligaduras viram letra nos dois lados.
  const chave = (v) => String(v ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .split(/[^a-z0-9]+/).filter((p) => p && !LIGACAO.has(p)).map(singular).join(" ");
  // Igualdade no campo: só acento, maiúscula e espaços, como a busca (frase exata). Plural conta: "materiais de
  // construção" e "material de construção" acham editais diferentes, então os dois podem ser marcados.
  const igual = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const dentro = (maior, menor) => ` ${maior} `.includes(` ${menor} `);

  const INDICE = TEMAS.map((t) => [t, [t.tema, ...t.gatilhos, ...t.termos].map(chave).filter(Boolean)]);
  // 3 = igual, 2 = frase inteira dentro (nos dois sentidos), 1 = começo de palavra enquanto digita. Curto (< 3 letras) só igual.
  function pontuar(q, chaves) {
    let melhor = 0;
    for (const k of chaves) {
      if (k === q) return 3;
      if (q.length >= 3 && (dentro(k, q) || (k.length >= 3 && dentro(q, k)))) melhor = 2;
      else if (q.length >= 3 && !melhor && k.split(" ").some((p) => p.startsWith(q))) melhor = 1;
    }
    return melhor;
  }

  const termosDoCampo = (texto) => String(texto || "").split(",").map((s) => s.trim()).filter(Boolean);
  const temNoCampo = (texto, termo) => termosDoCampo(texto).some((t) => igual(t) === igual(termo));

  // Temas que batem com o que está no campo (cada termo entre vírgulas), mais forte primeiro.
  // Devolve [{ tema, termos }]; o que já está no campo volta também, para a tela mostrar marcado e deixar desmarcar.
  function sugerir(texto, maxTemas = 3) {
    const digitados = termosDoCampo(texto).map(chave).filter(Boolean);
    if (!digitados.length) return [];
    const pontos = INDICE.map(([t, chaves], ordem) => ({ t, ordem, p: Math.max(...digitados.map((q) => pontuar(q, chaves))) }))
      .filter((x) => x.p > 0).sort((a, b) => b.p - a.p || a.ordem - b.ordem);
    // Tema achado por frase inteira esconde os achados só por começo de palavra (evita "pa" -> 20 temas).
    const corte = pontos.length && pontos[0].p >= 2 ? 2 : 1;
    // Termo que dois temas têm ("manutenção preventiva e corretiva") aparece uma vez só, no tema mais forte.
    const vistos = new Set();
    return pontos.filter((x) => x.p >= corte).slice(0, maxTemas).map(({ t }) => ({
      tema: t.tema,
      termos: t.termos.filter((termo) => !vistos.has(igual(termo)) && vistos.add(igual(termo))),
    })).filter((t) => t.termos.length);
  }

  // Marca/desmarca um termo no campo (separado por vírgula), sem duplicar e sem mexer no resto.
  function alternarTermo(texto, termo, marcar) {
    const lista = termosDoCampo(texto).filter((t) => igual(t) !== igual(termo));
    if (marcar) lista.push(termo);
    return lista.join(", ");
  }

  // Filtros prontos para quem não sabe por onde começar (aparecem com o campo vazio).
  const EXEMPLOS = [
    { rotulo: "Merenda escolar", termos: ["gêneros alimentícios", "alimentação escolar", "agricultura familiar"] },
    { rotulo: "Credenciamento de alimentos", termos: ["credenciamento de gêneros alimentícios", "chamada pública agricultura familiar"] },
    { rotulo: "Limpeza", termos: ["material de limpeza", "produtos de limpeza", "saneantes"] },
    { rotulo: "Informática", termos: ["equipamentos de informática", "computadores", "notebooks"] },
    { rotulo: "Obras", termos: ["obras e serviços de engenharia", "pavimentação", "reforma"] },
    { rotulo: "Saúde", termos: ["material médico-hospitalar", "medicamentos", "insumos hospitalares"] },
    { rotulo: "Leilão de veículos e sucata", termos: ["leilão de veículos", "bens inservíveis", "sucatas"] },
    { rotulo: "Credenciamento de clínicas", termos: ["credenciamento de clínicas", "credenciamento de serviços médicos", "exames de imagem"] },
    { rotulo: "Carona em ata", termos: ["adesão à ata de registro de preços", "registro de preços"] },
  ];

  const api = { TEMAS, EXEMPLOS, chave, sugerir, alternarTermo, temNoCampo, termosDoCampo };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.TermosMercado = api;
})(typeof window !== "undefined" ? window : globalThis);
