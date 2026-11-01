import { writeDraftRewrite } from "../../modules/rooms/draft-rewrites.ts";
import type { Redis } from "../../platform/redis.ts";
import type { DraftRewriter } from "../../ports/draft-rewriter.ts";
import { FakeAgentRuntime } from "./agent-runtime.ts";

/**
 * #709 (d): the Run Worker's half of a draft's rewrite, run in the test's process against the same Valkey, with the
 * model faked (`model`): what Temporal carries between the two halves is ids only, tested on the Run Worker.
 */
export class FakeDraftRewriter implements DraftRewriter {
  readonly requests: Array<{ workspaceId: string; requestId: string }> = [];
  readonly model = new FakeAgentRuntime();
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  private answers = true;

  /** The Run Worker does not answer from now on, as when it is down: nothing is rewritten. */
  willNotAnswer(): void {
    this.answers = false;
  }

  async rewrite(input: { workspaceId: string; requestId: string }): Promise<boolean> {
    this.requests.push(input);
    if (this.answers) await writeDraftRewrite({ redis: this.redis, agentRuntime: this.model }, input);
    return this.answers;
  }

  // Nothing to end: no connection of its own.
  close = async (): Promise<void> => undefined;
}
