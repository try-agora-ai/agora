import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { canIndexKnowledge, canStoreFile, canUseModel } from "../policy/index.ts";
import { takeStorageSnapshots } from "../storage/index.ts";
import { findCreditBalance } from "./credit-balance.ts";
import { grantCredits } from "./credit-ledger.ts";
import { PLAN_CATALOG } from "./plan-catalog.ts";
import { findPlanFacts, findWorkspacePlan, setWorkspacePlan } from "./workspace-plan.ts";

// ADR-0149: the workspace's plan, its history, the credits of each cycle granted once, and the facts the policy
// decides on, read fresh at each decision.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

type TestDeps = ReturnType<typeof makeTestDeps>;

const START = new Date("2027-01-10T09:00:00.000Z");
const GB = 1_000_000_000;

/** The test's workspace exists: a `null` or `undefined` read is a broken test, not a case. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("the test's workspace exists");
  return value;
}

function movableDeps() {
  let now = START;
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, moveTo: (at: Date) => (now = at) };
}

async function workspace(deps: TestDeps, person = ada, name = "Acme"): Promise<WorkspaceScope> {
  return { workspaceId: (await ownerOfNewWorkspace(deps, person, name)).auth.workspaceId };
}

const byGabriel = { actor: "operator:gabriel" };

async function balanceOf(deps: TestDeps, scope: WorkspaceScope) {
  const balance = present(await findCreditBalance(deps, scope));
  return {
    available: balance.availableMillicredits,
    grants: balance.grants.map((g) => [g.kind, g.amountMillicredits, g.expiresAt?.toISOString(), g.grantedBy]),
  };
}

// fails if: setting the same plan again grants the cycle's credits twice, or the change is not in the history with
// who made it (issue #1325)
it("setting a plan grants the cycle's credits once and records who changed it", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);

  expect(await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel })).toEqual({
    ok: true,
    value: {
      changed: true,
      plan: {
        plan: "starter",
        status: "active",
        cycleStartedAt: START,
        cycleEndsAt: new Date("2027-02-10T09:00:00.000Z"),
        pastDueSince: null,
        planChangedAt: null,
      },
      statusChange: { from: null, to: "active" },
      grantedMillicredits: 10_000_000,
      entries: { grant: 1 },
    },
  });
  const again = await setWorkspacePlan(deps, acme, { plan: "starter", actor: "operator:other" });
  expect(again).toMatchObject({ ok: true, value: { changed: false, grantedMillicredits: 0, entries: {} } });

  expect(await balanceOf(deps, acme)).toEqual({
    available: 10_000_000,
    grants: [["plan_monthly", 10_000_000, "2027-02-10T09:00:00.000Z", "operator:gabriel"]],
  });
  expect(present(await findWorkspacePlan(deps, acme)).changes).toEqual([
    {
      previousPlan: null,
      plan: "starter",
      status: "active",
      cycleStartedAt: START,
      cycleEndsAt: new Date("2027-02-10T09:00:00.000Z"),
      changedBy: "operator:gabriel",
      changedAt: START,
    },
  ]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "workspace plan changed",
      workspaceId: toPublicId("workspace", acme.workspaceId),
      previousPlan: null,
      plan: "starter",
      status: "active",
    }),
  );
  expect(deps.logger.lines.filter((line) => line.msg === "workspace plan changed")).toHaveLength(1);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("gabriel");
});

// fails if: setting the plan again within a cycle already granted re-checks the grant against today's catalog and
// fails when the catalog changed its credits meanwhile (review of #1325)
it("setting the plan again within a granted cycle keeps that grant, whatever the catalog says now", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel });

  const before = PLAN_CATALOG.starter.cycleGrant;
  PLAN_CATALOG.starter.cycleGrant = { credits: 11_000, kind: "plan_monthly" };
  try {
    expect(await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel })).toMatchObject({
      ok: true,
      value: { changed: false, grantedMillicredits: 0, entries: {} },
    });
  } finally {
    PLAN_CATALOG.starter.cycleGrant = before;
  }
  expect((await balanceOf(deps, acme)).available).toBe(10_000_000);
});

// fails if: two operators setting the same plan at once both change it or both grant (issue #1325)
it("the same plan set twice at once changes and grants once", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);

  const results = await Promise.all([
    setWorkspacePlan(deps, acme, { plan: "growth", ...byGabriel }),
    setWorkspacePlan(deps, acme, { plan: "growth", ...byGabriel }),
  ]);

  expect(results.map((r) => r.ok && r.value.changed).sort()).toEqual([false, true]);
  expect((await balanceOf(deps, acme)).available).toBe(40_000_000);
  expect(present(await findWorkspacePlan(deps, acme)).changes).toHaveLength(1);
});

// fails if: the policy reads a plan that is not the one just set (issue #1325: a change counts at once)
it("a plan change counts at once for the policy's decisions", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);

  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  const trial = present(await findPlanFacts(deps, acme));
  expect(canUseModel(trial, "gpt-6.2-astra")).toBe(false);
  expect(canUseModel(trial, "gpt-6-luna")).toBe(true);
  expect(await balanceOf(deps, acme)).toEqual({
    available: 2_000_000,
    grants: [["promotional", 2_000_000, "2027-02-09T09:00:00.000Z", "operator:gabriel"]],
  });

  moveTo(new Date("2027-01-10T09:05:00.000Z"));
  await setWorkspacePlan(deps, acme, { plan: "growth", ...byGabriel });
  expect(canUseModel(present(await findPlanFacts(deps, acme)), "gpt-6.2-astra")).toBe(true);
  expect(present(await findWorkspacePlan(deps, acme)).changes.map((c) => [c.previousPlan, c.plan])).toEqual([
    [null, "trial"],
    ["trial", "growth"],
  ]);
});

// fails if: a workspace the operator never set a plan for gets any limit or model refused (issue #1325)
it("a workspace without a plan behaves as before plans existed", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);

  expect(await findWorkspacePlan(deps, acme)).toEqual({
    plan: "internal",
    status: "active",
    cycleStartedAt: null,
    cycleEndsAt: null,
    pastDueSince: null,
    planChangedAt: null,
    changes: [],
  });
  const facts = present(await findPlanFacts(deps, acme));
  expect(facts).toEqual({
    allowedModels: null,
    storedFileBytesLimit: null,
    indexedChunksLimit: null,
    storedFileBytes: 0,
    indexedChunks: 0,
  });
  expect(canUseModel(facts, "gpt-6.2-astra")).toBe(true);
  expect(canStoreFile(facts, 500 * GB)).toBe(true);
  expect((await balanceOf(deps, acme)).available).toBe(0);
});

// fails if: one workspace's plan, credits or history reach another's (issue #1325)
it("two workspaces on different plans keep to their own", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  const globex = await workspace(deps, linus, "Globex");

  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  await setWorkspacePlan(deps, globex, { plan: "scale", ...byGabriel });

  expect(present(await findPlanFacts(deps, acme))).toMatchObject({ indexedChunksLimit: 10_000 });
  expect(present(await findPlanFacts(deps, globex))).toMatchObject({ indexedChunksLimit: 2_000_000 });
  expect(canUseModel(present(await findPlanFacts(deps, globex)), "gpt-6.2-astra")).toBe(true);
  expect((await balanceOf(deps, acme)).available).toBe(2_000_000);
  expect((await balanceOf(deps, globex)).available).toBe(125_000_000);
  expect(present(await findWorkspacePlan(deps, acme)).changes.map((c) => c.plan)).toEqual(["trial"]);
  expect(present(await findWorkspacePlan(deps, globex)).changes.map((c) => c.plan)).toEqual(["scale"]);
});

// fails if: the decisions on files and knowledge do not count what the latest snapshot measured (issue #1325)
it("the file and knowledge decisions count the latest storage snapshot", async () => {
  const { deps } = movableDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada, "Acme");
  const files = deps.libraryIndex.addDataSource(auth.workspaceId, { name: "Files", kind: "upload" });
  const file = await deps.librarySources.storeFile({
    workspaceId: auth.workspaceId,
    connectionId: files,
    dataSourceId: files,
    name: "Notes.md",
    kind: "md",
    content: new TextEncoder().encode("0123456789"),
    uploadedBy: auth.userId,
  });
  deps.libraryIndex.addNode(files, { id: `file_${file.id}`, title: "Notes.md", kind: "file" });
  deps.libraryIndex.addDocument(files, { documentId: `file_${file.id}`, title: "Notes.md", text: "0123456789" });
  deps.librarySources.addAttachment(auth.workspaceId, 7);
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, auth, { plan: "trial", ...byGabriel });

  const facts = present(await findPlanFacts(deps, auth));
  expect(facts).toMatchObject({ storedFileBytes: 17, indexedChunks: 1 });
  expect(canStoreFile(facts, GB - 17)).toBe(true);
  expect(canStoreFile(facts, GB - 16)).toBe(false);
  expect(canIndexKnowledge(facts, 9_999)).toBe(true);
  expect(canIndexKnowledge(facts, 10_000)).toBe(false);
});

// fails if: the same plan set after its cycle ended does not start the next cycle with its credits (issue #1325)
it("the same plan set after its cycle ended starts the next cycle", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel });

  const next = new Date("2027-02-10T09:00:00.000Z");
  moveTo(next);
  expect(await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel })).toMatchObject({
    ok: true,
    value: {
      changed: true,
      plan: { cycleStartedAt: next, cycleEndsAt: new Date("2027-03-10T09:00:00.000Z") },
      grantedMillicredits: 10_000_000,
    },
  });
  // The first cycle's grant expired with it.
  expect((await balanceOf(deps, acme)).available).toBe(10_000_000);
});

// fails if: the operator's command for a workspace that does not exist creates anything (issue #1325)
it("a workspace that does not exist has no plan", async () => {
  const { deps } = movableDeps();
  const ghost = { workspaceId: "0195f0a0-0000-7000-8000-000000000000" };

  expect(await setWorkspacePlan(deps, ghost, { plan: "starter", ...byGabriel })).toEqual({
    ok: false,
    error: { code: "workspace_not_found" },
  });
  expect(await findWorkspacePlan(deps, ghost)).toBeNull();
  expect(await findPlanFacts(deps, ghost)).toBeUndefined();
});

// fails if: the history of a plan can be changed or deleted (ADR-0149)
it("the plan's history refuses update and delete", async () => {
  const { deps } = movableDeps();
  const acme = await workspace(deps);
  await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel });

  await expect(
    deps.db.$client.query("update workspace_plan_change set plan = 'scale' where workspace_id = $1", [
      acme.workspaceId,
    ]),
  ).rejects.toThrow("workspace_plan_change only receives inserts: UPDATE refused");
  await expect(
    deps.db.$client.query("delete from workspace_plan_change where workspace_id = $1", [acme.workspaceId]),
  ).rejects.toThrow("workspace_plan_change only receives inserts: DELETE refused");
});

// fails if: a workspace granted the Trial under the cycle's key, before ADR-0157, is granted it again under the one
// trial key, in the same cycle or after it (#1352)
it("a Trial granted under the cycle's key before ADR-0157 is not granted again", async () => {
  const { deps, moveTo } = movableDeps();
  const acme = await workspace(deps);
  const legacy = await grantCredits(deps, acme, {
    kind: "promotional",
    amountMillicredits: 2_000_000,
    expiresAt: new Date("2027-02-09T09:00:00.000Z"),
    source: "plan",
    actor: "operator:gabriel",
    idempotencyKey: `plan_cycle:trial:${START.toISOString()}`,
  });
  expect(legacy.ok).toBe(true);

  const same = await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  moveTo(new Date("2027-03-01T09:00:00.000Z"));
  const after = await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });

  expect([same, after].map((set) => set.ok && set.value.grantedMillicredits)).toEqual([0, 0]);
  expect((await balanceOf(deps, acme)).grants).toEqual([
    ["promotional", 2_000_000, "2027-02-09T09:00:00.000Z", "operator:gabriel"],
  ]);
});
