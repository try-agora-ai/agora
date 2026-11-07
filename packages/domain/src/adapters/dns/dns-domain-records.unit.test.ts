import { expect, it } from "vitest";
import { createDnsDomainRecords } from "./dns-domain-records.ts";

const failing = (code: string) => async () => {
  throw Object.assign(new Error(`queryTxt ${code} acme.com`), { code });
};

// fails if: a record split in strings is answered in pieces, or the domain's name is not the one asked
it("answers each TXT record with its strings joined", async () => {
  const asked: string[] = [];
  const records = createDnsDomainRecords(async (domain) => {
    asked.push(domain);
    return [["agora-domain-verification=", "abc"], ["v=spf1 -all"]];
  });

  expect(await records.txt("acme.com")).toEqual(["agora-domain-verification=abc", "v=spf1 -all"]);
  expect(asked).toEqual(["acme.com"]);
});

// fails if: a domain without TXT records, or that does not exist, reads as a DNS that did not answer
it.each(["ENODATA", "ENOTFOUND"])("answers no records when the DNS says %s", async (code) => {
  expect(await createDnsDomainRecords(failing(code)).txt("acme.com")).toEqual([]);
});

// fails if: a timeout or a refused query reads as a domain without the record, or escapes as a bug
it.each(["ETIMEOUT", "ESERVFAIL", "ECONNREFUSED"])("answers null when the DNS fails with %s", async (code) => {
  expect(await createDnsDomainRecords(failing(code)).txt("acme.com")).toBeNull();
});
