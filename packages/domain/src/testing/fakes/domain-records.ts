import type { DomainRecords } from "../../ports/domain-records.ts";

/** The DNS faked: answers the TXT records a test scripted for a domain, and fails loudly for a domain it did not. */
export class FakeDomainRecords implements DomainRecords {
  readonly asked: string[] = [];
  /** Runs while the DNS is answering, after the question and before the answer: what changed in the meantime. */
  whileAnswering: (() => Promise<void>) | undefined;
  private readonly records = new Map<string, string[] | null>();

  /** The domain's TXT records from now on; `null` makes the DNS not answer for it. */
  answer(domain: string, records: string[] | null): this {
    this.records.set(domain, records);
    return this;
  }

  async txt(domain: string): Promise<string[] | null> {
    this.asked.push(domain);
    await this.whileAnswering?.();
    const records = this.records.get(domain);
    if (records === undefined) throw new Error(`FakeDomainRecords: no TXT records scripted for ${domain}`);
    return records;
  }
}
