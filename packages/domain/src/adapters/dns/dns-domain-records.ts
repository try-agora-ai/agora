import { getServers, Resolver } from "node:dns/promises";
import type { DomainRecords } from "../../ports/domain-records.ts";

// What the resolver says when the domain answered without TXT records, or does not exist: an answer, not a failure.
const NO_RECORDS = new Set(["ENODATA", "ENOTFOUND"]);

const codeOf = (error: unknown): unknown => (error instanceof Object ? Reflect.get(error, "code") : undefined);

/**
 * #997 (ADR-0109): the TXT records of a domain, from the DNS servers of the host unless `servers` names others. Node's
 * own module, no dependency, with a short deadline: an Owner waits on the page for the answer.
 */
export function createDnsDomainRecords({ servers = getServers() }: { servers?: string[] } = {}): DomainRecords {
  // Stryker disable next-line ObjectLiteral: the deadline of a DNS that does not answer; no test waits seconds on one.
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(servers);
  return {
    async txt(domain) {
      try {
        // A TXT record longer than 255 characters comes in pieces; the value is their concatenation (RFC 7208, 3.3).
        return (await resolver.resolveTxt(domain)).map((strings) => strings.join(""));
      } catch (error) {
        return NO_RECORDS.has(String(codeOf(error))) ? [] : null;
      }
    },
  };
}
