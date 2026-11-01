import { writeAgentAssist } from "../../modules/metis/agent-assists.ts";
import type { AgoraHelpPages } from "../../modules/metis/agora-help.ts";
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
  /** #766: the usage guide the "Agora help" Skill reads; a test sets the pages it needs. */
  agoraHelp: AgoraHelpPages = new Map();
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  private answers = true;

  /** The Run Worker does not answer from now on, as when it is down: nothing is answered. */
  willNotAnswer(): void {
    this.answers = false;
  }

  async assist(input: AgentAssistAsk): Promise<boolean> {
    this.requests.push(input);
    if (this.answers)
      await writeAgentAssist({ redis: this.redis, agentRuntime: this.model, agoraHelp: this.agoraHelp }, input);
    return this.answers;
  }

  // Nothing to end: no connection of its own.
  close = async (): Promise<void> => undefined;
}
