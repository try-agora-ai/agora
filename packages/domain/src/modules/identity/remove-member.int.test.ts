import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { createRoom, listRooms } from "../rooms/index.ts";
import { listMembers } from "./list-members.ts";
import { removeMember } from "./remove-member.ts";
import { resolveViewer } from "./resolve-viewer.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const namesIn = async (deps: ReturnType<typeof makeTestDeps>, auth: Parameters<typeof listMembers>[1]) => {
  const result = await listMembers(deps, auth);
  return result.ok ? result.value.members.map((member) => member.name) : result.error.code;
};

// fails if: a removed person keeps a working session, or stays in the list of people
it("a removed member is signed out on the next request and leaves the list of people", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");

  const result = await removeMember(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await resolveViewer(deps, member.headers)).toBeNull();
  expect(await namesIn(deps, owner.auth)).toEqual(["Ada"]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "audit",
      action: "member.removed",
      actorId: `user_${owner.auth.userId}`,
      subjectId: `user_${member.auth.userId}`,
      at: "2026-01-01T00:00:00.000Z",
    }),
  );
});

// fails if: the database refuses to remove a person who belongs to a Room of the workspace
it("a member who created a Room can be removed, and leaves the Room with the workspace", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const room = await createRoom(deps, member.auth, { name: "Planning" });
  expect(room.ok).toBe(true);

  const result = await removeMember(deps, owner.auth, { userId: member.auth.userId });

  expect(result).toEqual({ ok: true, value: null });
  expect(await listRooms(deps, member.auth)).toEqual([]);
});

// fails if: the only Owner can remove themselves and leave the workspace without an Owner
it("removing the only Owner is refused with last_owner, and their session keeps working", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);

  const result = await removeMember(deps, owner.auth, { userId: owner.auth.userId });

  expect(result).toEqual({ ok: false, error: { code: "last_owner" } });
  expect((await resolveViewer(deps, owner.headers))?.auth).toEqual(owner.auth);
});

// fails if: a member removes someone, or an Owner of another workspace reaches a person of this one
it("a member gets forbidden and an Owner of another workspace gets member_not_found; nobody leaves", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const member = await personIn(deps, owner.auth.workspaceId, grace, "member");
  const outsider = await ownerOfNewWorkspace(deps, linus, "Globex");

  const byMember = await removeMember(deps, member.auth, { userId: owner.auth.userId });
  const byOutsider = await removeMember(deps, outsider.auth, { userId: member.auth.userId });

  expect(byMember).toEqual({ ok: false, error: { code: "forbidden" } });
  expect(byOutsider).toEqual({ ok: false, error: { code: "member_not_found" } });
  expect(await namesIn(deps, owner.auth)).toEqual(["Ada", "Grace"]);
});
