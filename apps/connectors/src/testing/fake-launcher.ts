import type { UpsertLauncher, UpsertWorkflowInput } from "../ports/upsert-launcher.ts";

/** A launcher that only keeps what it was asked to start: for tests that stop at the queue's door. */
export class FakeUpsertLauncher implements UpsertLauncher {
  readonly launched: UpsertWorkflowInput[] = [];

  async launch(input: UpsertWorkflowInput): Promise<void> {
    this.launched.push(input);
  }

  async close(): Promise<void> {
    // Nothing was opened.
  }
}
