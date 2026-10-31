import { listCredentialOperations, type ToolOperationsError, type ToolServerOperation } from "@agora/domain";
import type { ActivityDeps } from "./index.ts";

/** #642 (ADR-0077, D4): what the Run Worker does for the API, which never reads a Tool's token. */
export type ToolActivities = {
  /** The operations the server offers to the token of the credential; the token stays in this activity. */
  listToolOperations(input: {
    workspaceId: string;
    credentialId: string;
    serverUrl: string;
  }): Promise<{ ok: true; value: ToolServerOperation[] } | { ok: false; error: ToolOperationsError }>;
};

export function createToolActivities(deps: Pick<ActivityDeps, "toolServer" | "toolTokens">): ToolActivities {
  return { listToolOperations: (input) => listCredentialOperations(deps, input) };
}
