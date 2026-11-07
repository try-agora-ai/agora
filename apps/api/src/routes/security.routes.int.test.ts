import { DomainListResponse, DomainResponse, Problem } from "@agora/contracts";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

type App = ReturnType<typeof createApp>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const mia = { subject: "google-mia", email: "mia@acme.test", name: "Mia" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

const send = (app: App, session: Headers, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...Object.fromEntries(session), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const list = async (app: App, session: Headers) =>
  (await expectJson(await app.request("/security/domains", { headers: session }), 200, DomainListResponse)).domains;

async function addedDomain(app: App, session: Headers, domain: string) {
  return expectJson(await send(app, session, "POST", "/security/domains", { domain }), 201, DomainResponse);
}

// fails if: the Owner cannot add, verify and remove a domain over HTTP, or the answers leave the contract
it("the Owner adds a domain, verifies it by its TXT record and removes it", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);

  const domain = await addedDomain(app, owner.headers, " Acme.com ");
  expect(domain).toMatchObject({ domain: "acme.com", status: "pending", verifiedAt: null });
  expect(domain.id).toMatch(/^domain_/);
  expect(await list(app, owner.headers)).toEqual([domain]);

  deps.domainRecords.answer("acme.com", [domain.txtRecord]);
  const verified = await expectJson(
    await send(app, owner.headers, "POST", `/security/domains/${domain.id}/verify`),
    200,
    DomainResponse,
  );
  expect(verified).toEqual({ ...domain, status: "verified", verifiedAt: "2026-01-01T00:00:00.000Z" });

  expect((await send(app, owner.headers, "DELETE", `/security/domains/${domain.id}`)).status).toBe(204);
  expect(await list(app, owner.headers)).toEqual([]);
});

// fails if: a refusal of the domain leaves without its code and status, which the web decides by
it.each([
  {
    case: "a personal email domain",
    domain: "gmail.com",
    status: 422,
    code: "personal_domain",
    title: "The domain is of personal email",
    detail: "domain: Personal email domains, such as gmail.com, cannot be verified. Use your company's domain.",
  },
  {
    case: "a domain already added",
    domain: "acme.com",
    status: 409,
    code: "domain_already_added",
    title: "The domain is already added",
    detail: "domain: This workspace already has this domain.",
  },
  {
    case: "a domain verified elsewhere",
    domain: "globex.com",
    status: 409,
    code: "domain_unavailable",
    title: "The domain is not available",
    detail: "domain: Another workspace has already verified this domain.",
  },
  {
    case: "something that is not a domain",
    domain: "ada@acme.com",
    status: 400,
    code: "validation_failed",
    title: undefined,
    detail: undefined,
  },
])("adding $case is refused with $code", async ({ domain, status, code, title, detail }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  await addedDomain(app, owner.headers, "acme.com");
  const theirs = await addedDomain(app, globex.headers, "globex.com");
  deps.domainRecords.answer("globex.com", [theirs.txtRecord]);
  await send(app, globex.headers, "POST", `/security/domains/${theirs.id}/verify`);

  const problem = await expectJson(
    await send(app, owner.headers, "POST", "/security/domains", { domain }),
    status,
    Problem,
  );

  expect(problem.code).toBe(code);
  if (title !== undefined) expect({ title: problem.title, detail: problem.detail }).toEqual({ title, detail });
  expect(problem.detail ?? "").not.toContain("Globex");
});

// fails if: a verification that did not find the record, or a DNS that did not answer, leaves as another answer
it.each([
  {
    case: "no TXT record",
    records: [],
    status: 422,
    code: "domain_not_verified",
    title: "The TXT record was not found",
    detail: "The domain's DNS has no TXT record with this value yet. DNS changes can take a while to propagate.",
  },
  {
    case: "a DNS that did not answer",
    records: null,
    status: 503,
    code: "dns_unavailable",
    title: "The DNS did not answer",
    detail: "Try verifying again in a few minutes.",
  },
])("verifying with $case answers $status $code", async ({ records, status, code, title, detail }) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const domain = await addedDomain(app, owner.headers, "acme.com");
  deps.domainRecords.answer("acme.com", records);

  const problem = await expectJson(
    await send(app, owner.headers, "POST", `/security/domains/${domain.id}/verify`),
    status,
    Problem,
  );

  expect({ code: problem.code, title: problem.title, detail: problem.detail }).toEqual({ code, title, detail });
  expect(await list(app, owner.headers)).toEqual([domain]);
});

// fails if: a Manager or a member reaches Security, or is told the domain does not exist instead of the refusal
it.each(["manager", "member"] as const)("a %s gets 403 on every route of Security", async (role) => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  const person = await personIn(deps, owner.auth.workspaceId, role === "manager" ? mia : grace, role);
  const domain = await addedDomain(app, owner.headers, "acme.com");

  for (const [method, path, body] of [
    ["GET", "/security/domains"],
    ["POST", "/security/domains", { domain: "acme.io" }],
    ["POST", `/security/domains/${domain.id}/verify`],
    ["DELETE", `/security/domains/${domain.id}`],
  ] as const) {
    const problem = await expectJson(await send(app, person.headers, method, path, body), 403, Problem);
    expect({ code: problem.code, title: problem.title }).toEqual({
      code: "forbidden",
      title: "Only Owners can manage the workspace's security",
    });
  }
  expect(await list(app, owner.headers)).toEqual([domain]);
});

// fails if: an Owner verifies or removes another workspace's domain, or learns from the answer that it exists
it("another workspace's domain is a 404, to verify or to remove", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const theirs = await addedDomain(app, globex.headers, "globex.com");

  for (const [method, path] of [
    ["POST", `/security/domains/${theirs.id}/verify`],
    ["DELETE", `/security/domains/${theirs.id}`],
  ] as const) {
    const problem = await expectJson(await send(app, acme.headers, method, path), 404, Problem);
    expect({ code: problem.code, title: problem.title }).toEqual({ code: "not_found", title: "Not found" });
  }
  expect(await list(app, globex.headers)).toEqual([theirs]);
});
