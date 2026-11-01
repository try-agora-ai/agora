import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { toolRefusalInRoom } from "../policy/index.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";
import { listToolRecords } from "./tools.repo.ts";

/**
 * #667: the names of the Tools among `toolIds` that the steps of a reply in the Room may name: active, and of an
 * audience the Room has now, the workspace or one of its Collections, by the rule of the run (ADR-0064). A Tool of a
 * Collection the Room no longer uses is left out, as its readers may not have access to it.
 */
export async function namesOfToolsInRoom(
  db: Db | Tx,
  auth: AuthContext,
  roomId: string,
  toolIds: string[],
): Promise<Map<string, string>> {
  if (toolIds.length === 0) return new Map();
  const roomCollectionIds = (await listRoomCollectionRecords(db, auth, roomId)).map((each) => each.collectionId);
  const seen = (await listToolRecords(db, auth)).filter(
    (record) =>
      toolIds.includes(record.id) &&
      // Only the audience decides here: a Tool that needs reconnecting was still called, and its name is no secret.
      toolRefusalInRoom({
        tool: { status: "active", audienceCollectionId: record.audienceCollectionId, needsReconnecting: false },
        agentHasTool: true,
        agentActive: true,
        collectionIds: roomCollectionIds,
      }) === null,
  );
  return new Map(seen.map((record) => [record.id, record.name]));
}
