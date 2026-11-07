import { expect, it } from "vitest";
import { DomainBody } from "./security.ts";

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
