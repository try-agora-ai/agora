import type { Deps } from "../../deps.ts";
import { hasModelCredits } from "../billing/index.ts";
import { dangerouslyFindCheckpointRooms, findRoomMemoryFacts, listEvents } from "../rooms/index.ts";
import type { MemorySystemActor } from "./admit-room-memory.ts";
import { latestCheckpoint } from "./checkpoint.repo.ts";
import { checkpointDelay } from "./checkpoint-timing.ts";
import { readMaintenance } from "./maintenance.repo.ts";
import { checkpointNeedsRebuild } from "./room-checkpoint.ts";

/**
 * #1338: how long a Room whose workspace is out of credits (with the switch on) waits before it is inspected again: the
 * workflow sleeps at most a minute at a time, and the memory catches up once credits came in.
 */
const OUT_OF_CREDITS_DELAY_MS = 60_000;

/** Routing data only; no Room text may enter a workflow history. */
export async function inspectRoomCheckpoint(deps: Pick<Deps, "db" | "clock" | "billing">, actor: MemorySystemActor) {
  const facts = await findRoomMemoryFacts(deps.db, actor, actor.roomId);
  if (!facts || facts.archived || facts.kind !== "room") return null;
  const previous = await latestCheckpoint(deps.db, actor, actor.roomId);
  const invalid =
    !!previous &&
    (!!previous.invalidatedAt ||
      (await checkpointNeedsRebuild(deps.db, actor, deps.clock.now(), previous.memoryState)));
  const cursor = invalid ? 0 : (previous?.throughSeq ?? 0);
  const pending = [];
  let after = cursor;
  while (after < facts.lastSeq) {
    const page = await listEvents(deps.db, actor, {
      roomId: actor.roomId,
      after,
      before: facts.lastSeq + 1,
      limit: 500,
    });
    if (!page.length) break;
    pending.push(...page.filter((event) => event.type === "message.posted"));
    after = page.at(-1)?.seq ?? facts.lastSeq;
  }
  if (!pending.length && !invalid) return null;
  const first = pending[0]?.createdAt.getTime() ?? deps.clock.now().getTime();
  const last = pending.at(-1)?.createdAt.getTime() ?? first;
  const delayMs = invalid
    ? 0
    : checkpointDelay(
        {
          messages: pending.length,
          tokens: pending.reduce(
            (sum, event) => sum + (event.type === "message.posted" ? Math.ceil(event.payload.text.length / 4) : 0),
            0,
          ),
          firstAt: first,
          lastAt: last,
          publishedAt: previous?.createdAt.getTime() ?? null,
        },
        deps.clock.now().getTime(),
      );
  // #1338: the memory's calls pause out of credits; the delay holds the work until they come in.
  const paused = !(await hasModelCredits(deps, actor));
  return {
    throughSeq: facts.lastSeq,
    maintenanceThroughSeq: (await readMaintenance(deps.db, actor, actor.roomId))?.processedThroughSeq ?? 0,
    delayMs: paused ? Math.max(delayMs, OUT_OF_CREDITS_DELAY_MS) : delayMs,
  };
}

export async function discoverRoomCheckpoints(deps: Pick<Deps, "db" | "clock" | "billing">, after?: string) {
  const page = await dangerouslyFindCheckpointRooms(deps.db, after, 100);
  const rooms = [];
  for (const target of page) {
    const actor: MemorySystemActor = { type: "room_memory", workspaceId: target.workspaceId, roomId: target.roomId };
    if (await inspectRoomCheckpoint(deps, actor))
      rooms.push({ workspaceId: target.workspaceId, roomId: target.roomId });
  }
  return { rooms, after: page.length === 100 ? page.at(-1)?.roomId : undefined };
}
