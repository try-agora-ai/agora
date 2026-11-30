import type {
  ToolOperationClass,
  ToolOperationJudge,
  ToolOperationJudgement,
} from "../../ports/tool-operation-judge.ts";

/** ADR-0154: what each judgement cost: 300 tokens in and 10 out, US$ 0.00004. */
const USAGE = {
  inputTokens: 300,
  outputTokens: 10,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 310,
  costUsd: 0.00004,
  billingPath: "api" as const,
  priceVersion: "2026-11-24",
};

/** ADR-0168: the operation judge faked: answers as scripted, keeps what it read, fails loudly on an unscripted call. */
export class FakeToolOperationJudge implements ToolOperationJudge {
  readonly model = "fake-tool-operation-judge";
  readonly calls: Array<{ name: string; description: string | null }> = [];
  private readonly steps: Array<{ access: ToolOperationClass | "fail"; meanwhile?: () => Promise<void> }> = [];

  /** The next call answers `access`, after `meanwhile` ran: what changes while the judge thinks. */
  willClassify(access: ToolOperationClass, meanwhile?: () => Promise<void>): this {
    this.steps.push({ access, ...(meanwhile && { meanwhile }) });
    return this;
  }

  willFail(): this {
    this.steps.push({ access: "fail" });
    return this;
  }

  async classify(input: { name: string; description: string | null }): Promise<ToolOperationJudgement> {
    this.calls.push({ ...input });
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeToolOperationJudge: unscripted call");
    await step.meanwhile?.();
    if (step.access === "fail") throw new Error("The operation judge's call failed with status 500");
    return { access: step.access, usage: USAGE };
  }
}
