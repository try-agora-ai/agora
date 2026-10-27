import type { RunRequest } from "@agora/contracts";
import type { RunLauncher } from "../../ports/run-launcher.ts";

/** Temporal faked for the API: keeps every run it was asked to launch, and fails the next launch when told to. */
export class FakeRunLauncher implements RunLauncher {
  readonly launched: RunRequest[] = [];
  /** #386: every decision the runs were told of, in order. */
  readonly decisions: Array<{ runId: string; approvalId: string }> = [];
  /** #387: every run told it was stopped, in order. */
  readonly stops: string[] = [];
  closed = false;
  private failure: Error | undefined;

  /** The next launch rejects with `error`, as with Temporal out of reach. */
  failNext(error: Error): this {
    this.failure = error;
    return this;
  }

  async launch(request: RunRequest): Promise<void> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    this.launched.push({ ...request });
  }

  async isLaunched({ runId }: { runId: string }): Promise<boolean> {
    return this.launched.some((request) => request.runId === runId);
  }

  async tellDecision(decision: { runId: string; approvalId: string }): Promise<void> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    this.decisions.push({ ...decision });
  }

  async tellStop({ runId }: { runId: string }): Promise<void> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    this.stops.push(runId);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
