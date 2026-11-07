import { expect, it } from "vitest";
import { ProblemCode } from "./problem.ts";
import { DomainBody, DomainListResponse, DomainParam } from "./security.ts";

// fails if: a domain is kept with its spaces or capitals, or an address, a URL or a name without a dot is taken (#997)
it.each([
  { domain: "acme.com", parsed: "acme.com" },
  { domain: "  Acme.COM ", parsed: "acme.com" },
  { domain: "eu.acme.co.uk", parsed: "eu.acme.co.uk" },
  { domain: "xn--acm-dma.com", parsed: "xn--acm-dma.com" },
  { domain: "my-company.io", parsed: "my-company.io" },
  { domain: "acme", parsed: undefined },
  { domain: "ada@acme.com", parsed: undefined },
  { domain: "https://acme.com", parsed: undefined },
  { domain: "acme.com.", parsed: undefined },
  { domain: "-acme.com", parsed: undefined },
  { domain: "acme-.com", parsed: undefined },
  { domain: "acme..com", parsed: undefined },
  { domain: "acme.c", parsed: undefined },
  { domain: `${"a".repeat(64)}.com`, parsed: undefined },
  { domain: `${"a".repeat(63)}.com`, parsed: `${"a".repeat(63)}.com` },
  { domain: `${"a.".repeat(125)}com`, parsed: `${"a.".repeat(125)}com` },
  { domain: `${"a.".repeat(126)}com`, parsed: undefined },
])("the domain $domain is read as $parsed", ({ domain, parsed }) => {
  const result = DomainBody.safeParse({ domain });
  expect(result.success ? result.data.domain : undefined).toBe(parsed);
});

// fails if: the body takes a field it does not know
it("the body takes only the domain", () => {
  expect(DomainBody.safeParse({ domain: "acme.com", verified: true }).success).toBe(false);
});

// fails if: a refusal of the domain says nothing of what is wrong with it
it.each([
  { domain: "acme", message: "Enter a domain such as acme.com." },
  { domain: `${"a.".repeat(126)}com`, message: "Use at most 253 characters." },
])("$domain is refused with what to do", ({ domain, message }) => {
  const result = DomainBody.safeParse({ domain });
  expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toContain(message);
});

const DOMAIN_ID = "domain_01a149ef-68cc-745b-8e55-086b22242784";
const domain = {
  id: DOMAIN_ID,
  domain: "acme.com",
  status: "verified",
  txtRecord: "agora-domain-verification=abc",
  createdAt: "2026-11-01T12:00:00.000Z",
  verifiedAt: "2026-11-02T12:00:00.000Z",
};

// fails if: a domain's id goes by another prefix, or the answer loses a field or takes another state
it("a domain is named by its domain_ id and answered with its state", () => {
  expect(DomainParam.safeParse({ domainId: DOMAIN_ID }).success).toBe(true);
  expect(DomainParam.safeParse({ domainId: "group_01a149ef-68cc-745b-8e55-086b22242784" }).success).toBe(false);
  const pending = { ...domain, status: "pending", verifiedAt: null };
  expect(DomainListResponse.parse({ domains: [domain, pending] })).toEqual({ domains: [domain, pending] });
  expect(DomainListResponse.safeParse({ domains: [{ ...domain, status: "expired" }] }).success).toBe(false);
  expect(DomainListResponse.safeParse({ domains: [{ ...domain, token: "abc" }] }).success).toBe(false);
});

// fails if: the API answers a refusal of Security by a code the web does not know (#997)
it.each(["domain_already_added", "domain_unavailable", "personal_domain", "domain_not_verified", "dns_unavailable"])(
  "%s is a code of the API",
  (code) => {
    expect(ProblemCode.safeParse(code).success).toBe(true);
  },
);
