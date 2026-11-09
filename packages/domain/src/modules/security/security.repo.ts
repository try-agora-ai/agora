import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import { inWorkspace } from "../../platform/db/in-workspace.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { workspaceDomain } from "./security.schema.ts";

export type DomainRecord = { id: string; domain: string; token: string; createdAt: Date; verifiedAt: Date | null };

const isActive = eq(workspaceDomain.status, "active");

const columns = {
  id: workspaceDomain.id,
  domain: workspaceDomain.domain,
  token: workspaceDomain.token,
  createdAt: workspaceDomain.createdAt,
  verifiedAt: workspaceDomain.verifiedAt,
};

/** The workspace's domains, the oldest first. */
export async function listDomainRecords(db: Db, auth: AuthContext): Promise<DomainRecord[]> {
  return db
    .select(columns)
    .from(workspaceDomain)
    .where(and(inWorkspace(workspaceDomain.workspaceId, auth), isActive))
    .orderBy(asc(workspaceDomain.createdAt), asc(workspaceDomain.id));
}

/** The workspace's active domain, `undefined` when it has none of this id. */
export async function findDomain(db: Db, auth: AuthContext, domainId: string): Promise<DomainRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(workspaceDomain)
    .where(and(inWorkspace(workspaceDomain.workspaceId, auth), eq(workspaceDomain.id, domainId), isActive));
  return row;
}

/** The workspace's active domain, its row held `FOR UPDATE` until the transaction ends. */
export async function lockDomain(tx: Tx, auth: AuthContext, domainId: string): Promise<DomainRecord | undefined> {
  const [row] = await tx
    .select(columns)
    .from(workspaceDomain)
    .where(and(inWorkspace(workspaceDomain.workspaceId, auth), eq(workspaceDomain.id, domainId), isActive))
    .for("update");
  return row;
}

/**
 * ADR-0109: whether any workspace verified `domain`. It crosses workspaces on purpose, to refuse a domain that is
 * another's, and answers only yes or no: neither which workspace nor anything of it leaves here.
 */
export async function dangerouslyIsDomainVerifiedAnywhere(db: Db | Tx, domain: string): Promise<boolean> {
  const rows = await db
    .select({ id: workspaceDomain.id })
    .from(workspaceDomain)
    .where(and(eq(workspaceDomain.domain, domain), isActive, isNotNull(workspaceDomain.verifiedAt)))
    .limit(1);
  return rows.length > 0;
}

export async function insertDomain(tx: Tx, auth: AuthContext, values: Omit<DomainRecord, "verifiedAt">): Promise<void> {
  await tx
    .insert(workspaceDomain)
    .values({ ...values, workspaceId: auth.workspaceId, addedBy: auth.userId, status: "active" });
}

export async function setDomainVerified(tx: Tx, auth: AuthContext, domainId: string, now: Date): Promise<void> {
  await tx
    .update(workspaceDomain)
    .set({ verifiedAt: now })
    .where(and(inWorkspace(workspaceDomain.workspaceId, auth), eq(workspaceDomain.id, domainId)));
}

/** ADR-0024: removing marks the row; the domain leaves the workspace's list and is free for another workspace. */
export async function markDomainRemoved(tx: Tx, auth: AuthContext, domainId: string, now: Date): Promise<void> {
  await tx
    .update(workspaceDomain)
    .set({ status: "removed", removedAt: now })
    .where(and(inWorkspace(workspaceDomain.workspaceId, auth), eq(workspaceDomain.id, domainId)));
}

// `Object()` takes any thrown value, so the lookup has no branch: the driver's error is the `cause` of Drizzle's.
const constraintOf = (error: unknown): unknown =>
  Reflect.get(Object(Reflect.get(Object(error), "cause")), "constraint");

/** The workspace already has the domain: its unique key refused the insert. */
export const isDomainAlreadyAdded = (error: unknown): boolean =>
  constraintOf(error) === "workspace_domain_workspace_id_domain_active_key";

/** ADR-0109: another workspace verified the domain first: the unique index of verified domains refused this one. */
export const isDomainVerifiedElsewhere = (error: unknown): boolean =>
  constraintOf(error) === "workspace_domain_domain_verified_key";
