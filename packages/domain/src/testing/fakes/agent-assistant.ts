import { writeAgentAssist } from "../../modules/metis/agent-assists.ts";
import type { Redis } from "../../platform/redis.ts";
import type { AgentAssistAsk, AgentAssistant } from "../../ports/agent-assistant.ts";
import { FakeAgentRuntime } from "./agent-runtime.ts";

/**
 * #761: the Run Worker's half of Metis in the agent's editor, run in the test's process against the same Valkey, with
 * the model faked (`model`): what Temporal carries between the two halves is ids only, tested on the Run Worker.
 */
export class FakeAgentAssistant implements AgentAssistant {
  readonly requests: AgentAssistAsk[] = [];
  readonly model = new FakeAgentRuntime();
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  async assist(input: AgentAssistAsk): Promise<boolean> {
    this.requests.push(input);
    await writeAgentAssist({ redis: this.redis, agentRuntime: this.model }, input);
    return true;
  }

  // Nothing to end: no connection of its own.
  close = async (): Promise<void> => undefined;
}
