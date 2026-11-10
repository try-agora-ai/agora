import type { MemoryKind } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { canRecallMyRoomMemory } from "../policy/index.ts";
import { listRoomIdsOfPerson, requireRoomAccess } from "../rooms/index.ts";
import { readMemoryAccess } from "./memory-access.ts";
import { type RecalledMemory, readMemoryItems } from "./recall-memory.ts";

/** ADR-0112/0116: membership and primary sources belong to one current snapshot, never a personal copy. */
export async function recallMyRoomsMemory(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { query?: string; kind?: MemoryKind } = {},
  transaction?: Tx,
): Promise<{ items: RecalledMemory[]; roomIds: string[] }> {
  const read = async (tx: Tx) => {
    const roomIds: string[] = [];
    const items: RecalledMemory[] = [];
    for (const roomId of await listRoomIdsOfPerson(tx, auth, auth.userId, "active")) {
      const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, roomId, canRecallMyRoomMemory);
      if (!access.ok) continue;
      roomIds.push(roomId);
      const memory = await readMemoryAccess(tx, deps.logger, auth, roomId);
      if (!memory.ok || !memory.value.memoryEnabled) continue;
      const recalled = await readMemoryItems(tx, auth, deps.clock.now(), { ...input, roomId });
      items.push(
        ...recalled.filter((item) => ["decision", "commitment"].includes(item.kind) && item.status !== "superseded"),
      );
    }
    return { items, roomIds };
  };
  return transaction
    ? read(transaction)
    : deps.db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
}
