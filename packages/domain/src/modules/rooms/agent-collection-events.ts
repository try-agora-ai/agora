import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { ok } from "../../platform/result.ts";
import { appendEventIn } from "./append-event.ts";
import type { NamedCollection } from "./entry-access.ts";

/**
 * #754 (ADR-0082): after `agent.added` or `agent.removed`, under the same lock, one event for each Collection the agent
 * brought into the Room or took out, by the admin who added or removed it, with the agent's id; the version of the
 * permissions only on those that changed them. Their seqs, to announce once the transaction commits.
 */
export async function appendCollectionEvents(
  tx: Tx,
  deps: Pick<Deps, "clock">,
  auth: AuthContext,
  type: "collection.added" | "collection.removed",
  input: { roomId: string; agentId: string },
  collections: ReadonlyArray<NamedCollection & { permissionsVersion?: number }>,
): Promise<number[]> {
  const seqs: number[] = [];
  for (const collection of collections) {
    const written = await appendEventIn(
      tx,
      deps,
      auth,
      {
        roomId: input.roomId,
        // The agent's event carries the id the admin sent, which a resend matches; these follow it, never resent alone.
        eventId: uuidv7(deps.clock.now()),
        type,
        author: { type: "user", id: auth.userId },
        payload: {
          collectionId: collection.collectionId,
          name: collection.name,
          agentId: input.agentId,
          ...(collection.permissionsVersion === undefined ? {} : { permissionsVersion: collection.permissionsVersion }),
        },
      },
      // Decided with the agent's event, under this lock.
      { authorize: async () => ok(undefined) },
    );
    if (written.ok) seqs.push(written.value.event.seq);
  }
  return seqs;
}
