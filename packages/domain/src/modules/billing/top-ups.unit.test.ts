import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { freesMonthlyLimit } from "./top-ups.ts";

// ADR-0161, the rule of the limit: a charge of the automatic top-up leaves the monthly limit (`failed`) in exactly two
// ways. These tests fail when a third appears: in the decision, or anywhere else that writes `failed`.

// fails if: a charge leaves the limit other than declined (Stripe voided its invoice) or without a card on the only
// try that started
it.each<{ outcome: "declined" | "no_payment_method"; attempt: number; attemptsStarted: number | null; frees: boolean }>(
  [
    { outcome: "declined", attempt: 1, attemptsStarted: 1, frees: true },
    { outcome: "declined", attempt: 2, attemptsStarted: 2, frees: true },
    { outcome: "declined", attempt: 1, attemptsStarted: 3, frees: true },
    { outcome: "no_payment_method", attempt: 1, attemptsStarted: 1, frees: true },
    { outcome: "no_payment_method", attempt: 1, attemptsStarted: 2, frees: false },
    { outcome: "no_payment_method", attempt: 2, attemptsStarted: 2, frees: false },
    { outcome: "no_payment_method", attempt: 3, attemptsStarted: 1, frees: false },
    { outcome: "no_payment_method", attempt: 1, attemptsStarted: null, frees: false },
  ],
)("$outcome on try $attempt of $attemptsStarted frees the limit: $frees", ({ frees, ...tried }) => {
  expect(freesMonthlyLimit(tried)).toBe(frees);
});

const BILLING = fileURLToPath(new URL(".", import.meta.url));
const sources = readdirSync(BILLING)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  .map((name) => ({ name, text: readFileSync(join(BILLING, name), "utf8") }));

// fails if: code other than `settleAutoTopUpChargeUnpaid` writes a charge as `failed`, or a charge is settled unpaid
// with `final` from anything but `freesMonthlyLimit` or a plain `false` (a third way out of the limit)
it("only freesMonthlyLimit decides that a charge leaves the monthly limit", () => {
  const writesFailed = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/status:[^,}\n]*"failed"/g)].map((match) => `${name}: ${match[0]}`),
  );
  const finals = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/await settleAutoTopUpChargeUnpaid\([^;]*?\{\s*final(?::\s*([^,}]+))?/g)].map(
      (match) => `${name}: ${match[1]?.trim() ?? "final"}`,
    ),
  );
  const finalComputed = sources.flatMap(({ name, text }) =>
    [...text.matchAll(/const final = ([^;]+);/g)].map((match) => `${name}: ${match[1]}`),
  );

  expect(writesFailed).toEqual(['billing.repo.ts: status: settled.final ? "failed"']);
  expect(finals.sort()).toEqual(["top-ups.ts: false", "top-ups.ts: final"]);
  expect(finalComputed).toEqual([
    "top-ups.ts: freesMonthlyLimit({ outcome: charged.outcome, attempt, attemptsStarted: row?.attempts ?? null })",
  ]);
});
