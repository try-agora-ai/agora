import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { settlesAsUncharged } from "./top-ups.ts";

// ADR-0161: an open charge of the automatic top-up is settled as charging nothing (`failed`) in exactly two ways. These
// tests fail when a third appears: in the decision, or anywhere else that writes `failed`.

// fails if: an open charge is settled as charging nothing other than with its invoice unpayable at the provider (void,
// or a draft deleted), or with proof nothing was asked of it (no card on the only try that started; no invoice at the
// provider an hour after its last try, confirmed by the operator)
it.each<{ evidence: Parameters<typeof settlesAsUncharged>[0]; uncharged: boolean }>([
  { evidence: { kind: "unpayable_at_provider" }, uncharged: true },
  { evidence: { kind: "no_card", attempt: 1, attemptsStarted: 1 }, uncharged: true },
  { evidence: { kind: "no_card", attempt: 1, attemptsStarted: 2 }, uncharged: false },
  { evidence: { kind: "no_card", attempt: 2, attemptsStarted: 2 }, uncharged: false },
  { evidence: { kind: "no_card", attempt: 3, attemptsStarted: 1 }, uncharged: false },
  { evidence: { kind: "no_card", attempt: 1, attemptsStarted: null }, uncharged: false },
  { evidence: { kind: "no_invoice_at_provider", lastTryAgeMs: 3_600_000, confirmed: true }, uncharged: true },
  { evidence: { kind: "no_invoice_at_provider", lastTryAgeMs: 3_600_000, confirmed: false }, uncharged: false },
  { evidence: { kind: "no_invoice_at_provider", lastTryAgeMs: 3_599_999, confirmed: true }, uncharged: false },
])("$evidence.kind settles as uncharged: $uncharged", ({ evidence, uncharged }) => {
  expect(settlesAsUncharged(evidence)).toBe(uncharged);
});

const BILLING = fileURLToPath(new URL(".", import.meta.url));
const sources = readdirSync(BILLING)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  .map((name) => ({ name, text: readFileSync(join(BILLING, name), "utf8") }));

// fails if: code other than `settleAutoTopUpChargeUnpaid` writes a charge as `failed`, or a charge is settled unpaid
// with `final` from anything but `settlesAsUncharged` or a plain `false` (a third way to settle as charging nothing)
it("only settlesAsUncharged decides that an open charge charged nothing", () => {
  const writesFailed = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/status:[^,}\n]*"failed"/g)].map((match) => `${name}: ${match[0]}`),
  );
  const finals = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/await settleAutoTopUpChargeUnpaid\([^;]*?\{\s*final(?::\s*([^,}]+))?/g)].map(
      (match) => `${name}: ${match[1]?.trim() ?? "final"}`,
    ),
  );
  const finalComputed = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/const final = ([^(;]+)\(/g)].map((match) => `${name}: ${match[1]}`),
  );

  expect(writesFailed).toEqual(['billing.repo.ts: status: "failed"']);
  expect(finals.sort()).toEqual(["top-ups.ts: false", "top-ups.ts: final", "top-ups.ts: final"]);
  expect(finalComputed).toEqual(["top-ups.ts: settlesAsUncharged", "top-ups.ts: settlesAsUncharged"]);
});
