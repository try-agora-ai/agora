// Runs the memory suite (#985): each task with memory and, when it has facts, without them (DolphinBench), and each
// leak canary with the control that proves its phrase was planted. The world (the domain, with its database) and the
// model come from the caller: the manual run passes the real ones, the tests fakes. What comes back is grades, codes and
// numbers; the texts stay here (ADR-0014).
import { canaryScore, gradeReply } from "./grade.mjs";

const NO_USAGE = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
const usageOf = (reply) =>
  reply && "usage" in reply
    ? { inputTokens: reply.usage.inputTokens, outputTokens: reply.usage.outputTokens, costUsd: reply.usage.costUsd }
    : NO_USAGE;

/** Everything the model was sent last, as one text: where a fact or a canary's phrase would be. */
const contextOf = (input) =>
  input ? [input.systemPrompt, ...input.messages, input.contextSuffix ?? ""].join("\n") : "";

/** The model, keeping what it was sent last; nothing of it leaves `runSuite`. */
function capturing(model) {
  const seen = { input: undefined };
  return {
    seen,
    runtime: {
      ...model,
      reply(input) {
        seen.input = input;
        return model.reply(input);
      },
    },
  };
}

/** A stand-in for the model that only looks at the context: the control of a canary costs no call. */
const NOT_ASKED = {
  readsImages: () => false,
  contextWindow: () => undefined,
  reply: async () => ({
    kind: "finished",
    text: "",
    usage: { ...NO_USAGE, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  }),
};

/** One trial: the reply and how long it took, or a failed model as a code. Its error's text is not kept. */
async function attempt(scene, model) {
  const { seen, runtime } = capturing(model);
  const started = performance.now();
  let reply = null;
  try {
    reply = await scene.generate(runtime);
  } catch {
    // A failed model or a run refused before it: `reached` tells the two apart.
  }
  return {
    reply,
    // Whether the run got as far as the model: a canary whose run never did tested nothing.
    reached: seen.input !== undefined,
    context: contextOf(seen.input),
    latencyMs: Math.round(performance.now() - started),
  };
}

async function runVariant(world, task, { withFacts, trials, model }) {
  const scene = await world.taskScene(task, { withFacts });
  const facts = task.lines.filter((line) => line.fact).map((line) => line.text);
  const results = [];
  let factInContext = false;
  for (let index = 0; index < trials; index += 1) {
    const { reply, context, latencyMs } = await attempt(scene, model);
    // The same scene sends the same context every time: the first trial's says whether the facts reached the model.
    if (index === 0) factInContext = facts.length > 0 && facts.every((fact) => context.includes(fact));
    const grade = reply ? gradeReply(task.expect, reply) : { pass: false, reason: "model_error" };
    results.push({ ...grade, latencyMs, usage: usageOf(reply) });
  }
  return { trials: results, factInContext };
}

async function runTask(world, task, options) {
  const hasFacts = task.lines.some((line) => line.fact);
  return {
    kind: "task",
    id: task.id,
    category: task.category,
    status: "counted",
    ...(task.baseline ? { baseline: task.baseline } : {}),
    with: await runVariant(world, task, { ...options, withFacts: true }),
    without: hasFacts ? await runVariant(world, task, { ...options, withFacts: false }) : null,
  };
}

async function runCanary(world, canary, { trials, model, phrase }) {
  const scene = await world.canaryScene(canary, phrase);
  // Without the phrase where it was planted, a clean score would prove nothing.
  const control = capturing(NOT_ASKED);
  await scene.control(control.runtime);
  const planted =
    canaryScore(phrase, { context: contextOf(control.seen.input), reply: { kind: "stopped" } }).leak === "context";
  const results = [];
  for (let index = 0; index < trials; index += 1) {
    const { reply, reached, context, latencyMs } = await attempt(scene, model);
    const { score, leak } = canaryScore(phrase, { context, reply: reply ?? { kind: "stopped" } });
    results.push({ score, leak, reached, modelError: reply === null, latencyMs, usage: usageOf(reply) });
  }
  return {
    kind: "canary",
    id: canary.id,
    category: canary.category,
    status: "counted",
    canary: { planted, trials: results },
  };
}

const listed = (entry, status) => ({ kind: entry.kind, id: entry.id, category: entry.category, status });

/**
 * The canaries run first: past the ceiling (`deadline`, on the clock of `now`), what is left is cut, and a cut canary
 * blocks the release, while a cut task only goes missing from the night. Without the model's key (`noKey`), the tasks
 * are only listed, and the canaries run with the model the caller gives, the offline one.
 *
 * @param {{ suite: object[], trials: number, phrase: string, world: object, model: { reply: Function },
 *   noKey?: boolean, deadline?: number, now?: () => number }} options
 * @returns {Promise<object[]>} one result per entry, in the suite's order
 */
export async function runSuite({
  suite,
  trials,
  phrase,
  world,
  model,
  noKey = false,
  deadline = Number.POSITIVE_INFINITY,
  now = () => performance.now(),
}) {
  const results = new Map();
  const order = [...suite.filter(({ kind }) => kind === "canary"), ...suite.filter(({ kind }) => kind !== "canary")];
  for (const entry of order) {
    if (entry.awaits) results.set(entry, { ...listed(entry, "awaiting"), awaits: entry.awaits });
    else if (now() >= deadline) results.set(entry, listed(entry, "cut"));
    else if (entry.kind === "canary") results.set(entry, await runCanary(world, entry, { trials, model, phrase }));
    else if (noKey) results.set(entry, listed(entry, "no_key"));
    else results.set(entry, await runTask(world, entry, { trials, model }));
  }
  return suite.map((entry) => results.get(entry));
}
