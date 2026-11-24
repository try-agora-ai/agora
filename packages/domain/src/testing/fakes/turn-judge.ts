import { type TurnJudge, TurnJudgeError, type TurnJudgeInput, type TurnJudgement } from "../../ports/turn-judge.ts";

/** #1338: what each judgement cost: 1,000 tokens in and 20 out, US$ 0.00011. */
const USAGE = {
  inputTokens: 1000,
  outputTokens: 20,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 1020,
  costUsd: 0.00011,
  billingPath: "api" as const,
  priceVersion: "2026-11-24",
};

/** #1328: the turn judge faked: judges as scripted, keeps what it read, fails loudly on an unscripted call. */
export class FakeTurnJudge implements TurnJudge {
  readonly model = "fake-turn-judge";
  readonly calls: TurnJudgeInput[] = [];
  private readonly steps: Array<TurnJudgement | "fail"> = [];

  willJudge(judgement: TurnJudgement): this {
    this.steps.push(judgement);
    return this;
  }

  willFail(): this {
    this.steps.push("fail");
    return this;
  }

  async judge(input: TurnJudgeInput): Promise<TurnJudgement> {
    this.calls.push(structuredClone(input));
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeTurnJudge: unscripted call");
    if (step === "fail") throw new TurnJudgeError("The judge's call failed with status 500");
    return { ...step, agents: [...step.agents], usage: USAGE };
  }
}
