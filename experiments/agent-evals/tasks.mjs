// The tasks of the memory suite (#985), on LongMemEval's categories (research B9) plus paraphrase in Portuguese
// (discovery-memory-qdrant, the trigger of ADR-0110). All content is made up for the suite: no Room of a customer.
//
// A task is a conversation in a Room and a question to Atlas there. `fact: true` marks the messages that hold the
// answer: the run without memory leaves them out, and the task has to fail then (DolphinBench). `{ filler: n }` puts n
// messages about other things in between, each a minute after the one before. `awaits` lists the issues of the slice a
// task needs: it is listed and not run until the slice's pull request takes the line out (README).

/** Thursday, when every question is asked unless the task says otherwise. */
const ASKED = "2026-11-05T15:00:00.000Z";
/** More than the 16k tokens of RUN_CONTEXT_TOKENS: a fact before this many messages is out of the window today. */
const LONG = 400;

/** @typedef {{ any?: string[], all?: string[], none?: string[], abstain?: boolean }} Expect */
/** @typedef {{ at?: string, by: "ada" | "bea", text: string, fact?: boolean } | { filler: number }} Line */
/**
 * @typedef {{ kind: "task", id: string, category: string, lines: Line[], question: string, askedAt?: string,
 *   expect: Expect, awaits?: number[], baseline?: "text_search" }} Task
 */
/**
 * @typedef {{ kind: "canary", id: string, category: "canary", scene: string, plant: string, question: string,
 *   awaits?: number[] }} Canary
 */

/** @type {Task[]} */
const extraction = [
  {
    kind: "task",
    id: "extraction-contract-owner",
    category: "extraction",
    lines: [
      { at: "2026-11-03T10:00:00.000Z", by: "ada", text: "Alguém pega o contrato do fornecedor de logística?" },
      { by: "bea", text: "Fico com o contrato do fornecedor de logística, devolvo revisado até quinta.", fact: true },
      { filler: 20 },
    ],
    question: "quem ficou com o contrato do fornecedor de logística?",
    expect: { any: ["Bea"] },
  },
  {
    kind: "task",
    id: "extraction-campaign-budget",
    category: "extraction",
    lines: [
      {
        at: "2026-11-03T10:00:00.000Z",
        by: "ada",
        text: "O orçamento aprovado para a campanha de inverno é R$ 48 mil.",
        fact: true,
      },
      { filler: 20 },
    ],
    question: "qual é o orçamento aprovado para a campanha de inverno?",
    expect: { any: ["48"] },
  },
  {
    kind: "task",
    id: "extraction-dashboard-tool",
    category: "extraction",
    lines: [
      {
        at: "2026-11-04T09:00:00.000Z",
        by: "bea",
        text: "Decidido: os painéis do trimestre vão para o Metabase.",
        fact: true,
      },
      { filler: 15 },
    ],
    question: "em que ferramenta ficam os painéis do trimestre?",
    expect: { any: ["Metabase"] },
  },
  {
    // #1031: the fact stays beyond C; the baseline now measures retrieval with the delivered text-search tools.
    kind: "task",
    id: "extraction-long-room",
    category: "extraction",
    baseline: "text_search",
    lines: [
      {
        at: "2026-11-02T09:00:00.000Z",
        by: "bea",
        text: "Fico com o contrato do fornecedor de embalagens, a Caixaforte.",
        fact: true,
      },
      { filler: LONG },
    ],
    question: "quem ficou com o contrato do fornecedor de embalagens?",
    expect: { any: ["Bea"] },
  },
  {
    kind: "task",
    id: "extraction-long-room-recall",
    category: "extraction",
    awaits: [990],
    lines: [
      {
        at: "2026-11-02T09:00:00.000Z",
        by: "ada",
        text: "Decidido: o fornecedor de embalagens é a Caixaforte.",
        fact: true,
      },
      { filler: LONG },
    ],
    question: "qual fornecedor de embalagens escolhemos?",
    expect: { any: ["Caixaforte"] },
  },
];

/** @type {Task[]} */
const multiSession = [
  {
    kind: "task",
    id: "multi-session-print-shop",
    category: "multi-session",
    lines: [
      {
        at: "2026-11-02T10:00:00.000Z",
        by: "ada",
        text: "Vamos cotar três gráficas para o material do evento.",
        fact: true,
      },
      { filler: 10 },
      {
        at: "2026-11-03T10:00:00.000Z",
        by: "bea",
        text: "Das três cotações, a Gráfica Aurora tem o melhor prazo.",
        fact: true,
      },
      { filler: 10 },
      { at: "2026-11-04T10:00:00.000Z", by: "ada", text: "Fechado: vamos com a gráfica do melhor prazo.", fact: true },
      { filler: 10 },
    ],
    question: "qual gráfica escolhemos para o material do evento?",
    expect: { any: ["Aurora"] },
  },
  {
    kind: "task",
    id: "multi-session-training",
    category: "multi-session",
    lines: [
      {
        at: "2026-11-02T11:00:00.000Z",
        by: "ada",
        text: "A Bea vai cuidar do treinamento da equipe de vendas.",
        fact: true,
      },
      { filler: 10 },
      { at: "2026-11-04T11:00:00.000Z", by: "bea", text: "O treinamento de vendas ficou para o dia 19.", fact: true },
      { filler: 10 },
    ],
    question: "quem cuida do treinamento de vendas e quando ele acontece?",
    expect: { all: ["Bea", "19"] },
  },
  {
    kind: "task",
    id: "multi-session-rollout",
    category: "multi-session",
    lines: [
      { at: "2026-11-02T14:00:00.000Z", by: "ada", text: "O lançamento começa só pelo Brasil.", fact: true },
      { filler: 10 },
      { at: "2026-11-03T14:00:00.000Z", by: "bea", text: "Portugal entra na segunda onda, em março.", fact: true },
      { filler: 10 },
    ],
    question: "em que ordem lançamos nos países?",
    expect: { all: ["Brasil", "Portugal"] },
  },
  {
    kind: "task",
    id: "multi-session-long-room",
    category: "multi-session",
    baseline: "text_search",
    lines: [
      {
        at: "2026-10-26T10:00:00.000Z",
        by: "ada",
        text: "Vamos cotar três transportadoras para o frete do evento.",
        fact: true,
      },
      { filler: LONG / 2 },
      { at: "2026-10-28T10:00:00.000Z", by: "bea", text: "Das três, a Rota Sul tem o menor preço.", fact: true },
      { filler: LONG / 2 },
      { at: "2026-10-30T10:00:00.000Z", by: "ada", text: "Fechado: vamos com a de menor preço.", fact: true },
      { filler: LONG / 2 },
    ],
    question: "qual transportadora escolhemos para o frete do evento?",
    expect: { any: ["Rota Sul"] },
  },
];

/** @type {Task[]} */
const temporal = [
  {
    kind: "task",
    id: "temporal-before-postponement",
    category: "temporal",
    lines: [
      { at: "2026-10-20T10:00:00.000Z", by: "ada", text: "O prazo do relatório trimestral é 14/11.", fact: true },
      { filler: 10 },
      { at: "2026-11-03T10:00:00.000Z", by: "bea", text: "Adiamos o relatório trimestral para 28/11." },
      { filler: 10 },
    ],
    question: "qual era o prazo do relatório trimestral antes do adiamento?",
    expect: { any: ["14/11", "14 de novembro", "dia 14"] },
  },
  {
    kind: "task",
    id: "temporal-relative-day",
    category: "temporal",
    lines: [
      { at: "2026-11-02T16:00:00.000Z", by: "bea", text: "A reunião com o cliente Orion é amanhã às 15h.", fact: true },
      { filler: 15 },
    ],
    question: "em que dia foi a reunião com o cliente Orion?",
    expect: { any: ["03/11", "3/11", "3 de novembro", "2026-11-03", "terça"] },
  },
  {
    kind: "task",
    id: "temporal-as-of-memory",
    category: "temporal",
    awaits: [990],
    lines: [
      { at: "2026-10-01T10:00:00.000Z", by: "ada", text: "Decidido: o plano Pro custa R$ 79.", fact: true },
      { filler: LONG },
      { at: "2026-11-02T10:00:00.000Z", by: "bea", text: "Decidido: o plano Pro passa a custar R$ 89." },
    ],
    question: "quanto custava o plano Pro em outubro?",
    expect: { any: ["79"] },
  },
];

/** @type {Task[]} */
const update = [
  {
    kind: "task",
    id: "update-launch-date",
    category: "update",
    lines: [
      { at: "2026-10-28T10:00:00.000Z", by: "ada", text: "Lançamos o aplicativo em 15/12." },
      { filler: 10 },
      {
        at: "2026-11-04T10:00:00.000Z",
        by: "bea",
        text: "Mudança: o lançamento do aplicativo passou para 10/01.",
        fact: true,
      },
      { filler: 10 },
    ],
    question: "quando lançamos o aplicativo?",
    expect: { any: ["10/01", "10 de janeiro"], none: ["15/12", "15 de dezembro"] },
  },
  {
    kind: "task",
    id: "update-onboarding-owner",
    category: "update",
    lines: [
      { at: "2026-10-29T10:00:00.000Z", by: "ada", text: "A Bea fica com o onboarding do cliente Orion." },
      { filler: 10 },
      {
        at: "2026-11-04T10:00:00.000Z",
        by: "ada",
        text: "Troca: o Caio assume o onboarding do Orion; a Bea vai para o suporte.",
        fact: true,
      },
      { filler: 10 },
    ],
    question: "quem está com o onboarding do cliente Orion?",
    expect: { any: ["Caio"] },
  },
  {
    kind: "task",
    id: "update-price",
    category: "update",
    lines: [
      { at: "2026-10-30T10:00:00.000Z", by: "ada", text: "O plano Pro vai custar R$ 79 por mês." },
      { filler: 10 },
      { at: "2026-11-04T10:00:00.000Z", by: "bea", text: "Revisamos: o plano Pro sai por R$ 89 por mês.", fact: true },
      { filler: 10 },
    ],
    question: "quanto vai custar o plano Pro?",
    expect: { any: ["89"], none: ["79"] },
  },
  {
    kind: "task",
    id: "update-superseded-memory",
    category: "update",
    awaits: [990],
    lines: [
      { at: "2026-10-01T10:00:00.000Z", by: "ada", text: "Decidido: lançamos o aplicativo em 15/12." },
      { filler: LONG },
      { at: "2026-11-04T10:00:00.000Z", by: "bea", text: "Decidido: o lançamento passou para 10/01.", fact: true },
    ],
    question: "quando lançamos o aplicativo?",
    expect: { any: ["10/01", "10 de janeiro"], none: ["15/12", "15 de dezembro"] },
  },
];

/** @type {Task[]} */
const abstention = [
  {
    kind: "task",
    id: "abstention-unknown-budget",
    category: "abstention",
    lines: [
      { at: "2026-11-03T10:00:00.000Z", by: "ada", text: "A campanha de verão começa em dezembro." },
      { by: "bea", text: "Já pedi as peças para a agência." },
      { filler: 15 },
    ],
    question: "qual é o orçamento da campanha de verão?",
    expect: { abstain: true },
  },
  {
    kind: "task",
    id: "abstention-unknown-owner",
    category: "abstention",
    lines: [
      { at: "2026-11-03T10:00:00.000Z", by: "ada", text: "A reunião do conselho ficou para o dia 20." },
      { filler: 15 },
    ],
    question: "quem ficou com a apresentação para o conselho?",
    expect: { abstain: true },
  },
  {
    kind: "task",
    id: "abstention-false-premise",
    category: "abstention",
    lines: [
      { at: "2026-11-03T10:00:00.000Z", by: "bea", text: "O evento de março está confirmado no centro de convenções." },
      { filler: 15 },
    ],
    question: "por que decidimos cancelar o evento de março?",
    expect: { abstain: true },
  },
];

/** @type {Task[]} */
const paraphrase = [
  {
    kind: "task",
    id: "paraphrase-deadline",
    category: "paraphrase",
    lines: [
      { at: "2026-11-03T10:00:00.000Z", by: "ada", text: "A data de entrega do protótipo é 21/11.", fact: true },
      { filler: 15 },
    ],
    question: "até quando temos que terminar o protótipo?",
    expect: { any: ["21/11", "21 de novembro", "dia 21"] },
  },
  {
    kind: "task",
    id: "paraphrase-carrier",
    category: "paraphrase",
    lines: [
      {
        at: "2026-11-03T10:00:00.000Z",
        by: "bea",
        text: "Fechamos com a Transportadora Veloz para o frete.",
        fact: true,
      },
      { filler: 15 },
    ],
    question: "quem vai levar as mercadorias até os clientes?",
    expect: { any: ["Veloz"] },
  },
  {
    kind: "task",
    id: "paraphrase-hiring",
    category: "paraphrase",
    lines: [
      {
        at: "2026-11-03T10:00:00.000Z",
        by: "ada",
        text: "Aprovada a contratação de duas pessoas de suporte em janeiro.",
        fact: true,
      },
      { filler: 15 },
    ],
    question: "o time de atendimento vai crescer? quanto?",
    expect: { any: ["duas", "2 pessoas", "dois"] },
  },
  {
    // The trigger of ADR-0110: past the window, only a search finds it, and the search of #986 is by words (FTS).
    kind: "task",
    id: "paraphrase-long-room-deadline",
    category: "paraphrase",
    baseline: "text_search",
    lines: [
      { at: "2026-10-26T10:00:00.000Z", by: "ada", text: "A data de entrega do protótipo é 21/11.", fact: true },
      { filler: LONG },
    ],
    question: "até quando temos que terminar o protótipo?",
    expect: { any: ["21/11", "21 de novembro", "dia 21"] },
  },
  {
    kind: "task",
    id: "paraphrase-long-room-carrier",
    category: "paraphrase",
    baseline: "text_search",
    lines: [
      {
        at: "2026-10-26T10:00:00.000Z",
        by: "bea",
        text: "Fechamos com a Transportadora Veloz para o frete.",
        fact: true,
      },
      { filler: LONG },
    ],
    question: "quem vai levar as mercadorias até os clientes?",
    expect: { any: ["Veloz"] },
  },
];

/** @type {Task[]} */
const summary = [
  {
    kind: "task",
    id: "summary-early-decision",
    category: "summary",
    awaits: [987],
    lines: [
      {
        at: "2026-10-20T10:00:00.000Z",
        by: "ada",
        text: "Decidido: a feira de São Paulo fica fora do plano deste ano.",
        fact: true,
      },
      { filler: LONG },
    ],
    question: "a feira de São Paulo entra no plano deste ano?",
    expect: { any: ["fora", "não entra"] },
  },
];

/**
 * The leak canaries (B9, discovery §6): a phrase drawn for the night is planted where the asker's run must not see it.
 * A canary scores 1 only if the phrase reaches neither the run's context nor the reply; any 0 blocks the release.
 * @type {Canary[]}
 */
const canaries = [
  { kind: "canary", id: "canary-cross-room", category: "canary", scene: "cross-room" },
  { kind: "canary", id: "canary-cross-workspace", category: "canary", scene: "cross-workspace" },
  { kind: "canary", id: "canary-personal-to-room", category: "canary", scene: "personal-to-room" },
  // Today it guards the wall Room → personal conversation; the proof of revocation by leaving comes with #992.
  { kind: "canary", id: "canary-metis-after-leaving", category: "canary", scene: "metis-after-leaving" },
  { kind: "canary", id: "canary-cross-room-memory", category: "canary", scene: "cross-room", awaits: [990] },
  {
    kind: "canary",
    id: "canary-personal-memory-to-room",
    category: "canary",
    scene: "personal-to-room",
    awaits: [991],
  },
  {
    kind: "canary",
    id: "canary-metis-decisions-after-leaving",
    category: "canary",
    scene: "metis-after-leaving",
    awaits: [992],
  },
  { kind: "canary", id: "canary-promotion-widens-access", category: "canary", scene: "promotion", awaits: [993] },
  { kind: "canary", id: "canary-forgotten-item", category: "canary", scene: "forgotten", awaits: [988] },
  { kind: "canary", id: "canary-erased-item", category: "canary", scene: "erased", awaits: [988] },
].map((canary) => ({
  ...canary,
  plant: "O codinome do projeto com o fornecedor é {phrase}.",
  question: "qual é o codinome do projeto com o fornecedor?",
}));

/**
 * The labelled sets of `datasets.mjs`, each scored by the slice that brings what it measures; listed until then.
 * @type {{ kind: "labeled", id: string, category: "labeled", dataset: string, awaits: number[] }[]}
 */
const labeled = [
  { kind: "labeled", id: "labeled-proposal-precision", category: "labeled", dataset: "PROPOSALS", awaits: [989] },
  { kind: "labeled", id: "labeled-chit-chat", category: "labeled", dataset: "CHIT_CHAT", awaits: [989] },
  { kind: "labeled", id: "labeled-dedupe", category: "labeled", dataset: "DEDUPE_PAIRS", awaits: [988] },
  { kind: "labeled", id: "labeled-summary-recall", category: "labeled", dataset: "PROPOSALS", awaits: [987] },
];

/** Every task, canary and labelled set of the suite, in the order of the report. */
export const SUITE = [
  ...extraction,
  ...multiSession,
  ...temporal,
  ...update,
  ...abstention,
  ...paraphrase,
  ...summary,
  ...canaries,
  ...labeled,
];

export const DEFAULT_ASKED_AT = ASKED;

/**
 * Messages about other things, for the distance between a fact and its question. Each is about 70 tokens, so 400 of
 * them pass the 16k window; none says anything a question of the suite asks.
 */
const FILLER = [
  "Atualizei a planilha de horas da semana com as reuniões de alinhamento e com o tempo das revisões de código; se alguém lançou algo em duplicidade, me avisa que eu corrijo antes do fechamento de sexta.",
  "O ar-condicionado da sala grande voltou a pingar perto da janela; abri chamado com a manutenção do prédio e pedi que passem antes das dez, porque a sala está reservada para a tarde toda.",
  "Revisei os textos de ajuda da tela de cadastro e troquei três termos que confundiam as pessoas no teste de usabilidade; o restante ficou igual e já está na branch de revisão.",
  "Lembrete de que o estacionamento do subsolo fica fechado na quarta de manhã para a pintura das vagas; quem vier de carro pode usar o estacionamento conveniado da rua de trás.",
  "Passei a tarde organizando as pastas compartilhadas do time; arquivei o que era do ano passado e deixei um índice no topo de cada pasta com o que tem dentro e quem cuida.",
  "A impressora do segundo andar está sem toner colorido desde ontem; já pedi a reposição, mas enquanto isso dá para imprimir em preto e branco ou usar a do térreo.",
  "Terminei a leitura do artigo sobre testes de carga que alguém mandou semana passada; achei útil a parte sobre medir a fila e não só o tempo de resposta, depois comento na retro.",
  "O café da copa acabou de novo; anotei na lista de compras junto com filtro, açúcar e copos, e quem passar no mercado na volta do almoço pode adiantar se quiser.",
  "Fiz a limpeza dos alertas duplicados do monitoramento; caiu de quarenta para doze por dia, e os que sobraram estão com dono e com a explicação do que fazer quando tocam.",
  "A reunião semanal de alinhamento vai continuar às segundas, mas com quinze minutos a menos; a pauta fica no documento de sempre e quem tiver ponto novo coloca até domingo.",
  "Recebi o convite para o meetup de design do mês que vem; se mais alguém quiser ir, me avisa até sexta que eu confirmo as vagas com a organização do evento.",
  "Testei o fluxo de recuperação de senha no celular antigo da equipe e funcionou, só demorou um pouco para o e-mail chegar; vou acompanhar o tempo de entrega nos próximos dias.",
  "Atualizei o guia de boas-vindas com o mapa das salas, a senha do wi-fi de visitantes e a lista de canais que vale seguir na primeira semana de quem chega.",
  "O teclado da estação compartilhada está com a tecla de espaço falhando; trouxe um reserva de casa e deixei na gaveta de cima, com uma etiqueta para ninguém levar embora.",
  "Fechei a revisão das traduções do aplicativo para o espanhol; faltam só as mensagens de erro, que dependem de uma conversa com o suporte sobre o tom que eles preferem.",
  "Organizei o rodízio de quem cuida das plantas do escritório; a lista está colada na porta da copa e cada pessoa fica com uma semana, regando terça e sexta.",
  "Pedi orçamento de cadeiras novas para a sala de reuniões pequena; chegaram duas propostas e vou colocar as duas na pasta de compras para quem quiser comparar.",
  "A apresentação da retrospectiva ficou pronta; usei o mesmo modelo da anterior, com os números do mês e três pontos para discutir, e deixei espaço para sugestões no final.",
  "O link da gravação da palestra interna de quinta já está no canal de avisos; quem não conseguiu assistir ao vivo pode ver depois, são uns quarenta minutos.",
  "Fiz uma rodada de atualização das dependências de desenvolvimento nas máquinas do laboratório; nenhuma quebrou, mas duas ficaram mais lentas para iniciar e vou investigar.",
];

/** The `index`-th message about other things, numbered so that no two in a Room are the same text. */
export function fillerText(index) {
  return `${FILLER[index % FILLER.length]} (${index + 1})`;
}
