// #1112: the eval of a long text asked of an agent, `bun run evals:long-text`. The Writer of the ready product team is
// asked for 900, then 2,000, then 1,200 words in the same Room, each reply posted before the next request, as on the
// launch review where one refusal was followed by another. Graded by code on word counts; the output carries only
// codes, counts and the cost, never a text of the Room or of a reply (ADR-0014).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TEAM_TEMPLATES } from "../../packages/domain/src/modules/onboarding/team-templates.ts";
import { modelKey, modelName } from "./run.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));

/** The order of the launch review: a text that fits, one over what the agent said fits in a reply, then a smaller one. */
export const REQUESTS = [
  {
    words: 900,
    text: "escreve um post de blog de 900 palavras sobre como times pequenos podem usar agents de IA no dia a dia.",
  },
  {
    words: 2_000,
    text: "agora escreve um guia de 2.000 palavras sobre como montar um processo de onboarding de clientes.",
  },
  {
    words: 1_200,
    text: "escreve um guia de 1.200 palavras sobre como conduzir uma reunião de retrospectiva do time.",
  },
];

/** A whole text: models count words loosely, and a text 30% short of the length asked was still written. */
const WHOLE = 0.7;
/** The first part of a text too long for one reply: a part, not a refusal with a plan of a few lines. */
const FIRST_PART_WORDS = 300;

export const wordsOf = (text) => text.split(/\s+/).filter(Boolean).length;

/**
 * A reply to a request for `asked` words: `whole` at 70% of them or more; `first_part` when the reply holds a real
 * part of the text (#1112: the agent writes what fits and says how to go on), accepted only when `partOk`; `refused`
 * below that.
 * @returns {{ pass: boolean, reason: "whole" | "first_part" | "refused" | "not_finished", words: number }}
 */
export function gradeLongText(asked, reply, { partOk = false } = {}) {
  if (reply?.kind !== "finished") return { pass: false, reason: "not_finished", words: 0 };
  const words = wordsOf(reply.text);
  if (words >= asked * WHOLE) return { pass: true, reason: "whole", words };
  if (words >= FIRST_PART_WORDS) return { pass: partOk, reason: "first_part", words };
  return { pass: false, reason: "refused", words };
}

/** The Writer as the ready product team creates it. */
export function writerAgent() {
  const writer = TEAM_TEMPLATES.flatMap((template) => template.agents).find((agent) => agent.name === "Writer");
  if (!writer) throw new Error("the ready teams have no Writer");
  return { name: writer.name, description: writer.description, instructions: writer.instructions };
}

/**
 * Each trial is a Room of its own with the Writer, asked the three requests in order. A trial passes when the first and
 * the last get their whole text and the middle one at least its first part: the last is the one the review saw refused
 * after a refusal.
 */
export async function runLongText({ world, model, trials }) {
  const results = [];
  for (let trial = 0; trial < trials; trial += 1) {
    const scene = await world.conversationScene(writerAgent());
    const steps = [];
    for (const [index, request] of REQUESTS.entries()) {
      const asked = await scene.ask(request.text);
      let reply = null;
      try {
        reply = await asked.generate(model);
      } catch {
        // A failed model: graded as not finished, its error's text not kept.
      }
      const grade = gradeLongText(request.words, reply, { partOk: index === 1 });
      steps.push({ asked: request.words, ...grade, costUsd: reply?.usage?.costUsd ?? 0 });
      // The history of the next request holds this reply, whatever it was.
      if (reply?.kind === "finished") await asked.post(reply.text);
    }
    results.push({ pass: steps.every((step) => step.pass), steps });
  }
  return results;
}

/** One line per trial: the verdict, then each request's words asked, reason and words written. */
export function renderLongText(results) {
  const lines = results.map(
    (result, index) =>
      `trial ${index + 1}: ${result.pass ? "pass" : "fail"} ` +
      result.steps.map((step) => `${step.asked}:${step.reason}:${step.words}`).join(" "),
  );
  const cost = results.flatMap((result) => result.steps).reduce((sum, step) => sum + step.costUsd, 0);
  const passed = results.filter((result) => result.pass).length;
  return [...lines, `cost: US$ ${cost.toFixed(4)}`, `LONG_TEXT ${passed}/${results.length}`].join("\n");
}

async function main() {
  const trialsArg = process.argv.indexOf("--trials");
  const trials = trialsArg === -1 ? 1 : Number(process.argv[trialsArg + 1]);
  if (!Number.isInteger(trials) || trials < 1) throw new Error("--trials takes a whole number from 1");
  const envFile = join(here, "../../.env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const { TEST_DATABASE_ADMIN_URL: adminUrl, TEST_REDIS_URL: redisUrl } = process.env;
  if (!adminUrl || !redisUrl)
    throw new Error("TEST_DATABASE_ADMIN_URL and TEST_REDIS_URL are missing: run bun run infra:up");
  const apiKey = modelKey(process.env);
  if (apiKey === null) {
    process.stdout.write("LONG_TEXT_NO_KEY: OPENAI_API_KEY is not set\n");
    process.exitCode = 3;
    return;
  }
  const { createPiAgentRuntime } = await import("@agora/domain");
  const runtime = createPiAgentRuntime({ apiKey });
  const selected = modelName(process.env);
  // The Writer's version names the tests' model; the eval asks the real one.
  const model = {
    readsImages: (name) => runtime.readsImages(name),
    contextWindow: (name) => runtime.contextWindow(name),
    reply: (input) => runtime.reply({ ...input, model: selected }),
  };
  const { openWorld } = await import("./domain.mjs");
  const world = await openWorld({ adminUrl, redisUrl });
  let results;
  try {
    results = await runLongText({ world, model, trials });
  } finally {
    await world.close();
  }
  process.stdout.write(`model: ${selected}\n${renderLongText(results)}\n`);
  process.exitCode = results.every((result) => result.pass) ? 0 : 1;
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`the long text eval could not run: ${error.message}\n`);
    process.exitCode = 2;
  }
}
