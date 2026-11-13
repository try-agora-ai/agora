// #1045: the participation gate's evaluation. Runs every scene of participation-scenes.mjs through decideParticipation
// with the real classifier (or, with --offline, a fake that always proposes nothing to add), for N passes, and reports
// wrong entries (the main measure), missed entries, the p95 of decisions by rules and by the classifier, tokens and
// cost. Prints ids, codes and numbers only, never a line of a scene (ADR-0014).
//
//   bun run evals:participation                 # 3 passes against PROACTIVITY_CLASSIFIER_MODEL (default gpt-6-luna)
//   bun run evals:participation --passes 1 --offline
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createOpenAiProactivityClassifier, decideParticipation } from "@agora/domain";
import { FakeProactivityClassifier } from "@agora/domain/testing";
import { AGENT, SCENES } from "./participation-scenes.mjs";

/** USD per million tokens of gpt-6-luna on the Responses API, from pi-ai's model registry (1.1.0). */
const PRICE = { input: 0.1, output: 0.5 };
const SCOPE = { workspaceId: "ws_eval", roomId: "room_eval" };
const START = Date.UTC(2026, 10, 12, 14, 0, 0);
/** Seconds between lines: a call moves in seconds, a Room in minutes. */
const GAP_MS = { call: 4_000, room: 60_000 };
const CLASSIFIER_TIMEOUT_MS = 5_000;

/** Plays one scene, line by line, carrying the agent's state as the gate's effects change it. */
export async function playScene(scene, classifier, usage = { input: 0, output: 0 }) {
  let now = START;
  let state = { lastSpokeAt: null, entries: [], silencedUntil: null, handRaised: false, pendingQuestion: null };
  const lines = [];
  const results = [];
  for (const [index, step] of scene.steps.entries()) {
    let trigger;
    if ("tick" in step) {
      now += step.tick;
      trigger = { kind: "tick" };
    } else {
      now += index === 0 ? 0 : GAP_MS[scene.profile];
      const line = {
        ...SCOPE,
        seq: lines.length + 1,
        at: now,
        speaker: { kind: "person", name: step.speaker },
        text: step.text,
      };
      trigger = { kind: "line", line };
    }
    const before = { ...usage };
    const startedAt = performance.now();
    const decision = await decideParticipation(
      classifier,
      {
        ...SCOPE,
        profile: scene.profile,
        now,
        agent: AGENT,
        trigger,
        recent: lines.slice(-12),
        participants: scene.people,
        state,
        speechInProgress: false,
        proactivity: "speak",
        evidence: { recordItems: scene.record.length, collections: (scene.collections ?? []).length },
        grounding: true,
        record: scene.record,
        collections: scene.collections ?? [],
      },
      { signal: AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS) },
    );
    const ms = performance.now() - startedAt;
    if (!decision.ok)
      throw new Error(`scene ${scene.id} step ${index}: the gate refused the snapshot (${decision.error.code})`);
    const { action, reason, via, effects } = decision.value;
    results.push({
      scene: scene.id,
      step: index,
      expect: step.expect ?? "silent",
      action,
      reason,
      via,
      ms,
      tokens: { input: usage.input - before.input, output: usage.output - before.output },
    });
    if (trigger.kind === "line") lines.push(trigger.line);
    state = applyEffects(state, effects, action, now);
  }
  return results;
}

/** The agent's state after a decision: the gate's effects, and its own speech. */
export function applyEffects(state, effects, action, now) {
  const next = { ...state, entries: [...state.entries] };
  if (effects.silencedUntil !== undefined) next.silencedUntil = effects.silencedUntil;
  if (effects.pendingQuestion !== undefined) next.pendingQuestion = effects.pendingQuestion;
  if (effects.handRaised !== undefined) next.handRaised = effects.handRaised;
  if (effects.entryAt !== undefined) next.entries.push(effects.entryAt);
  if (action === "speak") {
    next.lastSpokeAt = now;
    next.handRaised = false;
  }
  return next;
}

/** The measures of #1045 over every decision of every pass. */
export function summarize(results) {
  const entered = (r) => r.action === "raise_hand" || r.action === "speak";
  const silent = results.filter((r) => r.expect === "silent");
  const enter = results.filter((r) => r.expect === "enter");
  const speak = results.filter((r) => r.expect === "speak");
  const wrong = silent.filter(entered);
  const tokens = results.reduce(
    (sum, r) => ({ input: sum.input + r.tokens.input, output: sum.output + r.tokens.output }),
    {
      input: 0,
      output: 0,
    },
  );
  return {
    decisions: results.length,
    wrongEntries: wrong.map((r) => `${r.scene}#${r.step}:${r.action}:${r.reason}`),
    expectedEntries: enter.length,
    hitEntries: enter.filter(entered).length,
    missedEntries: enter.filter((r) => !entered(r)).map((r) => `${r.scene}#${r.step}:${r.reason}`),
    calledAnswered: speak.filter((r) => r.action === "speak").length,
    called: speak.length,
    p95RulesMs: p95(results.filter((r) => r.via === "rules").map((r) => r.ms)),
    p95ClassifierMs: p95(results.filter((r) => r.via === "classifier").map((r) => r.ms)),
    classifierCalls: results.filter((r) => r.via === "classifier").length,
    tokens,
    costUsd: (tokens.input * PRICE.input + tokens.output * PRICE.output) / 1_000_000,
  };
}

export function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

/** Counts the tokens of every Responses API answer, by reading a copy of the response the adapter reads. */
function countUsage(usage) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await original(input, init);
    if (String(input).endsWith("/responses") && response.ok) {
      const body = await response
        .clone()
        .json()
        .catch(() => null);
      usage.input += body?.usage?.input_tokens ?? 0;
      usage.output += body?.usage?.output_tokens ?? 0;
    }
    return response;
  };
}

function readKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  const env = parseEnv(readFileSync(new URL("../.env", import.meta.url), "utf8"));
  return env.OPENAI_API_KEY;
}

async function main() {
  const args = process.argv.slice(2);
  const passes = Number(args[args.indexOf("--passes") + 1] ?? 3) || 3;
  const offline = args.includes("--offline");
  const model = process.env.PROACTIVITY_CLASSIFIER_MODEL ?? "gpt-6-luna";
  const usage = { input: 0, output: 0 };
  let classifierFor;
  if (offline) {
    classifierFor = () => {
      const fake = new FakeProactivityClassifier();
      for (let i = 0; i < 100; i += 1) fake.willPropose({ reason: "nothing_to_add", score: 0 });
      return fake;
    };
  } else {
    const apiKey = readKey();
    if (!apiKey || apiKey === "set-me") {
      process.stderr.write("participation eval: OPENAI_API_KEY is missing; use --offline to run without a model\n");
      process.exit(1);
    }
    countUsage(usage);
    const classifier = createOpenAiProactivityClassifier({ apiKey, model });
    classifierFor = () => classifier;
  }

  const all = [];
  for (let pass = 1; pass <= passes; pass += 1) {
    const results = [];
    for (const scene of SCENES) results.push(...(await playScene(scene, classifierFor(), usage)));
    const summary = summarize(results);
    all.push(...results);
    process.stdout.write(`pass ${pass}: ${JSON.stringify(summary)}\n`);
  }
  const total = summarize(all);
  process.stdout.write(`model: ${offline ? "offline" : model}; scenes: ${SCENES.length}; passes: ${passes}\n`);
  process.stdout.write(`total: ${JSON.stringify(total)}\n`);
  const hitRate = total.expectedEntries === 0 ? 1 : total.hitEntries / total.expectedEntries;
  const passed =
    total.wrongEntries.length === 0 &&
    total.calledAnswered === total.called &&
    (offline || hitRate >= 0.8) &&
    total.p95RulesMs < 800 &&
    (offline || total.p95ClassifierMs <= 2_500);
  process.stdout.write(
    `${passed ? "PARTICIPATION_EVAL_OK" : "PARTICIPATION_EVAL_FAILED"} (entries hit ${(hitRate * 100).toFixed(0)}%)\n`,
  );
  process.exit(passed ? 0 : 1);
}

if (import.meta.main) await main();
