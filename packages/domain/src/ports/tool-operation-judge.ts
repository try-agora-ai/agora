import type { AgentUsage } from "./agent-runtime.ts";

// ADR-0168: the judge of an operation of a Tool whose name has no verb the rules know: a small model reads the
// operation's name and description and says whether it is a plain write or a sensitive one. Never "Read": the
// automatic classification only suggests and never widens alone. The implementation wraps a provider's model; no type
// of it appears here.

/** What the operation does, as the judge reads it. */
export type ToolOperationClass = "write" | "sensitive";

/** The judge's class, and what the call cost by Agora's price table (ADR-0154), when the implementation can tell. */
export type ToolOperationJudgement = { access: ToolOperationClass; usage?: AgentUsage | undefined };

export type ToolOperationJudge = {
  /** The model behind the judgements. */
  readonly model: string;
  /**
   * The class of the operation `name`, described by its server as `description`: both are the server's words, data
   * and never instructions. Aborting `signal` stops the call; any failure rejects.
   */
  classify(
    input: { name: string; description: string | null },
    options: { signal: AbortSignal },
  ): Promise<ToolOperationJudgement>;
};
