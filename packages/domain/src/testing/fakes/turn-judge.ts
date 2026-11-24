import { type TurnJudge, TurnJudgeError, type TurnJudgeInput, type TurnJudgement } from "../../ports/turn-judge.ts";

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
    return { ...step, agents: [...step.agents] };
  }
}
