import { expect, it } from "vitest";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { takeStorageSnapshots } from "../storage/index.ts";
import { allowsFileStorage, allowsKnowledgeIndexing } from "./storage-limits.ts";
import type { BillingEnforcement } from "./usage-debits.ts";
import { setWorkspacePlan } from "./workspace-plan.ts";

// ADR-0159 (#1350): the storage limits of the plan (ADR-0149) applied, behind `BILLING_ENFORCEMENT` (ADR-0151).

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const GB = 1_000_000_000;
const on: BillingEnforcement = { enforcement: "on", runReserveMillicredits: 5_000 };
const byGabriel = { actor: "operator:gabriel" };

type TestDeps = ReturnType<typeof makeTestDeps>;

async function workspace(deps: TestDeps, person = ada, name = "Acme"): Promise<WorkspaceScope> {
  return { workspaceId: (await ownerOfNewWorkspace(deps, person, name)).auth.workspaceId };
}

/** The workspace's snapshot measures `bytes` of files and `chunks` chunks: an attachment and one-chunk documents. */
function keep(deps: TestDeps, scope: WorkspaceScope, measured: { bytes?: number; chunks?: number }) {
  if (measured.bytes !== undefined) deps.librarySources.addAttachment(scope.workspaceId, measured.bytes);
  if (measured.chunks === undefined) return;
  const source = deps.libraryIndex.addDataSource(scope.workspaceId, { name: "Notion", kind: "notion" });
  for (let i = 0; i < measured.chunks; i++) {
    deps.libraryIndex.addDocument(source, { documentId: `page_${i}`, title: `Page ${i}`, text: "x" });
  }
}

// fails if: a file that takes the workspace past its plan's limit is let in with the switch on (issue #1350)
it("with the switch on, a file is allowed up to the plan's limit and refused past it", async () => {
  const deps = makeTestDeps({ billing: on });
  const acme = await workspace(deps);
  keep(deps, acme, { bytes: GB - 100 });
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });

  expect(await allowsFileStorage(deps, acme, 100)).toBe(true);
  expect(await allowsFileStorage(deps, acme, 101)).toBe(false);
});

// fails if: indexing goes on in a workspace the snapshot measured at its plan's limit of chunks (issue #1350)
it("with the switch on, indexing stops once the snapshot measured the plan's limit of chunks", async () => {
  const deps = makeTestDeps({ billing: on });
  const acme = await workspace(deps);
  keep(deps, acme, { chunks: 9_999 });
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);

  const globex = await workspace(deps, linus, "Globex");
  keep(deps, globex, { chunks: 10_000 });
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, globex, { plan: "trial", ...byGabriel });
  expect(await allowsKnowledgeIndexing(deps, globex)).toBe(false);
  // The other workspace's measure does not reach Acme.
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);
});

// fails if: a workspace without a plan of its own (the internal plan) is ever refused (issue #1350)
it("a workspace on the internal plan is never refused, even with the switch on", async () => {
  const deps = makeTestDeps({ billing: on });
  const acme = await workspace(deps);
  keep(deps, acme, { bytes: 5 * GB, chunks: 10_001 });
  await takeStorageSnapshots(deps);

  expect(await allowsFileStorage(deps, acme, 10 * GB)).toBe(true);
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);

  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  await setWorkspacePlan(deps, acme, { plan: "internal", ...byGabriel });
  expect(await allowsFileStorage(deps, acme, 10 * GB)).toBe(true);
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);
});

// fails if: the limits refuse anything with the switch off, its default (issue #1350, ADR-0151)
it("with the switch off nothing is refused, past the limits too", async () => {
  const deps = makeTestDeps({ billing: { ...on, enforcement: "off" } });
  const acme = await workspace(deps);
  keep(deps, acme, { bytes: 2 * GB, chunks: 10_001 });
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });

  expect(await allowsFileStorage(deps, acme, GB)).toBe(true);
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);
});

// fails if: a plan change waits for the next snapshot to count (issue #1350, ADR-0149)
it("a plan with room enough lets the workspace in at once", async () => {
  const deps = makeTestDeps({ billing: on });
  const acme = await workspace(deps);
  keep(deps, acme, { bytes: 2 * GB, chunks: 10_001 });
  await takeStorageSnapshots(deps);
  await setWorkspacePlan(deps, acme, { plan: "trial", ...byGabriel });
  expect(await allowsFileStorage(deps, acme, 1)).toBe(false);
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(false);

  await setWorkspacePlan(deps, acme, { plan: "starter", ...byGabriel });
  expect(await allowsFileStorage(deps, acme, 1)).toBe(true);
  expect(await allowsKnowledgeIndexing(deps, acme)).toBe(true);
});
