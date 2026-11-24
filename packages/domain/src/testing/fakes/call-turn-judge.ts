import {
  type CallTurnJudge,
  CallTurnJudgeError,
  type CallTurnJudgeInput,
  type CallTurnJudgement,
} from "../../ports/call-turn-judge.ts";

/** #1307: the judge of a call's open line faked: judges as scripted, keeps what it read, fails loudly unscripted. */
export class FakeCallTurnJudge implements CallTurnJudge {
  readonly model = "fake-call-judge";
  readonly calls: CallTurnJudgeInput[] = [];
  private readonly steps: Array<CallTurnJudgement | "fail"> = [];

  willJudge(judgement: CallTurnJudgement): this {
    this.steps.push(judgement);
    return this;
  }

  willFail(): this {
    this.steps.push("fail");
    return this;
  }

  async judge(input: CallTurnJudgeInput): Promise<CallTurnJudgement> {
    this.calls.push(structuredClone(input));
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeCallTurnJudge: unscripted call");
    if (step === "fail") throw new CallTurnJudgeError("The judge's call failed with status 500");
    return { ...step };
  }
}
