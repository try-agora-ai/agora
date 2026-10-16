import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { signIn } from "../../testing/sign-in.ts";
import { testWorker } from "../../testing/worker.ts";
import { resolveViewer } from "../identity/index.ts";
import { createRoom } from "./create-room.ts";
import { createWorkspaceWithDefaultRoom } from "./create-workspace-with-default-room.ts";
import { listRooms } from "./list-rooms.ts";

const ada = { subject: "google-ada", email: "ada@example.com", name: "Ada" };

async function ownerAuth(deps: ReturnType<typeof makeTestDeps>) {
  const headers = await signIn(deps, "google", ada);
  const viewer = await resolveViewer(deps, headers);
  if (!viewer) throw new Error("no viewer after signing in");
  const created = await createWorkspaceWithDefaultRoom(deps, viewer, { name: "Acme" });
  if (!created.ok) throw new Error(created.error.code);
  const auth = (await resolveViewer(deps, headers))?.auth;
  if (!auth) throw new Error("the Owner must act in their workspace");
  return auth;
}

/** Rows of a table in one workspace: a Room without an admin is not visible through any use case. */
async function countInWorkspace(table: "room" | "room_member", workspaceId: string): Promise<number> {
  const { rows } = await testWorker().db.$client.query<{ count: string }>(
    `select count(*) from ${table} where workspace_id = $1`,
    [workspaceId],
  );
  return Number(rows[0]?.count);
}

// fails if: the Room and its admin are not written in one transaction, leaving a Room without an admin
it("when writing the admin fails, the Room is not created either", async () => {
  const deps = makeTestDeps();
  const auth = await ownerAuth(deps);
  const client = await testWorker().db.$client.connect();
  try {
    await client.query(`
      create function reject_room_member() returns trigger language plpgsql as $$
      begin raise exception 'room_member rejected by the test'; end $$;
      create trigger reject_room_member before insert on room_member
      for each row execute function reject_room_member();
    `);

    await expect(createRoom(deps, auth, { name: "Product launch" })).rejects.toThrow();

    // Only the workspace's default Room and its admin, written when the workspace was created (#115).
    expect(await countInWorkspace("room", auth.workspaceId)).toBe(1);
    expect(await countInWorkspace("room_member", auth.workspaceId)).toBe(1);
    expect(deps.logger.lines.filter((line) => line.msg === "room created")).toEqual([]);
  } finally {
    await client.query("drop trigger if exists reject_room_member on room_member");
    await client.query("drop function if exists reject_room_member()");
    client.release();
  }
});

// fails if: a blank or too long name is written when the use case is called without the HTTP contract
it.each([
  { input: " \t ", code: "room_name_required" },
  { input: "y".repeat(81), code: "room_name_too_long" },
])("createRoom refuses $code without creating anything", async ({ input, code }) => {
  const deps = makeTestDeps();
  const auth = await ownerAuth(deps);

  const result = await createRoom(deps, auth, { name: input });

  expect(result).toEqual({ ok: false, error: { code } });
  // Only the workspace's default Room (#115).
  expect((await listRooms(deps, auth)).map((room) => room.name)).toEqual(["General"]);
});
