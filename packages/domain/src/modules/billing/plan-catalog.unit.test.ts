import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { PLAN_CATALOG, PLANS, type PlanId, planFactsOf } from "./plan-catalog.ts";

const GB = 1_000_000_000;

// fails if: a plan's starting numbers (epic #1317, issue #1325) change without this table changing with them
it.each<{
  plan: PlanId;
  price: number | null;
  credits: number | null;
  kind: string | null;
  extra: number | null;
  files: number | null;
  chunks: number | null;
}>([
  { plan: "trial", price: 0, credits: 2_000, kind: "promotional", extra: null, files: GB, chunks: 10_000 },
  {
    plan: "starter",
    price: 10_000,
    credits: 10_000,
    kind: "plan_monthly",
    extra: 10_000,
    files: 10 * GB,
    chunks: 100_000,
  },
  {
    plan: "growth",
    price: 35_000,
    credits: 40_000,
    kind: "plan_monthly",
    extra: 8_750,
    files: 50 * GB,
    chunks: 500_000,
  },
  {
    plan: "scale",
    price: 100_000,
    credits: 125_000,
    kind: "plan_monthly",
    extra: 8_000,
    files: 200 * GB,
    chunks: 2_000_000,
  },
  { plan: "enterprise", price: null, credits: null, kind: null, extra: null, files: null, chunks: null },
  { plan: "internal", price: null, credits: null, kind: null, extra: null, files: null, chunks: null },
])("$plan", ({ plan, price, credits, kind, extra, files, chunks }) => {
  const terms = PLAN_CATALOG[plan];
  expect(terms.monthlyPriceUsdCents).toBe(price);
  expect(terms.cycleGrant?.credits ?? null).toBe(credits);
  expect(terms.cycleGrant?.kind ?? null).toBe(kind);
  expect(terms.extraCreditPriceMicroUsd).toBe(extra);
  expect(terms.storedFileBytesLimit).toBe(files);
  expect(terms.indexedChunksLimit).toBe(chunks);
});

// fails if: the Trial lets an expensive model run, or another plan restricts the models (issue #1325)
it("only the Trial lists its models, and only the cheap ones", () => {
  expect(PLAN_CATALOG.trial.allowedModels).toEqual(["gpt-6-luna", "claude-haiku-5-5", "deepseek-flash"]);
  expect(PLANS.filter((plan) => PLAN_CATALOG[plan].allowedModels !== null)).toEqual(["trial"]);
});

// fails if: the Trial's cycle is not 30 days, or a paid plan's is not a calendar month (issue #1325)
it("the Trial lasts 30 days and a paid plan's cycle a month", () => {
  const start = new Date("2027-01-31T12:00:00Z");
  expect(PLAN_CATALOG.trial.cycleEnd(start).toISOString()).toBe("2027-03-02T12:00:00.000Z");
  expect(PLAN_CATALOG.starter.cycleEnd(start).toISOString()).toBe("2027-02-28T12:00:00.000Z");
  expect(PLAN_CATALOG.internal.cycleEnd(new Date("2027-03-15T00:00:00Z")).toISOString()).toBe(
    "2027-04-15T00:00:00.000Z",
  );
});

// fails if: the facts the policy decides on do not carry the plan's limits and the measured storage (ADR-0149)
it("the policy's facts join the plan's limits with what the snapshot measured", () => {
  expect(planFactsOf("growth", { storedFileBytes: 7, indexedChunks: 3 })).toEqual({
    allowedModels: null,
    storedFileBytesLimit: 50 * GB,
    indexedChunksLimit: 500_000,
    storedFileBytes: 7,
    indexedChunks: 3,
  });
});

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));
const ROOTS = ["apps", "packages"];
const SKIP = /(\.test\.tsx?|\.d\.ts)$|\/(testing|node_modules|dist|generated)\//;
const CATALOG = "packages/domain/src/modules/billing/plan-catalog.ts";
/** Lines about plans: where a catalog number written elsewhere would be one that leaked. */
const ABOUT_PLANS = /credit|plan|price|limit|chunk|storage|byte|trial|starter|growth|scale|enterprise/i;
/** Hits that are the same number for something else, by file. */
const UNRELATED: Record<string, number[]> = {
  // Claude Haiku's long-prompt tier starts above 100k tokens (ADR-0145).
  "packages/domain/src/adapters/llm-gateway/model-prices.ts": [100_000],
  // The longest "when to use" of a skill Metis writes, in characters.
  "packages/domain/src/modules/metis/assist-skill.ts": [2_000],
  // The ceiling of one document's text, in bytes (ADR-0042).
  "apps/connectors/src/text/ceiling.ts": [2_000_000],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.test(`${path}/`) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !SKIP.test(path) ? [path] : [];
  });
}

/** `125000` as code may write it: `125000` or `125_000`. */
const written = (n: number) => {
  const grouped = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "_?");
  return new RegExp(`(^|[^0-9_.])${grouped}(?![0-9_])`);
};

// fails if: a plan's limit or price is written outside the catalog, where changing the catalog would not change it
// (issue #1325). Numbers below 2,000 (dollars, GB counts) are everywhere and are left to review.
it("no plan number is written outside the catalog", () => {
  const numbers = new Set<number>();
  for (const plan of PLANS) {
    const terms = PLAN_CATALOG[plan];
    for (const value of [
      terms.monthlyPriceUsdCents,
      terms.cycleGrant?.credits,
      terms.cycleGrant && terms.cycleGrant.credits * 1_000,
      terms.extraCreditPriceMicroUsd,
      terms.storedFileBytesLimit,
      terms.indexedChunksLimit,
    ]) {
      if (typeof value === "number" && value >= 2_000) numbers.add(value);
    }
  }
  const leaks: string[] = [];
  for (const file of ROOTS.flatMap((root) => sourceFiles(join(REPO, root)))) {
    const path = relative(REPO, file);
    if (path === CATALOG) continue;
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!ABOUT_PLANS.test(line)) return;
        for (const n of numbers) {
          if (written(n).test(line) && !UNRELATED[path]?.includes(n)) leaks.push(`${path}:${i + 1} ${n}`);
        }
      });
  }
  expect(leaks).toEqual([]);
});
