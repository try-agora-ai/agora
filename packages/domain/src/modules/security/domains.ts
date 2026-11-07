import { randomBytes } from "node:crypto";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findActiveRole, holdActiveRole } from "../identity/index.ts";
import { canManageSecurity } from "../policy/index.ts";
import { insertDomainEntry } from "../rooms/index.ts";
import { isPersonalDomain } from "./personal-domains.ts";
import {
  type DomainRecord,
  dangerouslyIsDomainVerifiedAnywhere,
  findDomain,
  insertDomain,
  isDomainAlreadyAdded,
  isDomainVerifiedElsewhere,
  listDomainRecords,
  lockDomain,
  markDomainRemoved,
  setDomainVerified,
} from "./security.repo.ts";

// Manage → Security (#997, ADR-0109): an Owner proves the workspace controls an email domain by a TXT record that
// carries the domain's token. A verified domain is one workspace's only: the base of auto-join and SSO.

/** A domain as Security shows it, with the TXT record to add at it. */
export type DomainView = {
  id: string;
  domain: string;
  status: "pending" | "verified";
  txtRecord: string;
  createdAt: Date;
  verifiedAt: Date | null;
};

type Forbidden = { code: "forbidden" };
type DomainNotFound = { code: "domain_not_found" };
/** Another workspace verified the domain. Which one is never said. */
type DomainUnavailable = { code: "domain_unavailable" };
type AddRefusal = Forbidden | DomainUnavailable | { code: "domain_already_added" } | { code: "personal_domain" };
type VerifyRefusal =
  | Forbidden
  | DomainNotFound
  | DomainUnavailable
  | { code: "domain_not_verified" }
  | { code: "dns_unavailable" };

const TXT_PREFIX = "agora-domain-verification=";

const toDomainView = (record: DomainRecord): DomainView => ({
  id: record.id,
  domain: record.domain,
  status: record.verifiedAt === null ? "pending" : "verified",
  txtRecord: `${TXT_PREFIX}${record.token}`,
  createdAt: record.createdAt,
  verifiedAt: record.verifiedAt,
});

/** Whether the caller manages Security now: the role is read from the database, never taken from the session. */
async function managesSecurity(deps: Pick<Deps, "db">, auth: AuthContext): Promise<boolean> {
  return canManageSecurity({ role: await findActiveRole(deps.db, auth, auth.userId) });
}

/** The workspace's domains, the oldest first, for an Owner. */
export async function listDomains(deps: Pick<Deps, "db">, auth: AuthContext): Promise<Result<DomainView[], Forbidden>> {
  if (!(await managesSecurity(deps, auth))) return err({ code: "forbidden" });
  return ok((await listDomainRecords(deps.db, auth)).map(toDomainView));
}

/**
 * An Owner adds a domain, pending, with a token of its own. `domain` comes lowercase and well formed from the contract.
 * A domain the workspace has is refused by its unique key; one another workspace verified, by asking first, and
 * still by the unique index if both race to verify it.
 */
export async function addDomain(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  input: { domain: string },
): Promise<Result<DomainView, AddRefusal>> {
  const now = deps.clock.now();
  const record: DomainRecord = {
    id: uuidv7(now),
    domain: input.domain,
    // 24 random bytes: 32 characters, as an invite's token is random (ADR-0026). Not a secret once in the DNS.
    token: randomBytes(24).toString("base64url"),
    createdAt: now,
    verifiedAt: null,
  };
  try {
    return await deps.db.transaction(async (tx): Promise<Result<DomainView, AddRefusal>> => {
      if (!canManageSecurity({ role: await holdActiveRole(tx, auth, auth.userId) })) return err({ code: "forbidden" });
      if (isPersonalDomain(input.domain)) return err({ code: "personal_domain" });
      if (await dangerouslyIsDomainVerifiedAnywhere(tx, input.domain)) return err({ code: "domain_unavailable" });
      await insertDomain(tx, auth, record);
      await insertDomainEntry(tx, auth, {
        id: uuidv7(now),
        type: "domain.added",
        domain: input.domain,
        createdAt: now,
      });
      return ok(toDomainView(record));
    });
  } catch (error) {
    if (isDomainAlreadyAdded(error)) return err({ code: "domain_already_added" });
    throw error;
  }
}

/**
 * An Owner asks to verify a pending domain: the DNS must answer a TXT record that is exactly the domain's. It is asked
 * on each request, by hand; nothing checks again on its own. A verified domain answers as it is, without asking.
 */
export async function verifyDomain(
  deps: Pick<Deps, "db" | "clock" | "domainRecords">,
  auth: AuthContext,
  input: { domainId: string },
): Promise<Result<DomainView, VerifyRefusal>> {
  if (!(await managesSecurity(deps, auth))) return err({ code: "forbidden" });
  const found = await findDomain(deps.db, auth, input.domainId);
  if (!found) return err({ code: "domain_not_found" });
  if (found.verifiedAt !== null) return ok(toDomainView(found));

  // Out of any transaction: the DNS can take seconds, and no lock waits on it.
  const records = await deps.domainRecords.txt(found.domain);
  if (records === null) return err({ code: "dns_unavailable" });
  if (!records.includes(toDomainView(found).txtRecord)) return err({ code: "domain_not_verified" });

  const now = deps.clock.now();
  try {
    return await deps.db.transaction(async (tx): Promise<Result<DomainView, VerifyRefusal>> => {
      // #153: decided again after the DNS, on the role and the domain as they are now.
      if (!canManageSecurity({ role: await holdActiveRole(tx, auth, auth.userId) })) return err({ code: "forbidden" });
      const domain = await lockDomain(tx, auth, input.domainId);
      if (!domain) return err({ code: "domain_not_found" });
      await setDomainVerified(tx, auth, domain.id, now);
      await insertDomainEntry(tx, auth, {
        id: uuidv7(now),
        type: "domain.verified",
        domain: domain.domain,
        createdAt: now,
      });
      return ok(toDomainView({ ...domain, verifiedAt: now }));
    });
  } catch (error) {
    if (isDomainVerifiedElsewhere(error)) return err({ code: "domain_unavailable" });
    throw error;
  }
}

/** An Owner removes a domain, pending or verified; a verified one is then free for another workspace. */
export async function removeDomain(
  deps: Pick<Deps, "db" | "clock">,
  auth: AuthContext,
  input: { domainId: string },
): Promise<Result<undefined, Forbidden | DomainNotFound>> {
  const now = deps.clock.now();
  return deps.db.transaction(async (tx): Promise<Result<undefined, Forbidden | DomainNotFound>> => {
    if (!canManageSecurity({ role: await holdActiveRole(tx, auth, auth.userId) })) return err({ code: "forbidden" });
    const domain = await lockDomain(tx, auth, input.domainId);
    if (!domain) return err({ code: "domain_not_found" });
    await markDomainRemoved(tx, auth, domain.id, now);
    await insertDomainEntry(tx, auth, {
      id: uuidv7(now),
      type: "domain.removed",
      domain: domain.domain,
      createdAt: now,
    });
    return ok(undefined);
  });
}
