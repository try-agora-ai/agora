import { expect, it } from "vitest";
import { ok } from "../../platform/result.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { signIn } from "../../testing/sign-in.ts";
import { resolveViewer } from "../identity/index.ts";
import { appendEvent } from "./append-event.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { listRoomEvents } from "./list-room-events.ts";

/** These tests write to the log directly: the permission of each operation is decided by its use case. */
const anyone = { authorize: async () => ok(undefined) };

const ada = { subject: "google-ada", email: "ada@example.com", name: "Ada" };

async function roomWithMessages(count: number) {
  const deps = makeTestDeps();
  const headers = await signIn(deps, "google", ada);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!created.ok) throw new Error(created.error.code);
  const auth = (await resolveViewer(deps, headers))?.auth;
  if (!auth) throw new Error("the Owner must act in their workspace");
  const room = await createRoom(deps, auth, { name: "Product launch" });
  if (!room.ok) throw new Error(room.error.code);
  for (let n = 1; n <= count; n++) {
    const stored = await appendEvent(
      deps,
      auth,
      {
        roomId: room.value.id,
        eventId: `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`,
        type: "message.posted",
        author: { type: "user", id: auth.userId },
        payload: { text: `message ${n}` },
      },
      anyone,
    );
    if (!stored.ok) throw new Error(stored.error.code);
  }
  const seqs = async (page: { after?: number; before?: number; limit: number }) => {
    const read = await listRoomEvents(deps, auth, { roomId: room.value.id, ...page });
    if (!read.ok) throw new Error(read.error.code);
    return read.value.events.map((event) => event.seq);
  };
  return { seqs };
}

// fails if: `after` brings the events before the seq instead of the ones after it, or skips the first of them
it("after gives the events right after the seq, in ascending order, up to the limit", async () => {
  const { seqs } = await roomWithMessages(12);

  expect(await seqs({ after: 9, limit: 50 })).toEqual([10, 11, 12]);
  expect(await seqs({ after: 2, limit: 3 })).toEqual([3, 4, 5]);
  expect(await seqs({ after: 12, limit: 50 })).toEqual([]);
});

// fails if: `before` brings the events after the seq, or the oldest of the page instead of the closest ones
it("before gives the events right before the seq, in ascending order, up to the limit", async () => {
  const { seqs } = await roomWithMessages(12);

  expect(await seqs({ before: 10, limit: 3 })).toEqual([7, 8, 9]);
  expect(await seqs({ before: 3, limit: 50 })).toEqual([1, 2]);
});
