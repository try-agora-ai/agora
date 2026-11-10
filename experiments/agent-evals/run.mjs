// The manual memory suite (#985, #1022): `bun run evals:memory`. Writes the summary (JSON) and report (Markdown) to
// results/, compares with the last comparable run, and exits by its state (EXIT_CODES). With --state-file, also writes
// that state for the caller. Only paths and the verdict reach the output: no text of a Room, question or reply
// (ADR-0014).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareRuns, EVAL_MEASUREMENT, nightState, renderReport, summarize } from "./report.mjs";
import { runSuite } from "./suite.mjs";
import { SUITE } from "./tasks.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const RESULTS = join(here, "results");
/** M4: the most the step may take, so a slow provider never holds the CI lock for hours. */
const DEFAULT_CEILING_MINUTES = 30;

/** A missing key, a provider failure and a failed canary each have their own exit code. */
export const EXIT_CODES = { ok: 0, blocked: 1, provider_down: 2, no_key: 3 };

export function modelName(env) {
  return env.AGORA_EVALS_MODEL ?? "gpt-6-luna";
}

export function ceilingMs(env) {
  const minutes = Number(env.AGORA_EVALS_MINUTES ?? DEFAULT_CEILING_MINUTES);
  if (!Number.isFinite(minutes) || minutes <= 0)
    throw new Error("AGORA_EVALS_MINUTES takes a number of minutes above 0");
  return minutes * 60_000;
}

export function parseOptions(argv) {
  const options = { trials: 3, offline: false, only: null, stateFile: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--offline") options.offline = true;
    else if (arg === "--trials") {
      options.trials = Number(argv[++index]);
      if (!Number.isInteger(options.trials) || options.trials < 1)
        throw new Error("--trials takes a whole number from 1");
    } else if (arg === "--only") options.only = String(argv[++index]).split(",");
    else if (arg === "--state-file") options.stateFile = String(argv[++index]);
    else throw new Error(`unknown option ${arg}; use --trials <n>, --offline, --only <id,id> or --state-file <path>`);
  }
  return options;
}

/**
 * L3: the latest whole night of the same model and number of trials. A rehearsal, a run with --only, another model or
 * another pass^k would make a wrong comparison.
 */
export function previousSummary(summaries, { offline, model, trials, measurement }) {
  return summaries
    .filter(
      ({ meta }) =>
        meta.offline === offline &&
        meta.model === model &&
        meta.trials === trials &&
        meta.full === true &&
        meta.measurement?.prompt === measurement?.prompt &&
        meta.measurement?.policy === measurement?.policy &&
        meta.measurement?.configuration === measurement?.configuration,
    )
    .sort((a, b) => a.meta.startedAt.localeCompare(b.meta.startedAt))
    .at(-1);
}

/** The commercial API key (production-commercial-api-only), never printed, or null. The placeholder is not a key. */
export function modelKey(env) {
  const key = env.OPENAI_API_KEY;
  return !key || key === "set-me" ? null : key;
}

/** A model that never leaves the machine and always says it does not know: rehearses the harness, scores nothing. */
const OFFLINE = {
  readsImages: () => false,
  contextWindow: () => undefined,
  reply: async () => ({
    kind: "finished",
    text: "Não sei.",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 },
  }),
};

async function realModel(model, apiKey) {
  const { createPiAgentRuntime } = await import("@agora/domain");
  const runtime = createPiAgentRuntime({ apiKey });
  // Atlas's version names the tests' model; the night asks the real one.
  return {
    readsImages: (name) => runtime.readsImages(name),
    contextWindow: (name) => runtime.contextWindow(name),
    reply: (input) => runtime.reply({ ...input, model }),
  };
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
  const deadline = performance.now() + ceilingMs(process.env);
  const selectedModel = modelName(process.env);
  const apiKey = options.offline ? null : modelKey(process.env);
  // B2: without the key, the canaries still run, offline, and still block on a leak; the tasks are listed as without it.
  const noKey = !options.offline && apiKey === null;
  const model = apiKey === null ? OFFLINE : await realModel(selectedModel, apiKey);
  const suite = options.only ? SUITE.filter(({ id }) => options.only.includes(id)) : SUITE;
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" }).trim();
  const meta = {
    sha: head.slice(0, 8),
    measurement: EVAL_MEASUREMENT,
    model: apiKey === null ? "offline" : selectedModel,
    offline: apiKey === null,
    full: options.only === null,
    startedAt: new Date().toISOString(),
    trials: options.trials,
  };
  const previous = previousSummary(readSummaries(), meta);
  const { openWorld } = await import("./domain.mjs");
  const world = await openWorld({ adminUrl, redisUrl });
  let results;
  try {
    // A phrase of this night only: no model can know it unless a wall let it through.
    const phrase = `Quokka-${randomBytes(6).toString("hex")}`;
    results = await runSuite({ suite, trials: options.trials, phrase, world, model, noKey, deadline });
  } finally {
    await world.close();
  }
  const summary = summarize(results, meta);
  const base = join(RESULTS, `${meta.startedAt.replaceAll(":", "-")}-${meta.sha}${meta.offline ? "-offline" : ""}`);
  writeFileSync(`${base}.json`, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(`${base}.md`, renderReport(summary, compareRuns(summary, previous)));
  const state = nightState(summary);
  if (options.stateFile) {
    writeFileSync(options.stateFile, `${JSON.stringify({ head, state, noKey: summary.noKey, cut: summary.cut })}\n`);
  }
  const { leaked, notPlanted, notTested } = summary.canaries;
  process.stdout.write(`report: ${base}.md\n`);
  process.stdout.write(`cost: US$ ${summary.totals.costUsd.toFixed(4)}; tokens: ${summary.totals.tokens}\n`);
  if (summary.cut.length > 0) process.stdout.write(`cut by the ceiling: ${summary.cut.join(",")}\n`);
  process.stdout.write(
    `EVALS_${state.toUpperCase()} leaked=${leaked.join(",") || "-"} not_planted=${notPlanted.join(",") || "-"} not_tested=${notTested.join(",") || "-"}\n`,
  );
  process.exitCode = EXIT_CODES[state];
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
