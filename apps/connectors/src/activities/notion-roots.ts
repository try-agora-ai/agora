import { toPublicId } from "@agora/contracts";
import { ApplicationFailure } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { RootsReadInput } from "../ports/sync-launcher.ts";
import { rootsReadWorkflowId } from "../queues.ts";
import { failNotionRootsRead, readNotionRoots } from "../sync/notion-roots.ts";

// #318: the thin activities of a read of a Notion connector's roots (skill `arquitetura`). The workflow only knows
// their type.

export function createNotionRootsActivities(deps: Deps) {
  return {
    /**
     * One read of the roots to its end: `done` once they are kept, `superseded` for a read no longer the connector's,
     * and the wait Notion asked for when it still rate limits.
     */
    async readNotionRoots(input: RootsReadInput): Promise<"done" | "superseded" | { waitMs: number }> {
      const read = await readNotionRoots(deps, input);
      if (read.ok) return read.value;
      deps.logger.warn("notion roots read attempt failed", {
        workspaceId: toPublicId("workspace", input.workspaceId),
        connectionId: toPublicId("connection", input.connectorId),
        readId: rootsReadWorkflowId(input.readId),
        code: read.error.code,
      });
      throw read.error.retryable
        ? ApplicationFailure.retryable("The roots could not be read now", read.error.code)
        : ApplicationFailure.nonRetryable("The roots cannot be read", read.error.code);
    },

    /** The read stopped, with the code of why. */
    async failNotionRootsRead(input: RootsReadInput, errorCode: string): Promise<void> {
      await failNotionRootsRead(deps, { ...input, errorCode });
    },
  };
}

export type NotionRootsActivities = ReturnType<typeof createNotionRootsActivities>;
