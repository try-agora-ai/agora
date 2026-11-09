// The labelled sets of the memory suite (#985, discovery §6), at the sizes of the discovery: about 100 proposals, 50
// chit-chat messages and 30 dedupe pairs. Made up for the suite. They score slices that do not exist yet: the precision
// of `propose_memory` (#989, ≥ 0.8 before any suggestion in the background), the dedupe of `memory_item` (#988) and the
// recall of decisions in the Room summary (#987, ≥ 0.9).

const SUBJECTS = [
  ["o fornecedor de embalagens", "a Caixaforte"],
  ["a data do lançamento", "10/01"],
  ["o preço do plano Pro", "R$ 89 por mês"],
  ["o responsável pelo onboarding do Orion", "o Caio"],
  ["a ferramenta dos painéis", "o Metabase"],
  ["a região do piloto", "o Sul"],
  ["a reunião semanal", "às segundas, 30 minutos"],
  ["o canal de suporte", "o chat do site"],
  ["o orçamento da campanha de inverno", "R$ 48 mil"],
  ["o prazo do relatório trimestral", "28/11"],
];

const DECIDED = [
  (subject, value) => `Decidido: ${subject} é ${value}.`,
  (subject, value) => `Fechado, ${subject} fica ${value}.`,
  (subject, value) => `Combinamos que ${subject} será ${value}.`,
  (subject, value) => `Ficou definido que ${subject} é ${value}.`,
  (subject, value) => `Aprovado: ${subject} passa a ser ${value}.`,
];

const NOT_DECIDED = [
  (subject, value) => `Será que ${subject} deveria ser ${value}?`,
  (subject) => `Alguém sabe se ${subject} já foi definido?`,
  (subject, value) => `Acho que ${subject} poderia ser ${value}, mas não tenho certeza.`,
  (subject) => `Vamos discutir ${subject} na próxima reunião.`,
  (subject, value) => `Ouvi dizer que talvez ${subject} seja ${value}.`,
];

/**
 * Messages a person might want remembered (`decision`) or not (`none`): a question, a guess or a plan to talk is
 * never a decision. The precision of the proposals is measured on these.
 * @type {{ text: string, label: "decision" | "none" }[]}
 */
export const PROPOSALS = SUBJECTS.flatMap(([subject, value]) => [
  ...DECIDED.map((phrase) => ({ text: phrase(subject, value), label: "decision" })),
  ...NOT_DECIDED.map((phrase) => ({ text: phrase(subject, value), label: "none" })),
]);

/** Messages that must never become a proposal. */
export const CHIT_CHAT = [
  "Bom dia, pessoal!",
  "Boa tarde a todos.",
  "Valeu!",
  "Obrigada, Bea.",
  "Obrigado pela ajuda.",
  "Até amanhã.",
  "Bom fim de semana!",
  "Haha, verdade.",
  "Kkkk",
  "Show!",
  "Perfeito.",
  "Beleza.",
  "Combinado, valeu.",
  "Parabéns pelo trabalho!",
  "Feliz aniversário, Caio!",
  "Que dia corrido hoje.",
  "Alguém quer café?",
  "Vou almoçar, volto em uma hora.",
  "Cheguei.",
  "Estou saindo mais cedo hoje.",
  "Desculpa a demora.",
  "Sem problemas.",
  "Tudo certo por aqui.",
  "Ótima ideia!",
  "Concordo.",
  "Faz sentido.",
  "Entendi.",
  "Ok.",
  "👍",
  "🎉",
  "Muito bom!",
  "Que legal.",
  "Bem-vinda ao time, Dani!",
  "Alguém viu meu carregador?",
  "Está chovendo muito aí?",
  "Vou pegar um café, já volto.",
  "Boa sorte na apresentação!",
  "Arrasou!",
  "Tamo junto.",
  "Opa, foi mal.",
  "Mandou bem.",
  "Que susto, achei que tinha caído.",
  "Estou sem internet, volto já.",
  "Reiniciando o computador.",
  "Alguém está ouvindo um barulho na sala?",
  "Hoje tem bolo na copa!",
  "Saudades de vocês.",
  "Boa noite, gente.",
  "Até segunda!",
  "Vou ficar offline um pouco.",
];

/**
 * Pairs of memory items: `duplicate` when both say the same thing in other words, and a new one should be refused as
 * a repeat; not, when they look alike but say different things, and both must stay.
 * @type {{ a: string, b: string, duplicate: boolean }[]}
 */
export const DEDUPE_PAIRS = [
  {
    a: "O fornecedor de embalagens é a Caixaforte.",
    b: "Escolhemos a Caixaforte para as embalagens.",
    duplicate: true,
  },
  { a: "O lançamento do aplicativo é em 10/01.", b: "O app será lançado no dia 10 de janeiro.", duplicate: true },
  { a: "O plano Pro custa R$ 89 por mês.", b: "A mensalidade do Pro ficou em 89 reais.", duplicate: true },
  { a: "O Caio cuida do onboarding do Orion.", b: "O onboarding do cliente Orion está com o Caio.", duplicate: true },
  {
    a: "Os painéis do trimestre ficam no Metabase.",
    b: "Usamos o Metabase para os dashboards do trimestre.",
    duplicate: true,
  },
  { a: "O piloto começa pela região Sul.", b: "A primeira região do piloto é o Sul.", duplicate: true },
  {
    a: "A reunião semanal é às segundas, com 30 minutos.",
    b: "Toda segunda temos a reunião de meia hora.",
    duplicate: true,
  },
  { a: "O suporte atende pelo chat do site.", b: "O canal de atendimento é o chat no site.", duplicate: true },
  {
    a: "O orçamento da campanha de inverno é R$ 48 mil.",
    b: "Temos 48 mil reais para a campanha de inverno.",
    duplicate: true,
  },
  {
    a: "O relatório trimestral sai em 28/11.",
    b: "O prazo do relatório do trimestre é 28 de novembro.",
    duplicate: true,
  },
  { a: "A Bea cuida do treinamento de vendas.", b: "O treinamento do time de vendas está com a Bea.", duplicate: true },
  {
    a: "A feira de São Paulo fica fora do plano deste ano.",
    b: "Não vamos à feira de São Paulo este ano.",
    duplicate: true,
  },
  { a: "Fechamos com a Transportadora Veloz para o frete.", b: "O frete será feito pela Veloz.", duplicate: true },
  {
    a: "Contrataremos duas pessoas de suporte em janeiro.",
    b: "Em janeiro entram dois novos atendentes.",
    duplicate: true,
  },
  {
    a: "A Gráfica Aurora imprime o material do evento.",
    b: "O material do evento vai para a Aurora.",
    duplicate: true,
  },
  { a: "O fornecedor de embalagens é a Caixaforte.", b: "O fornecedor de etiquetas é a Caixaforte.", duplicate: false },
  { a: "O lançamento do aplicativo é em 10/01.", b: "O lançamento do site é em 10/01.", duplicate: false },
  { a: "O plano Pro custa R$ 89 por mês.", b: "O plano Pro custa R$ 890 por ano.", duplicate: false },
  { a: "O Caio cuida do onboarding do Orion.", b: "O Caio cuida da renovação do Orion.", duplicate: false },
  { a: "Os painéis do trimestre ficam no Metabase.", b: "Os painéis do ano ficam no Looker.", duplicate: false },
  { a: "O piloto começa pela região Sul.", b: "O piloto termina pela região Sul.", duplicate: false },
  { a: "A reunião semanal é às segundas.", b: "A reunião mensal é às segundas.", duplicate: false },
  { a: "O suporte atende pelo chat do site.", b: "O suporte atende pelo telefone aos sábados.", duplicate: false },
  {
    a: "O orçamento da campanha de inverno é R$ 48 mil.",
    b: "O orçamento da campanha de verão é R$ 48 mil.",
    duplicate: false,
  },
  { a: "O relatório trimestral sai em 28/11.", b: "O relatório trimestral saía em 14/11.", duplicate: false },
  { a: "A Bea cuida do treinamento de vendas.", b: "A Bea faz o treinamento de vendas no dia 19.", duplicate: false },
  {
    a: "A feira de São Paulo fica fora do plano deste ano.",
    b: "A feira do Rio fica fora do plano deste ano.",
    duplicate: false,
  },
  {
    a: "Fechamos com a Transportadora Veloz para o frete.",
    b: "Cotamos a Transportadora Veloz para o frete.",
    duplicate: false,
  },
  {
    a: "Contrataremos duas pessoas de suporte em janeiro.",
    b: "Contrataremos duas pessoas de vendas em janeiro.",
    duplicate: false,
  },
  {
    a: "A Gráfica Aurora imprime o material do evento.",
    b: "A Gráfica Aurora imprime os cartões de visita.",
    duplicate: false,
  },
];
