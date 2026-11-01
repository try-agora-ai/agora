import { AGENT_ASSIST_WORKFLOW } from "@agora/contracts";
import type { AgentAssistant } from "../../ports/agent-assistant.ts";
import { runShortWorkflow, type ShortWorkflowClient, type TemporalOptions, temporalClient } from "./short-workflow.ts";

// #761, ADR-0083: the API asks the Run Worker for Metis's answer by a short workflow, as the draft's rewrite (ADR-0084),
// and waits for it: the model's 45 s, with room for the worker to take the task.
const DEADLINE = "55 seconds";

/** `client` is Temporal's in production; a test gives one that answers as Temporal would, with no server. */
export function createTemporalAgentAssistant(
  options: TemporalOptions,
  client: ShortWorkflowClient = temporalClient(options),
): AgentAssistant {
  return {
    assist: (ask) => runShortWorkflow(client, AGENT_ASSIST_WORKFLOW, "agent-assist", DEADLINE, ask),
    close: () => client.connection.close(),
  };
}
