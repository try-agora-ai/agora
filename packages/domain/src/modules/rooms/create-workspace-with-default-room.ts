import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { canJoin } from "../policy/index.ts";
import { insertMember, insertRoom } from "./rooms.repo.ts";

// The founder's proposal in #115; an admin of the Room can rename it like any other.
const DEFAULT_ROOM_NAME = "General";

/**
 * Writes the default Room of the workspace being created, with its Owner as admin, in the transaction that creates
 * the workspace: nobody else can see the workspace yet, so there is nothing to lock (ADR-0029).
 */
export async function startDefaultRoom(tx: Tx, deps: Pick<Deps, "clock">, auth: AuthContext): Promise<string> {
  // Every entry into a Room goes through canJoin (#14), the Owner's into the default Room too, which has no Collection.
  const entry = canJoin(
    { workspaceId: auth.workspaceId, membership: null, access: { role: "owner", grantedCollectionIds: [] } },
    { workspaceId: auth.workspaceId, entryRequirement: [] },
  );
  if (!entry.allowed) throw new Error(`The Owner of a new workspace cannot join its default Room: ${entry.reason}`);
  const now = deps.clock.now();
  const room = await insertRoom(tx, auth, {
    id: uuidv7(now),
    name: DEFAULT_ROOM_NAME,
    createdAt: now,
    isDefault: true,
  });
  await insertMember(tx, auth, {
    id: uuidv7(now),
    roomId: room.id,
    userId: auth.userId,
    role: "admin",
    status: "active",
    createdAt: now,
  });
  return room.id;
}
