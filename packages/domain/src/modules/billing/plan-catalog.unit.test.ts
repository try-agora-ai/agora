import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { PLAN_CATALOG, PLANS, type PlanId, planFactsOf, topUpExpiry, topUpPriceUsdCents } from "./plan-catalog.ts";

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
// fails if: a pack costs other than its credits at the plan's rate of the extra credit (rounded down, never above the
// catalog), a plan that sells no extra credit sells a pack, or a size we do not sell gets a price (ADR-0161)
it.each<{ plan: PlanId; credits: number; cents: number | null }>([
  { plan: "starter", credits: 2_500, cents: 2_500 },
  { plan: "starter", credits: 50_000, cents: 50_000 },
  { plan: "growth", credits: 2_500, cents: 2_187 },
  { plan: "growth", credits: 10_000, cents: 8_750 },
  { plan: "scale", credits: 50_000, cents: 40_000 },
  { plan: "starter", credits: 3_000, cents: null },
  { plan: "trial", credits: 2_500, cents: null },
  { plan: "enterprise", credits: 2_500, cents: null },
  { plan: "internal", credits: 2_500, cents: null },
])("a pack of $credits on $plan costs $cents cents", ({ plan, credits, cents }) => {
  expect(topUpPriceUsdCents(plan, credits)).toBe(cents);
});

// fails if: a top-up expires other than 12 calendar months after it is granted, on the month's last day when the day
// does not exist (ADR-0161)
it.each([
  ["2027-01-10T09:00:00.000Z", "2028-01-10T09:00:00.000Z"],
  ["2028-02-29T12:00:00.000Z", "2029-02-28T12:00:00.000Z"],
  ["2027-12-31T23:59:00.000Z", "2028-12-31T23:59:00.000Z"],
])("a top-up granted at %s expires at %s", (granted, expires) => {
  expect(topUpExpiry(new Date(granted)).toISOString()).toBe(expires);
});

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

/**
 * The ways code may write `n`: `125000`, `125_000`, and, for a round number, `1e9`, `1.0e9`, `1e+9` or `1E9`. The
 * catalog's prices are cents and micro-dollars: their dollars (`100` for `10_000` cents) are numbers of their own.
 */
function written(n: number): RegExp {
  const grouped = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "_?");
  const zeros = /0+$/.exec(String(n))?.[0].length ?? 0;
  const forms = [grouped];
  if (zeros >= 3) forms.push(`${String(n).slice(0, -zeros)}(?:\\.0+)?[eE]\\+?${zeros}`);
  return new RegExp(`(^|[^0-9_.])(?:${forms.join("|")})(?![0-9_]|\\.[0-9]|[eE]\\+?[0-9])`);
}

/** The catalog's numbers: the large ones as stored, and the small ones a person types (dollars, gigabytes). */
function catalogNumbers() {
  const large = new Set<number>();
  const small = new Set<number>();
  const add = (value: number | null | undefined) => {
    if (typeof value !== "number" || value <= 0) return;
    (value >= 2_000 ? large : small).add(value);
  };
  for (const plan of PLANS) {
    const terms = PLAN_CATALOG[plan];
    add(terms.monthlyPriceUsdCents);
    if (terms.monthlyPriceUsdCents) add(terms.monthlyPriceUsdCents / 100);
    add(terms.cycleGrant?.credits);
    add(terms.cycleGrant && terms.cycleGrant.credits * 1_000);
    add(terms.extraCreditPriceMicroUsd);
    add(terms.storedFileBytesLimit);
    if (terms.storedFileBytesLimit) add(terms.storedFileBytesLimit / GB);
    add(terms.indexedChunksLimit);
  }
  return { large, small };
}

/**
 * A small number (`100`, `10`) is everywhere, so it counts only on a line that names a plan and a measure, as
 * `starterMonthlyPriceUsd = 100` or `growthFilesLimit = 50 * GB`; a large one on any line about plans.
 */
const PLAN_NAME = /trial|starter|growth|scale|enterprise/i;
const MEASURE = /price|usd|dollar|limit|bytes|gb|gigabyte|chunk|credit|storage|knowledge|file/i;

function leaksIn(path: string, text: string, numbers = catalogNumbers()): string[] {
  const leaks: string[] = [];
  text.split("\n").forEach((line, i) => {
    const candidates = [
      ...(ABOUT_PLANS.test(line) ? numbers.large : []),
      ...(PLAN_NAME.test(line) && MEASURE.test(line) ? numbers.small : []),
    ];
    for (const n of candidates) {
      if (written(n).test(line) && !UNRELATED[path]?.includes(n)) leaks.push(`${path}:${i + 1} ${n}`);
    }
  });
  return leaks;
}

// fails if: the scan misses a plan's number written as a person would, in dollars, in gigabytes or as `1e9`, or flags
// a line that is not about plans (review of #1325)
it.each<{ line: string; leaks: number[] }>([
  { line: "const trialChunkLimit = 10_000;", leaks: [10_000] },
  { line: "const starterMonthlyPriceUsd = 100;", leaks: [100] },
  { line: "const trialStoredFileBytesLimit = 1e9;", leaks: [1_000_000_000] },
  { line: "const growthFilesLimit = 50 * GB;", leaks: [50] },
  { line: "const scaleCredits = 125000;", leaks: [125_000] },
  { line: "const timeoutMs = 10_000;", leaks: [] },
  { line: ".limit(100);", leaks: [] },
  { line: "const starterSeats = 10;", leaks: [] },
])("finds a plan's number in `$line`", ({ line, leaks }) => {
  expect(leaksIn("apps/api/src/x.ts", line).map((leak) => Number(leak.split(" ")[1]))).toEqual(leaks);
});

// fails if: a plan's limit or price is written outside the catalog, where changing the catalog would not change it
// (issue #1325)
it("no plan number is written outside the catalog", () => {
  const numbers = catalogNumbers();
  const leaks = ROOTS.flatMap((root) => sourceFiles(join(REPO, root)))
    .map((file) => relative(REPO, file))
    .filter((path) => path !== CATALOG)
    .flatMap((path) => leaksIn(path, readFileSync(join(REPO, path), "utf8"), numbers));
  expect(leaks).toEqual([]);
});
