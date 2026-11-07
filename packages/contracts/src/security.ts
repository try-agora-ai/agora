import { z } from "zod";
import { DomainId } from "./ids.ts";

// Manage → Security (#997, ADR-0109): the email domains of the company, which an Owner adds and proves by a DNS TXT
// record. A domain verified by one workspace is no other's.

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
// A top-level domain of letters, or its punycode form (`xn--…`).
const TOP_LEVEL = "(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})";
const HOSTNAME = new RegExp(`^(?:${LABEL}\\.)+${TOP_LEVEL}$`);

/** A domain as a person types it, read in lowercase without the spaces around: `acme.com`, never `ada@acme.com`. */
const DomainName = z
  .string()
  .trim()
  .toLowerCase()
  .max(253, { error: "Use at most 253 characters." })
  .regex(HOSTNAME, { error: "Enter a domain such as acme.com." });

/** Body of `POST /security/domains`. */
export const DomainBody = z.strictObject({ domain: DomainName });

export const DomainParam = z.strictObject({ domainId: DomainId });

export const DomainResponse = z.strictObject({
  id: DomainId,
  domain: z.string(),
  /** `pending` until the TXT record is found; `verified` from then on. */
  status: z.enum(["pending", "verified"]),
  /** The TXT record to add at the domain: its whole value, as the DNS must answer it. */
  txtRecord: z.string(),
  createdAt: z.iso.datetime(),
  verifiedAt: z.iso.datetime().nullable(),
});
export type DomainResponse = z.infer<typeof DomainResponse>;

/** Response of `GET /security/domains`: the workspace's domains, the oldest first. */
export const DomainListResponse = z.strictObject({ domains: z.array(DomainResponse) });
export type DomainListResponse = z.infer<typeof DomainListResponse>;
