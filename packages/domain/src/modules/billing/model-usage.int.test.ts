import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { heldPlanWithCredits } from "../../testing/billing.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakePaymentProvider } from "../../testing/fakes/payment-provider.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { listRooms } from "../rooms/index.ts";
import { findCreditBalance } from "./credit-balance.ts";
import { grantCredits } from "./credit-ledger.ts";
import { type ModelCallUsage, recordModelUsage, usageCostBySource } from "./model-usage.ts";
import { hasModelCredits } from "./usage-debits.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const ON = { enforcement: "on" as const, runReserveMillicredits: 5_000, multiplier: 3 };
const SINCE = new Date(0);

/** One call of the memory: US$ 0.0061 at a multiplier of 3, 1,830 millicredits. */
const memoryCall = (roomId: string): ModelCallUsage => ({
  source: "memory",
  subject: `room_${roomId}`,
  attempt: "wf-1:act-1:1",
  call: 1,
  model: "gpt-6-luna",
  roomId,
  usage: {
    inputTokens: 1000,
    outputTokens: 500,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 1500,
    costUsd: 0.0061,
    priceVersion: "2026-11-24",
    billingPath: "api",
  },
});

async function workspaceOf(deps: TestDeps, account = ada): Promise<AuthContext> {
  return (await ownerOfNewWorkspace(deps, account)).auth;
}

/** A workspace's owner and its default Room's id. */
async function roomOf(deps: TestDeps, account = ada): Promise<{ owner: AuthContext; roomId: string }> {
  const owner = await workspaceOf(deps, account);
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  return { owner, roomId: room.id };
}

const grant = (deps: TestDeps, owner: AuthContext, amountMillicredits: number) =>
  grantCredits(deps, owner, {
    kind: "top_up",
    amountMillicredits,
    expiresAt: null,
    source: "operator",
    actor: "operator:test",
    idempotencyKey: `grant-${amountMillicredits}`,
  });

// fails if: a call written again is a second event or a second debit, or the read by source does not add them up
it("each call outside a Run is one event and one shadow debit, written again or not, summed by source", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomOf(deps);
  const call = memoryCall(roomId);
  const judge: ModelCallUsage = { ...call, source: "turn_judge", subject: "call_x", roomId: undefined };

  const written = await Promise.all([
    recordModelUsage(deps, owner, call),
    recordModelUsage(deps, owner, call),
    recordModelUsage(deps, owner, judge),
  ]);

  expect(written.filter(Boolean)).toHaveLength(2);
  expect(await usageCostBySource(deps, owner, { since: SINCE })).toEqual([
    { source: "memory", events: 1, costMicroUsd: 6100, millicredits: 1830 },
    { source: "turn_judge", events: 1, costMicroUsd: 6100, millicredits: 1830 },
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "usage event recorded")).toHaveLength(2);
});

// fails if: a workspace reads the uses of another
it("the read by source of one workspace never counts another's uses", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomOf(deps);
  const other = await workspaceOf(deps, linus);

  await recordModelUsage(deps, owner, memoryCall(roomId));

  expect(await usageCostBySource(deps, other, { since: SINCE })).toEqual([]);
});

// fails if: with the switch on and a plan of its own, the debit does not move the ledger
it("with the switch on, a call outside a Run is debited from the workspace's credits", async () => {
  const deps = makeTestDeps({ billing: ON });
  const { owner, roomId } = await roomOf(deps);
  await setWorkspacePlan(deps, owner, { plan: "enterprise", actor: "operator:test" });
  await grant(deps, owner, 10_000);

  await recordModelUsage(deps, owner, memoryCall(roomId));

  expect((await findCreditBalance(deps, owner))?.availableMillicredits).toBe(8170);
});

// fails if: a workspace out of credits may still spend with the switch on, or is stopped in shadow
it("only a workspace with the switch on, a plan of its own and no credits left may not spend outside a Run", async () => {
  const on = makeTestDeps({ billing: ON });
  const owner = await workspaceOf(on);
  await setWorkspacePlan(on, owner, { plan: "enterprise", actor: "operator:test" });

  const before = await hasModelCredits(on, owner);
  await grant(on, owner, 1_000);
  const after = await hasModelCredits(on, owner);
  const internal = await hasModelCredits(on, await workspaceOf(on, linus));
  const off = await hasModelCredits(makeTestDeps(), owner);

  expect({ before, after, internal, off }).toEqual({ before: false, after: true, internal: true, off: true });
});

// fails if: with the switch on, a workspace whose plan is held still spends outside a Run (the memory, the judges, the
// notes, an assist) because it has credits left, or the switch off stops it (#1349, ADR-0152)
it("a held plan may not spend outside a Run with the switch on, though it has credits, and may with it off", async () => {
  const payments = new FakePaymentProvider();
  const on = makeTestDeps({ billing: ON, payments });
  const owner = await workspaceOf(on);
  await heldPlanWithCredits(on, owner);

  const held = await hasModelCredits(on, owner);
  const off = await hasModelCredits(makeTestDeps({ payments }), owner);

  expect((await findCreditBalance(on, owner))?.availableMillicredits).toBe(10_000_000);
  expect({ held, off }).toEqual({ held: false, off: true });
});
