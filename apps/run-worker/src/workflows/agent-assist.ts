import { proxyActivities } from "@temporalio/workflow";
import type { AgentAssistActivities } from "../activities/agent-assists.ts";
import { AGENT_ASSIST_ACTIVITY } from "./agent-assist-options.ts";

// #761, ADR-0083: the API's question to Metis in the agent's editor, answered by the activity that calls the model, as
// the draft's rewrite (ADR-0084). The workflow is the activity itself: it has nothing of its own to decide.
const { assistAgent } = proxyActivities<AgentAssistActivities>(AGENT_ASSIST_ACTIVITY);

export const agentAssistWorkflow = assistAgent;
