import { Resolver } from "node:dns/promises";
import type { DomainRecords } from "../../ports/domain-records.ts";

// What the resolver says when the domain answered without TXT records, or does not exist: an answer, not a failure.
const NO_RECORDS = new Set(["ENODATA", "ENOTFOUND"]);

const codeOf = (error: unknown): unknown => (error instanceof Object ? Reflect.get(error, "code") : undefined);

/**
 * The resolver of the host, with a short deadline: an Owner waits on the page for the answer. Node's own module, no
 * dependency (#997).
 */
function hostResolveTxt(): (domain: string) => Promise<string[][]> {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  return (domain) => resolver.resolveTxt(domain);
}

/** #997 (ADR-0109): the TXT records of a domain, from the DNS. */
export function createDnsDomainRecords(
  resolveTxt: (domain: string) => Promise<string[][]> = hostResolveTxt(),
): DomainRecords {
  return {
    async txt(domain) {
      try {
        // A TXT record longer than 255 characters comes in pieces; the value is their concatenation (RFC 7208, 3.3).
        return (await resolveTxt(domain)).map((strings) => strings.join(""));
      } catch (error) {
        return NO_RECORDS.has(String(codeOf(error))) ? [] : null;
      }
    },
  };
}
