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
  private readonly steps: Array<ToolOperationClass | "fail"> = [];

  willClassify(access: ToolOperationClass): this {
    this.steps.push(access);
    return this;
  }

  willFail(): this {
    this.steps.push("fail");
    return this;
  }

  async classify(input: { name: string; description: string | null }): Promise<ToolOperationJudgement> {
    this.calls.push({ ...input });
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeToolOperationJudge: unscripted call");
    if (step === "fail") throw new Error("The operation judge's call failed with status 500");
    return { access: step, usage: USAGE };
  }
}
