import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { holdingAgentToolAccess, holdingRoom, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, linearTool, toolServerFor } from "../../testing/tools.ts";
import {
  changeWorkspaceRole,
  classifyToolOperations,
  listRoomTools,
  listToolAccessLevels,
  runToolIds,
  setAgentToolAccess,
} from "../library/index.ts";
import { findPermissionsVersion, listApprovalEntries, listRoomEvents, postMessage } from "../rooms/index.ts";
import { findApproval } from "./approvals.repo.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { listUnapprovedWrites } from "./list-unapproved-writes.ts";
import { findRun } from "./runs.repo.ts";

// ADR-0168: an agent's access level on each Tool, against Postgres and the fake Linear on the network. A Tool connected
// after the agent exists is the agent's at "Read and write".

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/** Ada's Room with Atlas, and the Linear Tool connected after Atlas, which no version of Atlas chose. */
async function atlasWithNewLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const toolId = await linearTool(deps, owner, linear, { token: TOKEN });
  return { deps, linear, owner, roomId, agentId, toolId, requestSeq };
}

async function offered(deps: TestDeps, owner: AuthContext, room: { roomId: string; agentId: string; runId: string }) {
  const run = await findRun(deps.db, owner, room.runId);
  if (!run) throw new Error("no run");
  const toolIds = await runToolIds(deps.db, owner, run.agentVersionId);
  return deps.db.transaction((tx) => listRoomTools(tx, owner, room.roomId, room.agentId, toolIds));
}

/** A new message of the Owner asking Atlas again, for a new run. */
async function askAgain(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const text = "@Atlas file it again";
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

const requestOf = async (deps: TestDeps, owner: AuthContext, roomId: string, approvalId: string) => {
  const log = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.find((each) => each.type === "approval.requested" && each.payload.approvalId === approvalId);
};

// fails if: a new Tool is not the existing agents' at "Read and write", a plain write there waits for a person, skips
// the execution's checks, calls the Tool other than once, or leaves no audit an Owner can read
it("a Tool connected after the agent is its at Read and write: a write runs without asking, once, and is audited", async () => {
  const room = await atlasWithNewLinear();
  const levels = await listToolAccessLevels(room.deps, room.owner, { toolId: room.toolId });
  expect(levels.ok && levels.value.map((each) => [each.agent.name, each.level])).toEqual([["Atlas", "read_write"]]);

  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });

  const row = await findApproval(room.deps.db, room.owner, asked.approvalId);
  expect(row?.status).toBe("approved");
  expect(row?.decidedBy).toBe(room.owner.userId);
  expect(row?.ruleId).toBeNull();
  const request = await requestOf(room.deps, room.owner, room.roomId, asked.approvalId);
  expect(request?.type === "approval.requested" && request.payload.byLevel).toEqual({ grantedBy: room.owner.userId });
  expect(room.deps.runLauncher.decisions).toContainEqual({ runId: asked.runId, approvalId: asked.approvalId });
  expect(await listApprovalEntries(room.deps.db, room.owner, asked.runId)).toEqual([
    { type: "approval.auto_approved", actorId: room.owner.userId, roomId: room.roomId },
  ]);
  const done = await executeAction(room.deps, room.owner, {
    runId: asked.runId,
    approvalId: asked.approvalId,
    permissionsVersion: (await findPermissionsVersion(room.deps.db, room.owner, room.roomId)) ?? -1,
  });
  expect(done.ok).toBe(true);
  expect(room.linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(1);
  const audit = await listUnapprovedWrites(room.deps, room.owner, room.toolId);
  expect(audit.ok && audit.value.map((each) => [each.agentId, each.operation, each.status])).toEqual([
    [room.agentId, "create_issue", "executed"],
  ]);
});

// fails if: a sensitive operation runs without a person's approval at "Read and write", or an Owner cannot correct the
// class the list gave it
it("a sensitive operation asks a person even at Read and write, after an Owner corrects its class", async () => {
  const room = await atlasWithNewLinear();
  const corrected = await classifyToolOperations(room.deps, room.owner, {
    toolId: room.toolId,
    operations: [{ name: "create_issue", access: "sensitive" }],
  });
  expect(corrected.ok && corrected.value.operations.find((each) => each.name === "create_issue")).toMatchObject({
    access: "sensitive",
    classifiedBy: "owner",
  });

  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });

  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("pending");
  expect(room.linear.calls).toEqual([]);
});

// fails if: "Ask for approval" lets a write run without a person, or "Read only" still offers a write to the run
it("at Ask for approval a write waits for a person, and at Read only the run is not offered it", async () => {
  const room = await atlasWithNewLinear();
  const narrowed = await setAgentToolAccess(room.deps, room.owner, { ...room, level: "ask" });
  expect(narrowed.ok).toBe(true);
  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("pending");

  const readOnly = await setAgentToolAccess(room.deps, room.owner, { ...room, level: "read_only" });
  expect(readOnly.ok).toBe(true);
  const [linearTool] = await offered(room.deps, room.owner, { ...room, runId: asked.runId });
  expect(linearTool?.level).toBe("read_only");
  expect(linearTool?.operations.map((each) => [each.name, each.access])).toEqual([
    ["get_issue", "read"],
    ["list_issues", "read"],
  ]);
});

// fails if: a write still runs in the name of an Owner who set the level and is no longer an Owner
it("a write asks again once whoever set Read and write is no longer an Owner", async () => {
  const room = await atlasWithNewLinear();
  const { auth: bea_ } = await personIn(room.deps, room.owner.workspaceId, bea, "owner");
  const set = await setAgentToolAccess(room.deps, bea_, { ...room, level: "read_write" });
  expect(set.ok).toBe(true);
  const demoted = await changeWorkspaceRole(room.deps, room.owner, { userId: bea_.userId, role: "member" });
  expect(demoted.ok).toBe(true);

  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });

  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("pending");
});

// fails if: an Owner of another workspace, or a member, reads or sets an agent's level on a Tool
it("a member and an Owner of another workspace neither read nor set the levels", async () => {
  const room = await atlasWithNewLinear();
  const { auth: member } = await personIn(room.deps, room.owner.workspaceId, bea, "member");
  const { auth: outsider } = await ownerOfNewWorkspace(room.deps, bob);

  for (const auth of [member, outsider]) {
    expect(await listToolAccessLevels(room.deps, auth, { toolId: room.toolId })).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await setAgentToolAccess(room.deps, auth, { ...room, level: "ask" })).toEqual({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await listUnapprovedWrites(room.deps, auth, room.toolId)).toEqual({
      ok: false,
      error: { code: "tool_not_found" },
    });
  }
  const levels = await listToolAccessLevels(room.deps, room.owner, { agentId: room.agentId });
  expect(levels.ok && levels.value.map((each) => each.level)).toEqual(["read_write"]);
});

// fails if: "Always allow" is made for a sensitive operation, or a rule made while the operation was a plain write
// still approves it once an Owner marks it sensitive (ADR-0168)
it("Always allow never approves a sensitive operation, made before or after it became sensitive", async () => {
  const room = await atlasWithNewLinear();
  await setAgentToolAccess(room.deps, room.owner, { ...room, level: "ask" });
  const first = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const ruled = await decideApproval(room.deps, room.owner, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "everywhere",
  });
  expect(ruled.ok).toBe(true);
  await classifyToolOperations(room.deps, room.owner, {
    toolId: room.toolId,
    operations: [{ name: "create_issue", access: "sensitive" }],
  });

  const again = await askAgain(room.deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(room.deps, room.owner, { ...room, triggerSeq: again, args: ISSUE });

  expect((await findApproval(room.deps.db, room.owner, second.approvalId))?.status).toBe("pending");
  expect(
    await decideApproval(room.deps, room.owner, {
      roomId: room.roomId,
      approvalId: second.approvalId,
      eventId: randomUUID(),
      decision: "approve",
      alwaysAllow: "room",
    }),
  ).toEqual({ ok: false, error: { code: "cannot_make_approval_rule" } });
});

// fails if: a write the level approved still runs after its ground is gone before the execution: the operation marked
// sensitive, or the agent narrowed to Ask for approval (ADR-0168)
it.each([
  ["the operation marked sensitive", "sensitive"],
  ["the agent narrowed to Ask for approval", "ask"],
] as const)("a write the level approved does not run once %s before it runs", async (_, change) => {
  const room = await atlasWithNewLinear();
  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("approved");
  if (change === "sensitive") {
    await classifyToolOperations(room.deps, room.owner, {
      toolId: room.toolId,
      operations: [{ name: "create_issue", access: "sensitive" }],
    });
  } else {
    await setAgentToolAccess(room.deps, room.owner, { ...room, level: "ask" });
  }

  const done = await executeAction(room.deps, room.owner, {
    runId: asked.runId,
    approvalId: asked.approvalId,
    permissionsVersion: (await findPermissionsVersion(room.deps.db, room.owner, room.roomId)) ?? -1,
  });

  expect(done.ok).toBe(true);
  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("not_allowed");
  expect(room.linear.calls).toEqual([]);
});

// fails if: an Owner's correction to sensitive that lands while the execution decides is not held back until the
// execution has decided, so the write runs on a class that no longer holds (ADR-0168)
it("a correction to sensitive made while the execution decides waits for it, and never slips in between", async () => {
  const room = await atlasWithNewLinear();
  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const permissionsVersion = (await findPermissionsVersion(room.deps.db, room.owner, room.roomId)) ?? -1;
  let correctedWhileDeciding = false;

  const [executed, corrected] = await holdingAgentToolAccess(room, async () => {
    // The execution takes the operation's row, reads its class, and waits at the agent's level, held here.
    const execution = await startAndWait(1, () =>
      executeAction(room.deps, room.owner, { runId: asked.runId, approvalId: asked.approvalId, permissionsVersion }),
    );
    let done = false;
    const correction = await startAndWait(2, () =>
      classifyToolOperations(room.deps, room.owner, {
        toolId: room.toolId,
        operations: [{ name: "create_issue", access: "sensitive" }],
      }).finally(() => {
        done = true;
      }),
    );
    // Still deciding: a correction that did not wait for the operation's row is already done here.
    correctedWhileDeciding = done;
    return [execution.pending, correction.pending] as const;
  });

  expect(correctedWhileDeciding).toBe(false);
  expect((await executed).ok).toBe(true);
  expect((await corrected).ok).toBe(true);
  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("executed");
  expect(room.linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(1);
});

// fails if: the execution and a demotion of the Owner who set the level, who is in the Room, take the Room and that
// Owner's row in opposite orders, so one waits for the other and Postgres aborts one of them (ADR-0026, ADR-0168)
it("demoting the Owner who set the level while the write is about to run deadlocks neither", async () => {
  const room = await atlasWithNewLinear();
  // Bea, active in the Room, made an Owner, sets the level.
  const member = await memberOfRoom(room.deps, room.owner, room.roomId, bea);
  const promoted = await changeWorkspaceRole(room.deps, room.owner, { userId: member.userId, role: "owner" });
  expect(promoted.ok).toBe(true);
  const bea_ = { ...member, role: "owner" as const };
  await setAgentToolAccess(room.deps, bea_, { ...room, level: "read_write" });
  const asked = await askApproval(room.deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const permissionsVersion = (await findPermissionsVersion(room.deps.db, room.owner, room.roomId)) ?? -1;

  const [executed, demoted] = await holdingRoom(room.roomId, async () => {
    const execution = await startAndWait(1, () =>
      executeAction(room.deps, room.owner, { runId: asked.runId, approvalId: asked.approvalId, permissionsVersion }),
    );
    const demotion = await startAndWait(2, () =>
      changeWorkspaceRole(room.deps, room.owner, { userId: bea_.userId, role: "member" }),
    );
    return [execution.pending, demotion.pending] as const;
  });

  expect((await executed).ok).toBe(true);
  expect((await demoted).ok).toBe(true);
  expect((await findApproval(room.deps.db, room.owner, asked.approvalId))?.status).toBe("executed");
});
