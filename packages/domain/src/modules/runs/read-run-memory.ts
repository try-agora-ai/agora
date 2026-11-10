import type { MemoryKind } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { isAgoraAgent } from "../agents/index.ts";
import { type RecalledMemory, recallMemory, recallMyRoomsMemory } from "../memory/index.ts";
import { canReadConversation } from "../policy/index.ts";
import { requireRoomAccess } from "../rooms/index.ts";
import type { RunRecord } from "./runs.repo.ts";

/** ADR-0112: the cross-Room scope exists only for Metis in the requester's own conversation. */
export async function readRunMemory(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  run: RunRecord,
  input: { query?: string; kind?: MemoryKind; includeHistory?: boolean } = {},
  tx?: Tx,
): Promise<{ items: RecalledMemory[]; myRoomIds?: string[] }> {
  if (await isAgoraAgent(tx ?? deps.db, auth, run.agentId)) {
    const access = await requireRoomAccess(
      { db: tx ?? deps.db, logger: deps.logger },
      auth,
      run.roomId,
      canReadConversation,
    );
    if (!access.ok || run.requestedBy !== auth.userId) return { items: [], myRoomIds: [] };
    const current = await recallMyRoomsMemory(deps, auth, input, tx);
    return { items: current.items, myRoomIds: current.roomIds };
  }
  const current = await recallMemory(deps, auth, { ...input, roomId: run.roomId, upTo: run.triggerSeq }, tx);
  return { items: current.ok ? current.value : [] };
}
