import type {
  ProactivityClassifier,
  ProactivityClassifierError,
  ProactivityInput,
  ProactivityProposal,
} from "../../ports/proactivity-classifier.ts";

type Step =
  | { kind: "propose"; proposal: ProactivityProposal }
  | { kind: "fail"; error: ProactivityClassifierError }
  /** Answers once `gate` resolves, unless the signal is aborted first, which rejects as the real adapter does. */
  | { kind: "gated"; gate: Promise<void>; proposal: ProactivityProposal };

/** The classifier faked: proposes as scripted, keeps what it received, and fails loudly on an unscripted call. */
export class FakeProactivityClassifier implements ProactivityClassifier {
  readonly model = "fake-proactivity";
  /** What each call received. */
  readonly calls: ProactivityInput[] = [];
  private readonly steps: Step[] = [];

  willPropose(proposal: ProactivityProposal): this {
    this.steps.push({ kind: "propose", proposal });
    return this;
  }

  willFail(error: ProactivityClassifierError): this {
    this.steps.push({ kind: "fail", error });
    return this;
  }

  willWaitFor(gate: Promise<void>, proposal: ProactivityProposal): this {
    this.steps.push({ kind: "gated", gate, proposal });
    return this;
  }

  async propose(input: ProactivityInput, options: { signal: AbortSignal }): Promise<ProactivityProposal> {
    this.calls.push(structuredClone(input));
    const step = this.steps.shift();
    if (step === undefined) throw new Error("FakeProactivityClassifier: unscripted call");
    if (step.kind === "fail") throw step.error;
    if (step.kind === "gated") await Promise.race([step.gate, aborted(options.signal)]);
    return { ...step.proposal };
  }
}

/** Rejects once `signal` is aborted, with its reason. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}
