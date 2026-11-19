import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import type { readPropagationAudience } from "../library/index.ts";
import { canDistributeMemory } from "../policy/index.ts";
import { requireRoomAccess } from "../rooms/index.ts";

export type PropagationAudience = Awaited<ReturnType<typeof readPropagationAudience>>;

export async function distributionAllowed(
  db: Db | Tx,
  deps: Pick<Deps, "logger">,
  scope: WorkspaceScope,
  audience: PropagationAudience,
  input: { roomId: string; collectionIds: string[]; destinationId: string },
) {
  const recipients = audience.readers.get(input.destinationId);
  if (!recipients) return false;
  const roomReaders: string[] = [];
  for (const person of recipients) {
    const access = await requireRoomAccess({ db, logger: deps.logger }, person, input.roomId);
    if (access.ok && access.value.kind === "room" && person.workspaceId === scope.workspaceId)
      roomReaders.push(person.userId);
  }
  return canDistributeMemory({
    destinationReaders: recipients.map((person) => person.userId),
    sourceReaders: [
      roomReaders,
      ...input.collectionIds.map((id) => (audience.readers.get(id) ?? []).map((person) => person.userId)),
    ],
  });
}
