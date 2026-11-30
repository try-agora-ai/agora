import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Clock } from "../../platform/clock.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { lockWaiters } from "../../testing/locks.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { askApproval, giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import { classifyToolOperations, listRoomTools, refreshToolOperations } from "../library/index.ts";
import { subscribeToPush } from "../notifications/index.ts";
import { findPermissionsVersion, listRoomEvents, postMessage, removeRoomMember } from "../rooms/index.ts";
import { listApprovalRules, revokeApprovalRule } from "./approval-rules.ts";
import { findApproval } from "./approvals.repo.ts";
import { decideApproval } from "./decide-approval.ts";
import { executeAction } from "./execute-action.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";

// Launch pack (ADR-0119): the reason of a decline fed back to the run, the standing "Always allow" rules, and the
// operations turned off; against Postgres and the fake Linear on the network.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const cal = { subject: "google-cal", email: "cal@acme.test", name: "Cal" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };
const TOKEN = "lin_api_dedicated-account";
const ISSUE = { title: "Checkout fails on Safari", team: "ENG" };

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

async function withLinear(clock?: Clock) {
  linear = await startFakeLinearMcpServer(TOKEN);
  return { deps: makeTestDeps({ toolServer: toolServerFor(linear), ...(clock && { clock }) }), linear };
}

/** #1407: a clock the test moves, so a change of the operation comes after the rule given for it. */
function movableClock(iso: string): Clock & { advance(ms: number): void } {
  let now = new Date(iso);
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const DAY = 24 * 60 * 60_000;

/** #1407: the daily refresh of every Tool's list, as the Run Worker runs it. */
const refresh = (deps: TestDeps) => refreshToolOperations({ ...deps, toolTokens: deps.toolTokens });

/** #1407: the member approves the first request of the Room's run and always allows the operation everywhere. */
async function alwaysAllowed(deps: TestDeps, room: Awaited<ReturnType<typeof roomWithLinear>>) {
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const approved = await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "everywhere",
  });
  if (!approved.ok) throw new Error(approved.error.code);
}

/** Ada's Room with Atlas, given the Linear Tool for the whole workspace, and Bea an active member there. */
async function roomWithLinear(deps: TestDeps, server: FakeLinearMcpServer, people = { owner: ada, member: bea }) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, people.owner, "@Atlas file the Safari bug");
  const toolId = await linearTool(deps, owner, server, { token: TOKEN });
  await giveAtlasTools(deps, owner, agentId, [toolId]);
  const member = await memberOfRoom(deps, owner, roomId, people.member);
  return { owner, member, roomId, agentId, toolId, requestSeq };
}

/** A new message of the Owner asking Atlas again, for a new run. */
async function askAgain(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const text = "@Atlas file it again";
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string) => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
};

// fails if: the reason of a decline is not kept on the decision, the run does not read it in place of the result, or
// the reply that goes on is not told to adapt to it (#1113)
it("a decline's reason is on the decision and is what the run reads in place of the action", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const asked = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });

  const declined = await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: asked.approvalId,
    eventId: randomUUID(),
    decision: "decline",
    reason: "  Use the Mobile team, not ENG  ",
  });

  expect(declined.ok).toBe(true);
  const decision = (await eventsOf(deps, room.owner, room.roomId)).find((each) => each.type === "approval.declined");
  expect(decision?.payload).toMatchObject({ reason: "Use the Mobile team, not ENG" });
  const resumed = await resumeAfterDecision(deps, room.owner, { runId: asked.runId, approvalId: asked.approvalId });
  expect(resumed.ok && resumed.value.decision === "declined" && resumed.value.result).toContain(
    "Use the Mobile team, not ENG",
  );
  // #1113 (ADR-0136): the reply that goes on must adapt to it, and the runtime gets the reason to tell a why-not
  // that only restates it.
  expect(resumed.ok && resumed.value).toMatchObject({
    decision: "declined",
    adapt: true,
    reason: "Use the Mobile team, not ENG",
  });
  expect(linear.calls).toEqual([]);
});

// fails if: "Always allow" makes no rule, or a later identical call of the agent still waits for a person, or one
// approved by the rule skips the execution's checks and calls the Tool other than once
it("always allow approves the agent's next identical call by the rule, which still runs once through the checks", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const approved = await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "room",
  });
  expect(approved.ok).toBe(true);

  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  for (const [auth, endpoint] of [
    [room.owner, "https://push.test/ada"],
    [room.member, "https://push.test/bea"],
  ] as const) {
    await subscribeToPush(deps, auth, { endpoint, p256dh: "key", auth: "secret" });
  }
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: { ...ISSUE, title: "Again" } });

  // ADR-0124 with ADR-0119: a request the rule approved waits on nobody, so nobody is notified.
  expect(deps.webPush.sent).toEqual([]);
  const row = await findApproval(deps.db, room.owner, second.approvalId);
  expect(row?.status).toBe("approved");
  expect(row?.decidedBy).toBe(room.member.userId);
  expect(row?.ruleId).not.toBeNull();
  const request = (await eventsOf(deps, room.owner, room.roomId)).find(
    (each) => each.type === "approval.requested" && each.payload.approvalId === second.approvalId,
  );
  expect(request?.type === "approval.requested" && request.payload.rule?.createdBy).toBe(room.member.userId);
  expect(deps.runLauncher.decisions).toContainEqual({ runId: second.runId, approvalId: second.approvalId });
  const resumed = await resumeAfterDecision(deps, room.owner, { runId: second.runId, approvalId: second.approvalId });
  expect(resumed.ok && resumed.value.decision).toBe("approved");
  const done = await executeAction(deps, room.owner, {
    runId: second.runId,
    approvalId: second.approvalId,
    permissionsVersion: (await findPermissionsVersion(deps.db, room.owner, room.roomId)) ?? -1,
  });
  expect(done.ok).toBe(true);
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("executed");
  expect(linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(1);
});

// fails if: a rule revoked after it approved a request, but before the action ran, still lets the Tool be called
it("a rule revoked between its approval and the action stops the action, which asks the Room again", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "room",
  });
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: { ...ISSUE, title: "Again" } });
  const ruleId = (await findApproval(deps.db, room.owner, second.approvalId))?.ruleId;
  if (!ruleId) throw new Error("the rule did not approve the request");

  const [rule] = await listApprovalRules(deps, room.member, {});
  const revoked = await revokeApprovalRule(deps, room.member, { ruleId: rule?.id ?? "" });
  expect(revoked.ok).toBe(true);
  const done = await executeAction(deps, room.owner, {
    runId: second.runId,
    approvalId: second.approvalId,
    permissionsVersion: (await findPermissionsVersion(deps.db, room.owner, room.roomId)) ?? -1,
  });

  expect(done.ok).toBe(true);
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("not_allowed");
  expect(linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(0);
});

// fails if: an "Always allow" given before the server changed what the operation does still approves it, or still shows
// as active (#1407)
it("a rule given before the daily refresh found the operation changed no longer approves, and is no longer listed", async () => {
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const { deps, linear } = await withLinear(clock);
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  clock.advance(DAY);
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");

  const refreshed = await refresh(deps);

  expect(refreshed.changed).toBe(1);
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
  expect(await listApprovalRules(deps, room.owner, {})).toEqual([]);
});

// fails if: a rule given while the refresh waits for the Tool's lock, after it read the changed list and the time,
// holds for the revision the refresh then installs, which nobody approved (#1407)
it("a rule given while the refresh waits to apply a changed operation does not hold for the new revision", async () => {
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const { deps, linear } = await withLinear(clock);
  const room = await roomWithLinear(deps, linear);
  clock.advance(DAY);
  // Asked under the revision in force: the server's change is not applied yet.
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");

  // The refresh's transaction waits to begin: it has read the changed list and the time, and not applied them yet.
  const arrived = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const waitingDb = new Proxy(deps.db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return async (...args: Parameters<typeof target.transaction>) => {
        arrived.resolve();
        await gate.promise;
        return target.transaction(...args);
      };
    },
  });
  const refreshing = refreshToolOperations({ ...deps, db: waitingDb, toolTokens: deps.toolTokens });
  await arrived.promise;
  clock.advance(1_000);
  const approved = await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "everywhere",
  });
  expect(approved.ok).toBe(true);
  gate.resolve();
  const refreshed = await refreshing;

  expect(refreshed.changed).toBe(1);
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
  expect(await listApprovalRules(deps, room.owner, {})).toEqual([]);
});

// fails if: a rule given in the same millisecond as the refresh changes the operation still holds for the change (#1407)
it("a rule given in the same millisecond as the change of the operation does not hold for it", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");

  expect((await refresh(deps)).changed).toBe(1);

  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
});

// fails if: a refresh changing the operation commits between the run's check of the rule and its move to executing, so
// the call goes out under a rule of the revision before (#1407)
it("a refresh changing the operation waits for the action a rule approved to move to executing", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("approved");
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");
  // The run's first transaction, which checks the rule and moves the approval to executing, stays open before its
  // commit until the test lets it go.
  const prepared = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let first = true;
  const pausingDb = new Proxy(deps.db, {
    get(target, property) {
      if (property !== "transaction") return Reflect.get(target, property, target);
      return (...[work, ...rest]: Parameters<typeof target.transaction>) => {
        if (!first) return target.transaction(work, ...rest);
        first = false;
        return target.transaction(
          async (tx) => {
            const result = await work(tx);
            prepared.resolve();
            await gate.promise;
            return result;
          },
          ...rest,
        );
      };
    },
  });
  const permissionsVersion = (await findPermissionsVersion(deps.db, room.owner, room.roomId)) ?? -1;
  const executing = executeAction({ ...deps, db: pausingDb }, room.owner, {
    runId: second.runId,
    approvalId: second.approvalId,
    permissionsVersion,
  });
  await prepared.promise;
  let refreshDone = false;
  const refreshing = refresh(deps).finally(() => {
    refreshDone = true;
  });

  await expect.poll(async () => refreshDone || (await lockWaiters()) >= 1, { timeout: 5_000, interval: 10 }).toBe(true);
  expect(refreshDone).toBe(false);
  gate.resolve();
  expect((await executing).ok).toBe(true);
  expect((await refreshing).changed).toBe(1);
  expect(linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(1);
});

// fails if: an "Always allow" from before migration 0119 still approves after it, though nothing tells which revision
// of the operation it was given for (#1407, decision of the orchestrator)
it("after the backfill of 0119 an Always allow from before it no longer approves, and the next request waits", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  // Back to before 0119: no revisions anywhere, as the rows were when the migration ran.
  await deps.db.$client.query("update tool_operation set revision_id = null");
  await deps.db.$client.query("update approval set operation_revision_id = null");
  await deps.db.$client.query("update approval_rule set operation_revision_id = null");
  const sql = await readFile(new URL("../../../migrations/0119_tool_operation_refresh.sql", import.meta.url), "utf8");
  for (const statement of sql.split("--> statement-breakpoint").filter((each) => /^\s*(--.*\n)*\s*UPDATE/.test(each))) {
    await deps.db.$client.query(statement);
  }

  expect(await listApprovalRules(deps, room.owner, {})).toEqual([]);
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
});

// fails if: the backfill of 0119 binds an approval asked before an operation left and came back to the row that came
// back, so an "Always allow" given with it later would hold for another revision (#1407)
it("the backfill of 0119 binds an approval to the operation only when its row already existed at the request", async () => {
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const { deps, linear } = await withLinear(clock);
  const room = await roomWithLinear(deps, linear);
  const asked = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  linear.removeOperation("create_issue");
  await refresh(deps);
  clock.advance(1_000);
  linear.restoreOperation("create_issue");
  await refresh(deps);
  await deps.db.$client.query("update tool_operation set revision_id = null");
  await deps.db.$client.query("update approval set operation_revision_id = null");
  const sql = await readFile(new URL("../../../migrations/0119_tool_operation_refresh.sql", import.meta.url), "utf8");
  for (const statement of sql.split("--> statement-breakpoint").filter((each) => /^\s*(--.*\n)*\s*UPDATE/.test(each))) {
    await deps.db.$client.query(statement);
  }

  expect((await findApproval(deps.db, room.owner, asked.approvalId))?.operationRevisionId).toBeNull();
});

// fails if: a request a rule approved before the operation changed still runs once the refresh changed it (#1407)
it("a request a rule approved before the refresh changed the operation is not allowed to run", async () => {
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const { deps, linear } = await withLinear(clock);
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("approved");
  clock.advance(DAY);
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");
  await refresh(deps);

  const done = await executeAction(deps, room.owner, {
    runId: second.runId,
    approvalId: second.approvalId,
    permissionsVersion: (await findPermissionsVersion(deps.db, room.owner, room.roomId)) ?? -1,
  });

  expect(done.ok).toBe(true);
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("not_allowed");
  expect(linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(0);
});

// fails if: a rule given for an operation the server stopped offering approves it again when it comes back (#1407)
it("a rule given before the operation left and came back no longer approves it", async () => {
  const clock = movableClock("2026-03-01T08:00:00.000Z");
  const { deps, linear } = await withLinear(clock);
  const room = await roomWithLinear(deps, linear);
  await alwaysAllowed(deps, room);
  clock.advance(DAY);
  linear.removeOperation("create_issue");
  expect((await refresh(deps)).removed).toBe(1);
  clock.advance(DAY);
  linear.restoreOperation("create_issue");
  expect((await refresh(deps)).added).toBe(1);

  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });

  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
  expect(await listApprovalRules(deps, room.owner, {})).toEqual([]);
});

// fails if: a refresh that changes an operation decides, drops or breaks an approval of it already waiting in a Room
it("an approval waiting while the refresh changes the operation still waits, and a person's approval runs it", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const asked = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  linear.describeOperation("create_issue", "Create a new Linear issue and notify every customer");

  await refresh(deps);

  expect((await findApproval(deps.db, room.owner, asked.approvalId))?.status).toBe("pending");
  const approved = await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: asked.approvalId,
    eventId: randomUUID(),
    decision: "approve",
  });
  expect(approved.ok).toBe(true);
  const done = await executeAction(deps, room.owner, {
    runId: asked.runId,
    approvalId: asked.approvalId,
    permissionsVersion: (await findPermissionsVersion(deps.db, room.owner, room.roomId)) ?? -1,
  });
  expect(done.ok).toBe(true);
  expect(linear.calls.filter((call) => call.operation === "create_issue")).toHaveLength(1);
});

// fails if: a rule keeps approving after its creator left the Room, who could no longer approve that write there
it("a rule whose creator left the Room no longer approves: the request waits for a person", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "everywhere",
  });
  const removed = await removeRoomMember(deps, room.owner, {
    roomId: room.roomId,
    eventId: randomUUID(),
    userId: room.member.userId,
  });
  expect(removed.ok).toBe(true);

  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });

  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
});

// fails if: a revoked rule still approves, a member revokes someone else's rule, or the list shows it to them
it("who made a rule and an Owner see and revoke it; another member neither; once revoked, the Room is asked again", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const cal_ = await memberOfRoom(deps, room.owner, room.roomId, cal);
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "room",
  });
  const [rule] = await listApprovalRules(deps, room.member, { agentId: room.agentId });
  if (!rule) throw new Error("no rule was made");
  expect(rule).toMatchObject({ operation: "create_issue", room: { id: room.roomId }, tool: { name: "Linear" } });
  expect((await listApprovalRules(deps, room.owner, {})).map((each) => each.id)).toEqual([rule.id]);
  expect(await listApprovalRules(deps, cal_, {})).toEqual([]);

  const refused = await revokeApprovalRule(deps, cal_, { ruleId: rule.id });
  expect(refused.ok ? "ok" : refused.error.code).toBe("approval_rule_not_found");
  const revoked = await revokeApprovalRule(deps, room.owner, { ruleId: rule.id });
  expect(revoked.ok).toBe(true);

  const triggerSeq = await askAgain(deps, room.owner, room.roomId, room.agentId);
  const second = await askApproval(deps, room.owner, { ...room, triggerSeq, args: ISSUE });
  expect((await findApproval(deps.db, room.owner, second.approvalId))?.status).toBe("pending");
  expect(await listApprovalRules(deps, room.member, {})).toEqual([]);
});

// fails if: a person of another workspace sees or revokes a workspace's rule
it("a rule of one workspace is neither listed nor revoked from another", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const first = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  await decideApproval(deps, room.member, {
    roomId: room.roomId,
    approvalId: first.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "room",
  });
  const [rule] = await listApprovalRules(deps, room.owner, {});
  if (!rule) throw new Error("no rule was made");
  const { auth: globex } = await ownerOfNewWorkspace(deps, bob, "Globex");

  expect(await listApprovalRules(deps, globex, {})).toEqual([]);
  const revoked = await revokeApprovalRule(deps, globex, { ruleId: rule.id });
  expect(revoked.ok ? "ok" : revoked.error.code).toBe("approval_rule_not_found");
  expect(await listApprovalRules(deps, room.owner, {})).toHaveLength(1);
});

// fails if: "Always allow" is accepted from someone who may not approve the write
it("only who may approve the write makes a rule: someone who left the Room is refused", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const asked = await askApproval(deps, room.owner, { ...room, triggerSeq: room.requestSeq, args: ISSUE });
  const gone = await memberOfRoom(deps, room.owner, room.roomId, cal);
  await removeRoomMember(deps, room.owner, { roomId: room.roomId, eventId: randomUUID(), userId: gone.userId });

  const refused = await decideApproval(deps, gone, {
    roomId: room.roomId,
    approvalId: asked.approvalId,
    eventId: randomUUID(),
    decision: "approve",
    alwaysAllow: "everywhere",
  });

  expect(refused.ok).toBe(false);
  expect(await listApprovalRules(deps, room.owner, {})).toEqual([]);
});

// fails if: an operation the Owner turned off is still offered to the agent in the Room
it("an operation turned off is not offered to a run; the others are", async () => {
  const { deps, linear } = await withLinear();
  const room = await roomWithLinear(deps, linear);
  const off = await classifyToolOperations(deps, room.owner, {
    toolId: room.toolId,
    operations: [{ name: "create_issue", access: "off" }],
  });
  expect(off.ok && off.value.operations.find((each) => each.name === "create_issue")?.access).toBe("off");

  const [tool] = await deps.db.transaction((tx) =>
    listRoomTools(tx, room.owner, room.roomId, room.agentId, [room.toolId]),
  );

  const names = tool?.operations.map((each) => each.name) ?? [];
  expect(names).not.toContain("create_issue");
  expect(names.length).toBeGreaterThan(0);
});
