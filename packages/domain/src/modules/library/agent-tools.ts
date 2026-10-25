import type { AgentTools } from "../agents/index.ts";
import { findActiveToolNames, insertVersionTools, listVersionToolIds } from "./tools.repo.ts";

/** #384 (P8): the Tools of the agent versions, as the agents' use cases take them (`AgentTools`). */
export const agentTools: AgentTools = {
  activeToolNames: findActiveToolNames,
  versionToolIds: listVersionToolIds,
  giveVersionTools: insertVersionTools,
};
