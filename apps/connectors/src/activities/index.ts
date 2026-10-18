import { recordUpsertEnd } from "@agora/telemetry";
import { ApplicationFailure, Context } from "@temporalio/activity";
import type { Deps } from "../deps.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { upsertWorkflowId } from "../queues.ts";
import { failUpsert, sendUpsert } from "../upserts/upserts.ts";

// Thin activities (skill `arquitetura`): each one calls a use case of the queue and translates its outcome into what
// Temporal understands. The workflow only knows their type.

export function createUpsertActivities(deps: Deps) {
  return {
    /** One attempt to take the document to the Core; Temporal retries it by the workflow's policy. */
    async sendUpsert(input: UpsertWorkflowInput) {
      const { attempt } = Context.current().info;
      const fields = { upsertId: upsertWorkflowId(input.upsertId), attempt };
      const sent = await sendUpsert(deps, { workspaceId: input.workspaceId, upsertId: input.upsertId, attempt });
      if (!sent.ok) {
        deps.logger.warn("upsert attempt failed", { ...fields, code: sent.error.code });
        throw sent.error.retryable
          ? ApplicationFailure.retryable("The Core did not take the document", sent.error.code)
          : ApplicationFailure.nonRetryable("The Core did not take the document", sent.error.code);
      }
      if (sent.finished) recordUpsertEnd(sent.finished);
      return sent.value;
    },

    /** The upsert ends failed, with the reason of its last attempt. */
    async failUpsert(input: UpsertWorkflowInput, failureCode: string): Promise<void> {
      const finished = await failUpsert(deps, {
        workspaceId: input.workspaceId,
        upsertId: input.upsertId,
        failureCode,
      });
      if (finished) recordUpsertEnd(finished);
    },
  };
}

export type UpsertActivities = ReturnType<typeof createUpsertActivities>;
