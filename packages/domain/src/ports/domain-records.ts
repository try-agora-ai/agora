// #997 (ADR-0109): what the DNS says about a domain, to prove a workspace controls it. The adapter is the DNS of the
// API's host (`adapters/dns/`); the tests use a fake with the records they script. No resolver's type appears here.

export type DomainRecords = {
  /**
   * The domain's TXT records, each one's strings joined; `[]` when the domain has none or does not exist, and `null`
   * when the DNS did not answer (a timeout, a refusal), where asking again later may work.
   */
  txt(domain: string): Promise<string[] | null>;
};
