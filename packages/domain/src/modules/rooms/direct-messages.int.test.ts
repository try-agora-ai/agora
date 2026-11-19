import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { listDirectMessages, openDirectMessage } from "./direct-messages.ts";

// ADR-0135: the pair decides which direct message two people of a workspace share, in the database: a direct message
// is never written twice for a pair, and never takes a third person.

const ana = { subject: "google-ana", email: "ana@acme.test", name: "Ana" };
const bia = { subject: "google-bia", email: "bia@acme.test", name: "Bia" };
const caio = { subject: "google-caio", email: "caio@acme.test", name: "Caio" };

// fails if: openings at once, from both sides, write more than one direct message for the pair, or one of them fails
it("twenty openings at once, from both sides, make one direct message", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const other = await personIn(deps, owner.auth.workspaceId, bia, "member");

  const opened = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0
        ? openDirectMessage(deps, owner.auth, { userId: other.auth.userId })
        : openDirectMessage(deps, other.auth, { userId: owner.auth.userId }),
    ),
  );

  expect(opened.filter((result) => !result.ok)).toEqual([]);
  const ids = new Set(opened.flatMap((result) => (result.ok ? [result.value.directMessage.id] : [])));
  expect(ids.size).toBe(1);
  expect(opened.filter((result) => result.ok && result.value.created)).toHaveLength(1);
  expect((await listDirectMessages(deps, owner.auth)).map((each) => each.id)).toEqual([...ids]);
});

// fails if: the database lets anyone but the pair into a direct message, also once one of the two left it or by moving
// a participation to another person, so a later code path could let a third person read it
it("the database refuses anyone but the pair in a direct message", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const other = await personIn(deps, owner.auth.workspaceId, bia, "member");
  const third = await personIn(deps, owner.auth.workspaceId, caio, "member");
  const opened = await openDirectMessage(deps, owner.auth, { userId: other.auth.userId });
  if (!opened.ok) throw new Error(opened.error.code);
  const roomId = opened.value.directMessage.id;
  const sql = (text: string, values: unknown[]) => deps.db.$client.query(text, values);
  const enter = () =>
    sql(
      `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
       values (gen_random_uuid(), $1, $2, $3, 'member', 'active', now())`,
      [owner.auth.workspaceId, roomId, third.auth.userId],
    );

  await expect(enter()).rejects.toThrow("a direct message has only its two people");
  await sql("update room_member set status = 'removed', removed_at = now() where room_id = $1 and user_id = $2", [
    roomId,
    other.auth.userId,
  ]);
  await expect(enter()).rejects.toThrow("a direct message has only its two people");
  const moving = sql("update room_member set user_id = $1 where room_id = $2 and user_id = $3", [
    third.auth.userId,
    roomId,
    owner.auth.userId,
  ]);
  await expect(moving).rejects.toThrow("a direct message has only its two people");
});

// fails if: a direct message can be written without its pair, or a Room with one, so the pair would not decide
it("the database refuses a direct message without its pair and a Room with one", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const insert = (kind: string, key: string | null) =>
    deps.db.$client.query(
      `insert into room (id, workspace_id, name, created_by, created_at, kind, direct_key)
       values (gen_random_uuid(), $1, '', $2, now(), $3, $4)`,
      [owner.auth.workspaceId, owner.auth.userId, kind, key],
    );

  await expect(insert("direct", null)).rejects.toThrow("room_direct_key_check");
  await expect(insert("room", "a:b")).rejects.toThrow("room_direct_key_check");
});
