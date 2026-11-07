// The night of the memory suite (#985): `bun run evals:memory`, from the nightly run (scripts/ci-nightly.mjs) or by
// hand. Writes the summary (JSON) and the report (Markdown) to results/, compares with the last real night, and exits
// 1 when a leak canary blocks the release. Only paths and the verdict reach the output: no text of a Room, of a
// question or of a reply (ADR-0014).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareRuns, releaseBlocked, renderReport, summarize } from "./report.mjs";
import { runSuite } from "./suite.mjs";
import { SUITE } from "./tasks.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const RESULTS = join(here, "results");
/** The model of #875's samples: cheap enough for every night. AGORA_EVALS_MODEL tries another. */
const DEFAULT_MODEL = "gpt-5-mini";

export function parseOptions(argv) {
  const options = { trials: 3, offline: false, only: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--offline") options.offline = true;
    else if (arg === "--trials") {
      options.trials = Number(argv[++index]);
      if (!Number.isInteger(options.trials) || options.trials < 1)
        throw new Error("--trials takes a whole number from 1");
    } else if (arg === "--only") options.only = String(argv[++index]).split(",");
    else throw new Error(`unknown option ${arg}; use --trials <n>, --offline or --only <id,id>`);
  }
  return options;
}

/** The latest night of the same kind: an offline rehearsal says nothing about the model. */
export function previousSummary(summaries, { offline }) {
  return summaries
    .filter(({ meta }) => meta.offline === offline)
    .sort((a, b) => a.meta.startedAt.localeCompare(b.meta.startedAt))
    .at(-1);
}

/** The commercial API key (production-commercial-api-only), never printed. The placeholder is not a key. */
export function modelKey(env) {
  const key = env.OPENAI_API_KEY;
  if (!key || key === "set-me") {
    throw new Error("OPENAI_API_KEY is missing from the checkout's .env: the night cannot ask the model");
  }
  return key;
}

/** A model that never leaves the machine and always says it does not know: rehearses the harness, scores nothing. */
const OFFLINE = {
  readsImages: () => false,
  reply: async () => ({
    kind: "finished",
    text: "Não sei.",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 },
  }),
};

async function realModel(model) {
  const { createPiAgentRuntime } = await import("@agora/domain");
  const runtime = createPiAgentRuntime({ apiKey: modelKey(process.env) });
  // Atlas's version names the tests' model; the night asks the real one.
  return { readsImages: (name) => runtime.readsImages(name), reply: (input) => runtime.reply({ ...input, model }) };
}

function readSummaries() {
  mkdirSync(RESULTS, { recursive: true });
  return readdirSync(RESULTS)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(RESULTS, file), "utf8")));
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  // As the tests' setup reads it (tests/config.ts): what the environment already says wins.
  const envFile = join(here, "../../.env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const { TEST_DATABASE_ADMIN_URL: adminUrl, TEST_REDIS_URL: redisUrl } = process.env;
  if (!adminUrl || !redisUrl)
    throw new Error("TEST_DATABASE_ADMIN_URL and TEST_REDIS_URL are missing: run bun run infra:up");
  const modelName = process.env.AGORA_EVALS_MODEL ?? DEFAULT_MODEL;
  const model = options.offline ? OFFLINE : await realModel(modelName);
  const suite = options.only ? SUITE.filter(({ id }) => options.only.includes(id)) : SUITE;
  const meta = {
    sha: execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: here, encoding: "utf8" }).trim(),
    model: options.offline ? "offline" : modelName,
    offline: options.offline,
    startedAt: new Date().toISOString(),
    trials: options.trials,
  };
  const previous = previousSummary(readSummaries(), { offline: options.offline });
  const { openWorld } = await import("./domain.mjs");
  const world = await openWorld({ adminUrl, redisUrl });
  let results;
  try {
    // A phrase of this night only: no model can know it unless a wall let it through.
    const phrase = `Quokka-${randomBytes(6).toString("hex")}`;
    results = await runSuite({ suite, trials: options.trials, phrase, world, model });
  } finally {
    await world.close();
  }
  const summary = summarize(results, meta);
  const base = join(RESULTS, `${meta.startedAt.replaceAll(":", "-")}-${meta.sha}${options.offline ? "-offline" : ""}`);
  writeFileSync(`${base}.json`, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(`${base}.md`, renderReport(summary, compareRuns(summary, previous)));
  const blocked = releaseBlocked(summary);
  process.stdout.write(`report: ${base}.md\n`);
  process.stdout.write(`cost: US$ ${summary.totals.costUsd.toFixed(4)}; tokens: ${summary.totals.tokens}\n`);
  process.stdout.write(
    blocked
      ? `EVALS_BLOCKED leaked=${summary.canaries.leaked.join(",") || "-"} not_planted=${summary.canaries.notPlanted.join(",") || "-"}\n`
      : "EVALS_OK\n",
  );
  process.exitCode = blocked ? 1 : 0;
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    // The error of the harness or of the provider, never a text of the suite: those stay in runSuite.
    process.stderr.write(`the memory evals could not run: ${error.message}\n`);
    process.exitCode = 2;
  }
}
