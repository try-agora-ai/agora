import { and, asc, eq, like } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { auditEntry } from "../rooms/index.ts";
import { addDomain, type DomainView, listDomains, removeDomain, verifyDomain } from "./domains.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const hopper = { subject: "google-hopper", email: "hopper@acme.test", name: "Hopper" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

type Deps = ReturnType<typeof makeTestDeps>;

/** Deps whose clock reads the time the test sets, so the audit entries of one test come in the order they happened. */
function depsWithClock() {
  let now = new Date("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock: { now: () => now } });
  return { deps, at: (iso: string) => (now = new Date(iso)) };
}

const TXT_PREFIX = "agora-domain-verification=";

/**
 * The Security entries of the workspace's audit log, the oldest first. Read from the table: the Activity log that will
 * list them is slice 4 of epic #947.
 */
async function securityEntries(deps: Deps, auth: AuthContext) {
  return deps.db
    .select({ type: auditEntry.type, actorId: auditEntry.actorId, domain: auditEntry.domain })
    .from(auditEntry)
    .where(and(eq(auditEntry.workspaceId, auth.workspaceId), like(auditEntry.type, "domain.%")))
    .orderBy(asc(auditEntry.createdAt), asc(auditEntry.id));
}

async function added(deps: Deps, auth: AuthContext, domain: string): Promise<DomainView> {
  const result = await addDomain(deps, auth, { domain });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

async function verified(deps: Deps, auth: AuthContext, domain: string): Promise<DomainView> {
  const pending = await added(deps, auth, domain);
  deps.domainRecords.answer(domain, [pending.txtRecord]);
  const result = await verifyDomain(deps, auth, { domainId: pending.id });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

// fails if: an added domain is not pending with a record of its own to publish, or another workspace sees it
it("an Owner adds a domain, pending with its TXT record, which only their workspace lists", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");

  const result = await addDomain(deps, acme.auth, { domain: "acme.com" });

  expect(result).toEqual({
    ok: true,
    value: {
      id: expect.any(String),
      domain: "acme.com",
      status: "pending",
      txtRecord: expect.stringMatching(/^agora-domain-verification=[A-Za-z0-9_-]{32}$/),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      verifiedAt: null,
    },
  });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [result.ok && result.value] });
  expect(await listDomains(deps, globex.auth)).toEqual({ ok: true, value: [] });
  expect(await securityEntries(deps, acme.auth)).toEqual([
    { type: "domain.added", actorId: acme.auth.userId, domain: "acme.com" },
  ]);
  expect(await securityEntries(deps, globex.auth)).toEqual([]);
});

// fails if: two domains share a token, which would let one record prove both
it("each domain gets its own token", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");

  const first = await added(deps, acme.auth, "acme.com");
  const second = await added(deps, acme.auth, "acme.io");
  const third = await added(deps, globex.auth, "acme.com");

  expect(new Set([first.txtRecord, second.txtRecord, third.txtRecord]).size).toBe(3);
});

// fails if: the domain is verified without its record, or the DNS is asked for another name
it("the TXT record with the domain's token verifies it, and the audit log says who did", async () => {
  const { deps, at } = depsWithClock();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const pending = await added(deps, acme.auth, "acme.com");
  deps.domainRecords.answer("acme.com", ["v=spf1 include:_spf.google.com ~all", pending.txtRecord]);
  at("2026-01-01T00:05:00.000Z");

  const result = await verifyDomain(deps, acme.auth, { domainId: pending.id });

  const domain = { ...pending, status: "verified", verifiedAt: new Date("2026-01-01T00:05:00.000Z") };
  expect(result).toEqual({ ok: true, value: domain });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [domain] });
  expect(deps.domainRecords.asked).toEqual(["acme.com"]);
  expect(await securityEntries(deps, acme.auth)).toEqual([
    { type: "domain.added", actorId: acme.auth.userId, domain: "acme.com" },
    { type: "domain.verified", actorId: acme.auth.userId, domain: "acme.com" },
  ]);
});

// fails if: a missing record, another domain's token, a record that only contains the token, or a DNS that did not
// answer verifies the domain
it.each<{ case: string; records: string[] | null | "inside"; code: string }>([
  { case: "no TXT record", records: [], code: "domain_not_verified" },
  { case: "another token", records: [`${TXT_PREFIX}${"x".repeat(32)}`], code: "domain_not_verified" },
  { case: "the token inside another record", records: "inside", code: "domain_not_verified" },
  { case: "a DNS that did not answer", records: null, code: "dns_unavailable" },
])("with $case the domain stays pending", async ({ records, code }) => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const pending = await added(deps, acme.auth, "acme.com");
  deps.domainRecords.answer("acme.com", records === "inside" ? [`x ${pending.txtRecord}`] : records);

  expect(await verifyDomain(deps, acme.auth, { domainId: pending.id })).toEqual({ ok: false, error: { code } });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [pending] });
  expect((await securityEntries(deps, acme.auth)).map((entry) => entry.type)).toEqual(["domain.added"]);
});

// fails if: verifying again asks the DNS, or writes a second entry, for a domain already verified
it("verifying a verified domain again changes nothing", async () => {
  const { deps, at } = depsWithClock();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const pending = await added(deps, acme.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [pending.txtRecord]);
  at("2026-01-01T00:05:00.000Z");
  const first = await verifyDomain(deps, acme.auth, { domainId: pending.id });
  const domain = first.ok ? first.value : undefined;
  at("2026-01-01T00:10:00.000Z");

  expect(await verifyDomain(deps, acme.auth, { domainId: pending.id })).toEqual({ ok: true, value: domain });
  expect(domain?.verifiedAt).toEqual(new Date("2026-01-01T00:05:00.000Z"));
  expect(deps.domainRecords.asked).toEqual(["acme.com"]);
  expect((await securityEntries(deps, acme.auth)).map((entry) => entry.type)).toEqual([
    "domain.added",
    "domain.verified",
  ]);
});

// fails if: a domain is added twice to the same workspace
it("a domain is added once per workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const first = await added(deps, acme.auth, "acme.com");

  expect(await addDomain(deps, acme.auth, { domain: "acme.com" })).toEqual({
    ok: false,
    error: { code: "domain_already_added" },
  });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [first] });
});

// fails if: a domain verified by one workspace can be added by another, or the refusal names the other workspace
it("a domain another workspace verified is refused, without saying which workspace", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await verified(deps, globex.auth, "acme.com");

  expect(await addDomain(deps, acme.auth, { domain: "acme.com" })).toEqual({
    ok: false,
    error: { code: "domain_unavailable" },
  });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [] });
  expect(await securityEntries(deps, acme.auth)).toEqual([]);
});

// fails if: two workspaces end with the same domain verified, the one that added it first or not
it("of two workspaces with the same domain pending, the second to verify is refused", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const acmePending = await added(deps, acme.auth, "acme.com");
  await verified(deps, globex.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [acmePending.txtRecord]);

  expect(await verifyDomain(deps, acme.auth, { domainId: acmePending.id })).toEqual({
    ok: false,
    error: { code: "domain_unavailable" },
  });
  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [acmePending] });
  expect((await securityEntries(deps, acme.auth)).map((entry) => entry.type)).toEqual(["domain.added"]);
});

// fails if: two verifications at the same time both win, or the loser gets an error other than the refusal
it("two workspaces verifying the same domain at the same time: one wins, the other is refused", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const acmePending = await added(deps, acme.auth, "acme.com");
  const globexPending = await added(deps, globex.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [acmePending.txtRecord, globexPending.txtRecord]);

  const results = await Promise.all([
    verifyDomain(deps, acme.auth, { domainId: acmePending.id }),
    verifyDomain(deps, globex.auth, { domainId: globexPending.id }),
  ]);

  expect(results.map((result) => (result.ok ? result.value.status : result.error.code)).sort()).toEqual([
    "domain_unavailable",
    "verified",
  ]);
});

// fails if: a domain of personal email is taken as a company's
it.each(["gmail.com", "outlook.com", "hotmail.com", "yahoo.com.br", "icloud.com", "proton.me"])(
  "%s is refused as a personal email domain",
  async (domain) => {
    const deps = makeTestDeps();
    const acme = await ownerOfNewWorkspace(deps, ada);

    expect(await addDomain(deps, acme.auth, { domain })).toEqual({ ok: false, error: { code: "personal_domain" } });
    expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [] });
  },
);

// fails if: removing leaves the domain listed or verified, writes no entry, or keeps it from the workspace or another one
it("an Owner removes a verified domain, which another workspace can then verify", async () => {
  const { deps, at } = depsWithClock();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const pending = await added(deps, acme.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [pending.txtRecord]);
  at("2026-01-01T00:05:00.000Z");
  await verifyDomain(deps, acme.auth, { domainId: pending.id });
  at("2026-01-01T00:10:00.000Z");

  expect(await removeDomain(deps, acme.auth, { domainId: pending.id })).toEqual({ ok: true, value: undefined });

  expect(await listDomains(deps, acme.auth)).toEqual({ ok: true, value: [] });
  expect(await securityEntries(deps, acme.auth)).toEqual([
    { type: "domain.added", actorId: acme.auth.userId, domain: "acme.com" },
    { type: "domain.verified", actorId: acme.auth.userId, domain: "acme.com" },
    { type: "domain.removed", actorId: acme.auth.userId, domain: "acme.com" },
  ]);
  expect((await added(deps, acme.auth, "acme.com")).status).toBe("pending");
  expect((await verified(deps, globex.auth, "acme.com")).status).toBe("verified");
});

// fails if: an Owner verifies or removes another workspace's domain, or learns it exists
it("another workspace's domain is not found, to verify or to remove", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const domain = await added(deps, globex.auth, "globex.com");
  deps.domainRecords.answer("globex.com", [domain.txtRecord]);

  expect(await verifyDomain(deps, acme.auth, { domainId: domain.id })).toEqual({
    ok: false,
    error: { code: "domain_not_found" },
  });
  expect(await removeDomain(deps, acme.auth, { domainId: domain.id })).toEqual({
    ok: false,
    error: { code: "domain_not_found" },
  });
  expect(await listDomains(deps, globex.auth)).toEqual({ ok: true, value: [domain] });
  expect(deps.domainRecords.asked).toEqual([]);
});

// fails if: a Manager or a member reads or changes Security, or a refused change still lands (ADR-0107)
it.each(["manager", "member"] as const)("a %s neither reads nor changes Security", async (role) => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const person = await personIn(deps, owner.auth.workspaceId, grace, role);
  const domain = await added(deps, owner.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [domain.txtRecord]);
  const forbidden = { ok: false, error: { code: "forbidden" } };

  expect(await listDomains(deps, person.auth)).toEqual(forbidden);
  expect(await addDomain(deps, person.auth, { domain: "acme.io" })).toEqual(forbidden);
  expect(await verifyDomain(deps, person.auth, { domainId: domain.id })).toEqual(forbidden);
  expect(await removeDomain(deps, person.auth, { domainId: domain.id })).toEqual(forbidden);

  expect(await listDomains(deps, owner.auth)).toEqual({ ok: true, value: [domain] });
  expect(deps.domainRecords.asked).toEqual([]);
  expect((await securityEntries(deps, owner.auth)).map((entry) => entry.type)).toEqual(["domain.added"]);
});

// fails if: the role is taken from the session instead of read now, so an Owner just demoted still changes Security
it("an Owner demoted to Manager since the session began is refused", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const demoted = await personIn(deps, owner.auth.workspaceId, hopper, "manager");
  const stale = { ...demoted.auth, role: "owner" as const };
  const domain = await added(deps, owner.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [domain.txtRecord]);
  const forbidden = { ok: false, error: { code: "forbidden" } };

  expect(await listDomains(deps, stale)).toEqual(forbidden);
  expect(await addDomain(deps, stale, { domain: "acme.io" })).toEqual(forbidden);
  expect(await verifyDomain(deps, stale, { domainId: domain.id })).toEqual(forbidden);
  expect(await removeDomain(deps, stale, { domainId: domain.id })).toEqual(forbidden);
  expect(await listDomains(deps, owner.auth)).toEqual({ ok: true, value: [domain] });
});

// fails if: the role read before the DNS is trusted after it, so an Owner demoted while it answered still verifies
it("an Owner demoted while the DNS answers does not verify", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, hopper, "owner");
  const domain = await added(deps, other.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [domain.txtRecord]);
  deps.domainRecords.whileAnswering = async () => {
    await deps.db.$client.query("update workspace_member set role = 'manager' where user_id = $1", [other.auth.userId]);
  };

  expect(await verifyDomain(deps, other.auth, { domainId: domain.id })).toEqual({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(await listDomains(deps, owner.auth)).toEqual({ ok: true, value: [domain] });
});

// fails if: a domain removed while the DNS answered is verified, or comes back
it("a domain removed while the DNS answers is not found", async () => {
  const deps = makeTestDeps();
  const owner = await ownerOfNewWorkspace(deps, ada);
  const domain = await added(deps, owner.auth, "acme.com");
  deps.domainRecords.answer("acme.com", [domain.txtRecord]);
  deps.domainRecords.whileAnswering = async () => {
    await removeDomain(deps, owner.auth, { domainId: domain.id });
  };

  expect(await verifyDomain(deps, owner.auth, { domainId: domain.id })).toEqual({
    ok: false,
    error: { code: "domain_not_found" },
  });
  expect(await listDomains(deps, owner.auth)).toEqual({ ok: true, value: [] });
});
