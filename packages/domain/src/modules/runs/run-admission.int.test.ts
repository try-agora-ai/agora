import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { heldPlanWithCredits } from "../../testing/billing.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { checkCreditBalances, findCreditBalance, grantCredits, setWorkspacePlan } from "../billing/index.ts";
import { addRoomAgent, createRoom, listRoomEvents } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { retryRun } from "./retry-run.ts";
import { stopRun } from "./stop-run.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const RESERVE = 5_000;
const ON = { enforcement: "on" as const, runReserveMillicredits: RESERVE };

/** The workspace on a plan of its own with `millicredits` to spend (`enterprise`: no grant of its own). */
async function withCredits(deps: TestDeps, owner: AuthContext, millicredits: number) {
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  if (millicredits === 0) return;
  const granted = await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: millicredits,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "test-credits",
  });
  if (!granted.ok) throw new Error(granted.error.code);
}

/** Atlas mentioned in `roomId` by `owner`: the message, and the runs it asked for. */
async function askAtlas(deps: TestDeps, owner: AuthContext, roomId: string, agentId: string) {
  const text = "@Atlas sum it up";
  const posted = await postMessageAndRequestRuns(deps, owner, {
    roomId,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

/** A second Room of `owner`'s workspace, with Atlas in it. */
async function anotherRoom(deps: TestDeps, owner: AuthContext, agentId: string, name: string) {
  const room = await createRoom(deps, owner, { name });
  if (!room.ok) throw new Error(room.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: room.value.id, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);
  return room.value.id;
}

async function eventsOf(deps: TestDeps, owner: AuthContext, roomId: string) {
  const listed = await listRoomEvents(deps, owner, { roomId, limit: 100 });
  if (!listed.ok) throw new Error(listed.error.code);
  return listed.value.events;
}

async function runStates(deps: TestDeps, owner: AuthContext, roomId: string) {
  return (await eventsOf(deps, owner, roomId)).flatMap((event) =>
    event.type === "run.state_changed"
      ? [
          {
            author: event.author.type,
            status: event.payload.status,
            ...("reason" in event.payload && { reason: event.payload.reason }),
          },
        ]
      : [],
  );
}

// fails if: a workspace out of credits starts a Run, loses the person's message, or the refusal is not the system's
it("with the switch on, a Run asked for without credits is refused in the message's transaction, the message kept", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await withCredits(deps, owner, 0);

  const seq = await askAtlas(deps, owner, roomId, agentId);

  const events = await eventsOf(deps, owner, roomId);
  expect(events.find((event) => event.seq === seq)?.type).toBe("message.posted");
  expect(await runStates(deps, owner, roomId)).toEqual([
    { author: "system", status: "queued" },
    { author: "system", status: "limit_reached", reason: "credit_limit" },
  ]);
  expect(deps.runLauncher.launched).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "run admission refused")).toHaveLength(1);
});

// fails if: the switch off refuses a Run, or a workspace on the internal plan is refused with the switch on
it("with the switch off, or on the internal plan, a Run without credits is queued and launched", async () => {
  const off = makeTestDeps();
  const acme = await roomWithAgent(off, ada, "hello");
  await withCredits(off, acme.owner, 0);
  await askAtlas(off, acme.owner, acme.roomId, acme.agentId);

  const on = makeTestDeps({ billing: ON });
  const globex = await roomWithAgent(on, linus, "hello");
  await askAtlas(on, globex.owner, globex.roomId, globex.agentId);

  expect(await runStates(off, acme.owner, acme.roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(await runStates(on, globex.owner, globex.roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(off.runLauncher.launched).toHaveLength(1);
  expect(on.runLauncher.launched).toHaveLength(1);
  expect((await findCreditBalance(on, globex.owner))?.reservedMillicredits).toBe(0);
});

// fails if: two messages at once, in two Rooms, both take the one reservation the balance has
it("two messages at once with credits for one Run admit exactly one", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  const other = await anotherRoom(deps, owner, agentId, "Finance");
  await withCredits(deps, owner, RESERVE);

  await Promise.all([askAtlas(deps, owner, roomId, agentId), askAtlas(deps, owner, other, agentId)]);

  const ends = [...(await runStates(deps, owner, roomId)), ...(await runStates(deps, owner, other))];
  expect(ends.filter((state) => state.status === "limit_reached")).toHaveLength(1);
  expect(deps.runLauncher.launched).toHaveLength(1);
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 0,
    reservedMillicredits: RESERVE,
  });
});

// fails if: the Room's lock and the balance's are taken in an order that deadlocks under a short burst, or more Runs
// are admitted than the balance holds
it("a burst of messages across three Rooms admits as many Runs as the balance holds, without a deadlock", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  const rooms = [
    roomId,
    await anotherRoom(deps, owner, agentId, "Finance"),
    await anotherRoom(deps, owner, agentId, "Ops"),
  ];
  await withCredits(deps, owner, 7 * RESERVE);

  await Promise.all(Array.from({ length: 18 }, (_, i) => askAtlas(deps, owner, rooms[i % 3] ?? roomId, agentId)));

  expect(deps.runLauncher.launched).toHaveLength(7);
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 0,
    reservedMillicredits: 7 * RESERVE,
  });
  expect(await checkCreditBalances(deps)).toEqual({ checked: 1, diverged: 0 });
});

// fails if: a refusal in one workspace touches another's runs or balance
it("a workspace out of credits leaves another's Runs and balance as they are", async () => {
  const deps = makeTestDeps({ billing: ON });
  const acme = await roomWithAgent(deps, ada, "hello");
  const globex = await roomWithAgent(deps, linus, "hello");
  await withCredits(deps, acme.owner, 0);
  await withCredits(deps, globex.owner, RESERVE);

  await askAtlas(deps, acme.owner, acme.roomId, acme.agentId);
  await askAtlas(deps, globex.owner, globex.roomId, globex.agentId);

  expect(await runStates(deps, globex.owner, globex.roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(await findCreditBalance(deps, globex.owner)).toMatchObject({ reservedMillicredits: RESERVE });
});

// fails if: "Try again" on a Run refused for credits starts it while the workspace is still out of credits
it("trying a refused Run again is refused again while the workspace has no credits", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await withCredits(deps, owner, 0);
  await askAtlas(deps, owner, roomId, agentId);
  const refused = (await runStates(deps, owner, roomId)).length;
  const events = await eventsOf(deps, owner, roomId);
  const queued = events.find((event) => event.type === "run.state_changed");
  if (queued?.type !== "run.state_changed") throw new Error("no run");

  const retried = await retryRun(deps, owner, { roomId, runId: queued.payload.runId });

  expect(retried.ok).toBe(true);
  expect((await runStates(deps, owner, roomId)).slice(refused)).toEqual([
    { author: "system", status: "queued" },
    { author: "system", status: "limit_reached", reason: "credit_limit" },
  ]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: a Run removed from its queue keeps its reservation, which no end in the run worker gives back, so the
// workspace refuses Runs it has credits for (review of #1332, round 1)
it("a Run removed from its queue gives its reservation back with its removal", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await withCredits(deps, owner, RESERVE);
  await askAtlas(deps, owner, roomId, agentId);
  const [launched] = deps.runLauncher.launched;
  if (!launched) throw new Error("no run was launched");

  const removed = await stopRun(deps, owner, { roomId, runId: launched.runId, eventId: randomUUID() });

  expect(removed).toMatchObject({ ok: true, value: { outcome: "removed_from_queue" } });
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: RESERVE,
    reservedMillicredits: 0,
  });
  await askAtlas(deps, owner, roomId, agentId);
  expect(deps.runLauncher.launched).toHaveLength(2);
});

// fails if: a Routine's firing that asks for credits posts its message while the workspace cannot admit its Run, the
// decision taken outside the message's transaction (review of #1332, round 1)
it("a message that requires credits is refused whole, under the locks, when the workspace has none for a Run", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await withCredits(deps, owner, RESERVE - 1);
  const text = "@Atlas sum it up";

  const posted = await postMessageAndRequestRuns(
    deps,
    owner,
    { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) },
    { requireCredits: true },
  );

  expect(posted).toEqual({ ok: false, error: { code: "out_of_credits" } });
  expect((await eventsOf(deps, owner, roomId)).filter((event) => event.type === "message.posted")).toHaveLength(1);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: the check of a message that requires credits counts a grant already past its expiry, which the sweep has
// not expired yet, so the message is posted and its Run then refused (review of #1332, round 2)
it("a message that requires credits does not count a grant past its expiry", async () => {
  let now = new Date("2026-12-01T00:00:00Z");
  const deps = makeTestDeps({ billing: ON, clock: { now: () => now } });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  const granted = await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: RESERVE,
    expiresAt: new Date("2026-12-02T00:00:00Z"),
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "expiring",
  });
  if (!granted.ok) throw new Error(granted.error.code);
  now = new Date("2026-12-03T00:00:00Z");
  const text = "@Atlas sum it up";

  const posted = await postMessageAndRequestRuns(
    deps,
    owner,
    { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) },
    { requireCredits: true },
  );

  expect(posted).toEqual({ ok: false, error: { code: "out_of_credits" } });
  expect(await findCreditBalance(deps, owner)).toMatchObject({ availableMillicredits: 0, reservedMillicredits: 0 });
});

// fails if: the decision to post and the Run's reservation, in the same transaction, read the clock at two instants,
// so a grant expiring between them lets the message post and its Run be refused (review of #1332, rounds 3 and 4)
it("a message that requires credits decides and reserves at one instant, whatever the clock does between them", async () => {
  let now = Date.parse("2026-12-01T00:00:00Z");
  let step = 0;
  const deps = makeTestDeps({
    billing: ON,
    clock: {
      now: () => {
        now += step;
        return new Date(now);
      },
    },
  });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  const granted = await grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits: RESERVE,
    // Valid at the next read of the clock, expired at every read after it.
    expiresAt: new Date(now + 1_500),
    source: "operator",
    actor: "operator:test",
    idempotencyKey: "expiring-meanwhile",
  });
  if (!granted.ok) throw new Error(granted.error.code);
  step = 1_000;
  const text = "@Atlas sum it up";

  const posted = await postMessageAndRequestRuns(
    deps,
    owner,
    { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) },
    { requireCredits: true },
  );

  expect(posted.ok).toBe(true);
  expect(await runStates(deps, owner, roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: a workspace whose plan is held starts a Run while it still has credits, the refusal says credits, or the
// person's message is lost (#1349, ADR-0152)
it("with the switch on, a held plan refuses a new Run with plan_held, though it has credits, the message kept", async () => {
  const deps = makeTestDeps({ billing: ON, payments: new FakePaymentProvider() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await heldPlanWithCredits(deps, owner);

  const seq = await askAtlas(deps, owner, roomId, agentId);

  expect((await eventsOf(deps, owner, roomId)).find((event) => event.seq === seq)?.type).toBe("message.posted");
  expect(await runStates(deps, owner, roomId)).toEqual([
    { author: "system", status: "queued" },
    { author: "system", status: "limit_reached", reason: "plan_held" },
  ]);
  expect(deps.runLauncher.launched).toEqual([]);
  expect(await findCreditBalance(deps, owner)).toMatchObject({
    availableMillicredits: 10_000_000,
    reservedMillicredits: 0,
  });
  expect(deps.logger.lines.filter((line) => line.msg === "run admission refused").map((line) => line.reason)).toEqual([
    "plan_held",
  ]);
});

// fails if: with the switch off a held plan stops a Run, which ADR-0152 says it only records
it("with the switch off, a held plan's Run is queued and launched", async () => {
  const deps = makeTestDeps({ payments: new FakePaymentProvider() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await heldPlanWithCredits(deps, owner);

  await askAtlas(deps, owner, roomId, agentId);

  expect(await runStates(deps, owner, roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: one workspace's held plan refuses another workspace's Runs
it("a held plan leaves another workspace's Runs as they are", async () => {
  const deps = makeTestDeps({ billing: ON, payments: new FakePaymentProvider() });
  const acme = await roomWithAgent(deps, ada, "hello");
  const globex = await roomWithAgent(deps, linus, "hello");
  await heldPlanWithCredits(deps, acme.owner);
  await withCredits(deps, globex.owner, RESERVE);

  await askAtlas(deps, acme.owner, acme.roomId, acme.agentId);
  await askAtlas(deps, globex.owner, globex.roomId, globex.agentId);

  expect(await runStates(deps, globex.owner, globex.roomId)).toEqual([{ author: "system", status: "queued" }]);
  expect(deps.runLauncher.launched).toHaveLength(1);
});

// fails if: a Routine's firing that requires credits posts its message in a workspace whose plan is held
it("a message that requires credits is refused whole with plan_held when the plan is held", async () => {
  const deps = makeTestDeps({ billing: ON, payments: new FakePaymentProvider() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "hello");
  await heldPlanWithCredits(deps, owner);
  const text = "@Atlas sum it up";

  const posted = await postMessageAndRequestRuns(
    deps,
    owner,
    { roomId, eventId: randomUUID(), text, ...mentionOf(text, agentId) },
    { requireCredits: true },
  );

  expect(posted).toEqual({ ok: false, error: { code: "plan_held" } });
  expect((await eventsOf(deps, owner, roomId)).filter((event) => event.type === "message.posted")).toHaveLength(1);
  expect(deps.runLauncher.launched).toEqual([]);
});
