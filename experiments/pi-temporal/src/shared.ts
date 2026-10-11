// Tipos e constantes compartilhados por quem inicia (cliente), pelo workflow e pela activity.
// Só tipos e valores puros: este arquivo entra no pacote do workflow.

export const TASK_QUEUE = "experiment-pi-temporal";

export type ProviderKind = "openai" | "faux";

/** Roteiro do provedor de teste do pi (faux): sem rede e sem custo. */
export interface FauxScript {
  /** Texto que o modelo falso "gera". */
  text: string;
  /** Velocidade da geração; quanto menor, mais longa a chamada. */
  tokensPerSecond: number;
  /** Se presente, o primeiro turno pede a tool `slow_tool` com esta duração. */
  toolSeconds?: number;
}

export interface SlowToolOptions {
  /** A tool observa o sinal de abort do pi e para; se false, ignora o sinal até terminar. */
  honorsAbort: boolean;
}

export interface AgentTurnInput {
  prompt: string;
  provider: ProviderKind;
  /** Id do modelo da OpenAI no catálogo do pi. */
  modelId: string;
  faux?: FauxScript;
  slowTool?: SlowToolOptions;
  /** Intervalo do heartbeat; 0 desliga (para demonstrar o timeout de heartbeat). */
  heartbeatEveryMs: number;
  /** O que a activity faz depois que o pi confirma o abort. */
  onCancel: "throw" | "return";
}

export interface ActivityTuning {
  startToCloseTimeoutMs: number;
  /** 0 = sem heartbeatTimeout. */
  heartbeatTimeoutMs: number;
  maximumAttempts: number;
}

export interface AgentTurnWorkflowInput {
  turn: AgentTurnInput;
  activity: ActivityTuning;
}

/** Uso somado de todos os turnos do agent. Objeto simples, sem classes. */
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface ToolCallReport {
  toolCallId: string;
  toolName: string;
  isError: boolean;
  resultText: string;
}

export interface AgentTurnResult {
  text: string;
  stopReason: string;
  errorMessage: string | null;
  provider: string;
  model: string;
  usage: TurnUsage;
  /** Chamadas ao modelo feitas nesta tentativa. */
  modelCalls: number;
  toolCalls: ToolCallReport[];
  /** Tentativa da activity que produziu o resultado (1 = primeira). */
  attempt: number;
  durationMs: number;
}
