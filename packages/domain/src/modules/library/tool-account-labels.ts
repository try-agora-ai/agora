import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findActiveRole } from "../identity/index.ts";
import { canManageTools, canUseToolInRoom } from "../policy/index.ts";
import { listRoomCollectionRecords } from "./room-collections.repo.ts";
import { listToolRecords } from "./tools.repo.ts";

/** Public account labels for an already authorized Room read; never credentials or vault access. */
export async function toolAccountLabels(tx: Tx, auth: AuthContext, roomId: string, toolIds: string[]) {
  if (toolIds.length === 0) return new Map<string, string>();
  const role = await findActiveRole(tx, auth, auth.userId);
  if (!role) return new Map<string, string>();
  const owner = canManageTools({ role });
  const roomCollectionIds = (await listRoomCollectionRecords(tx, auth, roomId)).map((each) => each.collectionId);
  const tools = await listToolRecords(tx, auth);
  return new Map(
    tools
      .filter(
        (tool) =>
          toolIds.includes(tool.id) &&
          (owner ||
            canUseToolInRoom({
              tool: {
                status: "active",
                audienceCollectionId: tool.audienceCollectionId,
                needsReconnecting: tool.needsReconnectingGrant === tool.credentialGrant,
              },
              agentHasTool: true,
              agentActive: true,
              collectionIds: roomCollectionIds,
            })),
      )
      .map((tool) => [tool.id, tool.accountName]),
  );
}
