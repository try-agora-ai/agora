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

// fails if: the database lets a third person into a direct message, so a later code path could make it a group
it("the database refuses a third person in a direct message", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ana);
  const other = await personIn(deps, owner.auth.workspaceId, bia, "member");
  const third = await personIn(deps, owner.auth.workspaceId, caio, "member");
  const opened = await openDirectMessage(deps, owner.auth, { userId: other.auth.userId });
  if (!opened.ok) throw new Error(opened.error.code);

  const entering = deps.db.$client.query(
    `insert into room_member (id, workspace_id, room_id, user_id, role, status, created_at)
     values (gen_random_uuid(), $1, $2, $3, 'member', 'active', now())`,
    [owner.auth.workspaceId, opened.value.directMessage.id, third.auth.userId],
  );

  await expect(entering).rejects.toThrow("a direct message has two people");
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
