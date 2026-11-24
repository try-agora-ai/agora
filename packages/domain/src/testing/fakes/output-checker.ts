import type {
  OutputChecker,
  OutputCheckerError,
  OutputCheckInput,
  OutputCheckVerdict,
} from "../../ports/output-checker.ts";

type Step =
  | { kind: "verdict"; verdict: OutputCheckVerdict }
  | { kind: "fail"; error: OutputCheckerError }
  /** Answers `verdict` after `ms`, unless the signal is aborted first, which rejects as the real adapter does. */
  | { kind: "slow"; ms: number; verdict: OutputCheckVerdict }
  /** Answers `verdict` once `gate` resolves, unless the signal is aborted first. */
  | { kind: "gated"; gate: Promise<void>; verdict: OutputCheckVerdict };

/** The classifier faked: answers as scripted, keeps what it received, and fails loudly on an unscripted call. */
export class FakeOutputChecker implements OutputChecker {
  readonly model = "fake-output-checker";
  /** What each call received. */
  readonly calls: OutputCheckInput[] = [];
  private readonly steps: Step[] = [];
  private readonly called: Array<() => void> = [];

  willReturn(verdict: OutputCheckVerdict): this {
    this.steps.push({ kind: "verdict", verdict });
    return this;
  }

  willFail(error: OutputCheckerError): this {
    this.steps.push({ kind: "fail", error });
    return this;
  }

  willTake(ms: number, verdict: OutputCheckVerdict): this {
    this.steps.push({ kind: "slow", ms, verdict });
    return this;
  }

  willWaitFor(gate: Promise<void>, verdict: OutputCheckVerdict): this {
    this.steps.push({ kind: "gated", gate, verdict });
    return this;
  }

  /** Resolves once the classifier was called `count` times in all. */
  calledTimes(count: number): Promise<void> {
    if (this.calls.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.called.push(() => this.calls.length >= count && resolve()));
  }

  async check(input: OutputCheckInput, options: { signal: AbortSignal }): Promise<OutputCheckVerdict> {
    this.calls.push({ reply: input.reply, sources: [...input.sources] });
    for (const notify of this.called) notify();
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeOutputChecker: unscripted call");
    if (step.kind === "fail") throw step.error;
    if (step.kind === "verdict") return { ...step.verdict };
    const done =
      step.kind === "slow" ? new Promise<void>((resolve) => setTimeout(resolve, step.ms).unref()) : step.gate;
    await Promise.race([done, aborted(options.signal)]);
    return { ...step.verdict };
  }
}

/** Rejects once `signal` is aborted, with its reason. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
