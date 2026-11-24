import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { directSignInOf, makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS, mentionOf } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { adjustCredits, findCreditBalance, findWorkspacePlan, setWorkspacePlan } from "../billing/index.ts";
import { addRoomAgent, listRoomEvents, listRooms } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "../runs/index.ts";
import { createWorkspaceWithOnboarding } from "./onboarding.ts";

// #1352 (ADR-0157): a workspace created on the web starts on the Trial, with its promotional credits granted once; the
// trial ends when its credits run out or its 30 days are over, and then new Runs stop.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const START = new Date("2027-01-10T09:00:00.000Z");
const TRIAL_END = new Date("2027-02-09T09:00:00.000Z");
const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000 };

function movableDeps(billing?: typeof ON) {
  let now = START;
  const deps = makeTestDeps({ clock: { now: () => now }, ...(billing && { billing }) });
  return { deps, moveTo: (at: Date) => (now = at) };
}

/** `account` signs up and creates a workspace on the web, as its Owner. */
async function ownerOf(deps: TestDeps, account: typeof ada, name = "Acme"): Promise<AuthContext> {
  const { userId } = await directSignInOf(deps).createPerson(account);
  const created = await createWorkspaceWithOnboarding(deps, { user: { id: userId } }, { name });
  if (!created.ok) throw new Error(created.error.code);
  return { userId, workspaceId: created.value.id, role: "owner" };
}

async function planOf(deps: TestDeps, owner: AuthContext) {
  const plan = await findWorkspacePlan(deps, owner);
  if (!plan) throw new Error("the test's workspace exists");
  return {
    plan: plan.plan,
    status: plan.status,
    cycle: [plan.cycleStartedAt?.toISOString(), plan.cycleEndsAt?.toISOString()],
    changes: plan.changes.map((change) => [change.previousPlan, change.plan, change.status, change.changedBy]),
  };
}

async function grantsOf(deps: TestDeps, owner: AuthContext) {
  const balance = await findCreditBalance(deps, owner);
  return {
    available: balance?.availableMillicredits ?? 0,
    grants: (balance?.grants ?? []).map((g) => [g.kind, g.amountMillicredits, g.expiresAt?.toISOString(), g.grantedBy]),
  };
}

/** Atlas in the workspace's default Room; `ask` mentions it there and answers the states of the Runs so far. */
async function atlasIn(deps: TestDeps, owner: AuthContext) {
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.value.id });
  if (!added.ok) throw new Error(added.error.code);
  return async () => {
    const text = "@Atlas sum it up";
    const posted = await postMessageAndRequestRuns(deps, owner, {
      roomId: room.id,
      eventId: randomUUID(),
      text,
      ...mentionOf(text, agent.value.id),
    });
    if (!posted.ok) throw new Error(posted.error.code);
    const listed = await listRoomEvents(deps, owner, { roomId: room.id, limit: 100 });
    if (!listed.ok) throw new Error(listed.error.code);
    return listed.value.events.flatMap((event) =>
      event.type === "run.state_changed"
        ? [[event.payload.status, "reason" in event.payload ? event.payload.reason : null]]
        : [],
    );
  };
}

// fails if: a workspace created on the web does not start on the Trial with its 2,000 promotional credits for 30 days,
// or one workspace's trial reaches another's
it("each workspace created on the web starts on the Trial with its own 2,000 promotional credits for 30 days", async () => {
  const { deps } = movableDeps();
  const acme = await ownerOf(deps, ada);
  const globex = await ownerOf(deps, linus, "Globex");

  for (const owner of [acme, globex]) {
    expect(await planOf(deps, owner)).toEqual({
      plan: "trial",
      status: "trial",
      cycle: ["2027-01-10T09:00:00.000Z", "2027-02-09T09:00:00.000Z"],
      changes: [[null, "trial", "trial", "system"]],
    });
    expect(await grantsOf(deps, owner)).toEqual({
      available: 2_000_000,
      grants: [["promotional", 2_000_000, "2027-02-09T09:00:00.000Z", "system"]],
    });
  }
});

// fails if: a workspace gets the trial's promotional credits a second time, or another workspace's grant stops one
it("the trial's credits are granted once per workspace, even when the operator sets the Trial again", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await ownerOf(deps, ada);
  const globex = await ownerOf(deps, linus, "Globex");

  moveTo(new Date("2027-03-01T09:00:00.000Z"));
  const again = await setWorkspacePlan(deps, acme, { plan: "trial", actor: "operator:gabriel" });

  expect(again).toMatchObject({ ok: true, value: { changed: true, grantedMillicredits: 0 } });
  expect((await grantsOf(deps, acme)).grants).toEqual([
    ["promotional", 2_000_000, "2027-02-09T09:00:00.000Z", "system"],
  ]);
  expect((await grantsOf(deps, globex)).grants).toEqual([
    ["promotional", 2_000_000, "2027-02-09T09:00:00.000Z", "system"],
  ]);
});

// fails if: the sample and demo workspaces, created without the web's first run, start on a trial
it("a workspace created without the web's first run stays on the internal plan, with no credits", async () => {
  const { deps } = movableDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);

  expect(await planOf(deps, auth)).toEqual({
    plan: "internal",
    status: "active",
    cycle: [undefined, undefined],
    changes: [],
  });
  expect(await grantsOf(deps, auth)).toEqual({ available: 0, grants: [] });
});

// fails if: a trial whose credits ran out still starts new Runs
it("with the switch on, the trial ends when its credits run out: new Runs stop", async () => {
  const { deps } = movableDeps(ON);
  const owner = await ownerOf(deps, ada);
  const ask = await atlasIn(deps, owner);
  expect(await ask()).toEqual([["queued", null]]);

  const spent = await adjustCredits(deps, owner, {
    idempotencyKey: "spent",
    amountMillicredits: -1_995_000,
    actor: "operator:test",
    reason: "the trial spent",
  });
  expect(spent.ok).toBe(true);

  expect((await ask()).slice(1)).toEqual([
    ["queued", null],
    ["limit_reached", "credit_limit"],
  ]);
});

// fails if: a trial past its 30 days still starts new Runs on its expired credits
it("with the switch on, the trial ends at its deadline: new Runs stop", async () => {
  const { deps, moveTo } = movableDeps(ON);
  const owner = await ownerOf(deps, ada);
  const ask = await atlasIn(deps, owner);

  moveTo(new Date(TRIAL_END.getTime() - 1));
  expect(await ask()).toEqual([["queued", null]]);

  moveTo(TRIAL_END);
  expect((await ask()).slice(1)).toEqual([
    ["queued", null],
    ["limit_reached", "credit_limit"],
  ]);
});
