import type { Deps } from "../../deps.ts";
import type { WorkspaceScope } from "../../platform/auth-context.ts";
import { canIndexKnowledge, canStoreFile, type PlanFacts } from "../policy/index.ts";
import { shadowReason } from "./usage-debits.ts";
import { findPlanFacts } from "./workspace-plan.ts";

// ADR-0159 (#1350): the plan's storage limits (ADR-0149) applied on an upload and before indexing. They bind only as
// the credits do (ADR-0151): with `BILLING_ENFORCEMENT=on` and a plan of the workspace's own; the switch off, or the
// `internal` plan, never refuses.

type LimitDeps = Pick<Deps, "db" | "billing">;

/** The plan's facts when its limits bind, or `null` when nothing is refused (the switch off, the internal plan). */
async function bindingFacts(deps: LimitDeps, scope: WorkspaceScope): Promise<PlanFacts | null> {
  if ((await shadowReason(deps, deps.db, scope)) !== null) return null;
  // The workspace's own row was just read; a workspace gone between the two reads is a bug, not a limit.
  const facts = await findPlanFacts(deps, scope);
  if (facts === undefined) throw new Error("The workspace of a storage decision was not found");
  return facts;
}

/** Whether the workspace may keep `incomingBytes` more of files: the Library's, a Collection's or an attachment. */
export async function allowsFileStorage(
  deps: LimitDeps,
  scope: WorkspaceScope,
  incomingBytes: number,
): Promise<boolean> {
  const facts = await bindingFacts(deps, scope);
  return facts === null || canStoreFile(facts, incomingBytes);
}

/**
 * Whether the Connectors may send one more document of the workspace to the Core. How many chunks a document makes is
 * known only once the Core cuts it, so the question is for one chunk: a workspace the snapshot measured at its limit
 * indexes nothing more until the plan or a later snapshot leaves room.
 */
export async function allowsKnowledgeIndexing(deps: LimitDeps, scope: WorkspaceScope): Promise<boolean> {
  const facts = await bindingFacts(deps, scope);
  return facts === null || canIndexKnowledge(facts, 1);
}
