// #1328: the turn-taking decider's evaluation. Plays every case of turn-taking-cases.mjs through a decider, for N passes,
// and reports, over every (case, agent) pair: accuracy, precision and recall of "answers", the confusion matrix per
// category and per channel, the cases that failed, the p95 of a decision by rules and by the judge, tokens and cost.
// Prints case ids, codes and numbers only, never a line of a case (ADR-0014).
//
//   bun run evals:turn-taking                       # 3 passes of the unified decider against TURN_JUDGE_MODEL (gpt-6-luna)
//   bun run evals:turn-taking --passes 1 --offline  # the rules alone, with a judge that always says "between people"
//   bun run evals:turn-taking --decider mentions    # the chat before #1328: only an @mention calls an agent
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { AGENTS, CASES } from "./turn-taking-cases.mjs";

/** USD per million tokens of gpt-6-luna on the Responses API, from pi-ai's model registry (1.1.0). */
const PRICE = { input: 0.1, output: 0.5 };
const SCOPE = { workspaceId: "ws_eval", roomId: "room_eval" };
const START = Date.UTC(2026, 10, 24, 14, 0, 0);
/** Between lines: a call moves in seconds, a Room's chat in a minute or so. */
const GAP_MS = { text: 60_000, voice: 4_000 };
const JUDGE_TIMEOUT_MS = 5_000;

/** The case's lines as the decider reads them: the history, then the line to decide, a person's or an agent's. */
export function linesOf(turnCase) {
  const all = [...turnCase.history, turnCase.line];
  return all.map(([speaker, text], index) => {
    const isAgent = turnCase.agents.includes(speaker);
    return {
      ...SCOPE,
      seq: index + 1,
      at: START + index * GAP_MS[turnCase.channel],
      speaker: isAgent ? { kind: "agent", name: speaker, id: `agent_${speaker}` } : { kind: "person", name: speaker },
      text,
    };
  });
}

/** The agents of the case as the decider reads them: id, name and catalog description. */
export function agentsOf(turnCase) {
  return turnCase.agents.map((name) => ({ id: `agent_${name}`, name, description: AGENTS[name] }));
}

/**
 * How a decision scores against the case's key, per agent: an agent of `respond` that answered is a true positive, one
 * that did not a false negative; `oneOf` is one positive answered by any one of its agents, and a second of them is a
 * false positive; any other agent that answered is a false positive, one that stayed silent a true negative.
 */
export function scoreCase(turnCase, responders) {
  const answered = new Set(responders);
  const respond = turnCase.respond ?? [];
  const oneOf = turnCase.oneOf ?? [];
  const score = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const agent of respond) score[answered.has(agent) ? "tp" : "fn"] += 1;
  if (oneOf.length > 0) {
    const took = oneOf.filter((agent) => answered.has(agent)).length;
    score[took > 0 ? "tp" : "fn"] += 1;
    score.fp += Math.max(0, took - 1);
    score.tn += oneOf.length - 1 - Math.max(0, took - 1);
  }
  for (const agent of turnCase.agents) {
    if (respond.includes(agent) || oneOf.includes(agent)) continue;
    score[answered.has(agent) ? "fp" : "tn"] += 1;
  }
  return score;
}

const add = (a, b) => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn, tn: a.tn + b.tn });
const ZERO = { tp: 0, fp: 0, fn: 0, tn: 0 };
const ratio = (part, whole) => (whole === 0 ? 1 : part / whole);

/** The measures of #1328 over results: `{ id, category, channel, score, via, ms, tokens }` per case and pass. */
export function summarize(results) {
  const total = results.reduce((sum, r) => add(sum, r.score), ZERO);
  const groups = (key) => {
    const by = new Map();
    for (const r of results) {
      const group = by.get(r[key]) ?? { cases: 0, right: 0, ...ZERO };
      Object.assign(group, add(group, r.score), {
        cases: group.cases + 1,
        right: group.right + (r.score.fp + r.score.fn === 0 ? 1 : 0),
      });
      by.set(r[key], group);
    }
    return Object.fromEntries([...by.entries()].sort(([a], [b]) => a.localeCompare(b)));
  };
  const tokens = results.reduce(
    (sum, r) => ({ input: sum.input + r.tokens.input, output: sum.output + r.tokens.output }),
    { input: 0, output: 0 },
  );
  const failed = results.filter((r) => r.score.fp + r.score.fn > 0);
  return {
    cases: results.length,
    caseAccuracy: ratio(results.length - failed.length, results.length),
    accuracy: ratio(total.tp + total.tn, total.tp + total.tn + total.fp + total.fn),
    precision: ratio(total.tp, total.tp + total.fp),
    recall: ratio(total.tp, total.tp + total.fn),
    confusion: total,
    byCategory: groups("category"),
    byChannel: groups("channel"),
    failed: tally(failed.map((r) => `${r.id}:${r.score.fp > 0 ? "fp" : ""}${r.score.fn > 0 ? "fn" : ""}`)),
    p95RulesMs: p95(results.filter((r) => r.via === "rules").map((r) => r.ms)),
    p95JudgeMs: p95(results.filter((r) => r.via === "judge").map((r) => r.ms)),
    judgeCalls: results.filter((r) => r.via === "judge").length,
    tokens,
    costUsd: (tokens.input * PRICE.input + tokens.output * PRICE.output) / 1_000_000,
  };
}

/** Each failure once, with how many passes it failed in when more than one: "case:fp×3". */
function tally(failures) {
  const counts = new Map();
  for (const failure of failures) counts.set(failure, (counts.get(failure) ?? 0) + 1);
  return [...counts].map(([failure, count]) => (count > 1 ? `${failure}×${count}` : failure));
}

export function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

/**
 * The unified decider of #1328 on one case: the rules first, the judge for what they leave open. A question in a call
 * that waits for a person is played on: nobody answers it, so the decider is asked again once its wait is over.
 */
export function unifiedDecider(decideTurn, judge) {
  return async (turnCase) => {
    const lines = linesOf(turnCase);
    const line = lines.at(-1);
    const input = {
      ...SCOPE,
      channel: turnCase.channel,
      now: line.at,
      agents: agentsOf(turnCase),
      people: turnCase.people,
      mentions: (turnCase.mentions ?? []).map((name) => `agent_${name}`),
      trigger: { kind: "line", line },
      recent: lines.slice(0, -1),
      states: {},
      mode: "natural",
    };
    let decided = await decideTurn(judge, input, { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) });
    if (!decided.ok) throw new Error(`case ${turnCase.id}: the decider refused the snapshot (${decided.error.code})`);
    if (decided.value.waitMs !== undefined) {
      const states = Object.fromEntries(decided.value.agents.map((one) => [one.agentId, one.state]));
      decided = await decideTurn(
        judge,
        { ...input, now: line.at + decided.value.waitMs, trigger: { kind: "tick" }, recent: lines, states },
        { signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS) },
      );
      if (!decided.ok) throw new Error(`case ${turnCase.id}: the decider refused the tick (${decided.error.code})`);
    }
    const { agents, via } = decided.value;
    return {
      responders: agents.filter((one) => one.action !== "silent").map((one) => one.agentId.replace(/^agent_/, "")),
      via,
    };
  };
}

/** The chat before #1328: only an @mention of a person calls an agent (`selectAgentsToRun`). */
export function mentionsDecider() {
  return async (turnCase) => {
    const byPerson = !turnCase.agents.includes(turnCase.line[0]);
    return { responders: byPerson ? (turnCase.mentions ?? []) : [], via: "rules" };
  };
}

/** Plays every case once through `decide`, timing it and counting the tokens it spent. */
export async function playCases(cases, decide, usage = { input: 0, output: 0 }) {
  const results = [];
  for (const turnCase of cases) {
    const before = { ...usage };
    const startedAt = performance.now();
    const { responders, via } = await decide(turnCase);
    results.push({
      id: turnCase.id,
      category: turnCase.category,
      channel: turnCase.channel,
      score: scoreCase(turnCase, responders),
      via,
      ms: performance.now() - startedAt,
      tokens: { input: usage.input - before.input, output: usage.output - before.output },
    });
  }
  return results;
}

/** A judge for --offline: every line the rules leave open is between people. */
const offlineJudge = {
  model: "offline",
  async judge() {
    return { to: "people", agents: [] };
  },
};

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

const percent = (value) => `${(value * 100).toFixed(1)}%`;

/** The report of one summary: the headline, then the matrix per channel and per category. */
export function report(label, summary) {
  const rows = (groups) =>
    Object.entries(groups).map(
      ([name, g]) =>
        `  ${name.padEnd(24)} cases ${String(g.cases).padStart(3)}  right ${String(g.right).padStart(3)}  tp ${g.tp} fp ${g.fp} fn ${g.fn} tn ${g.tn}`,
    );
  return [
    `${label}: cases ${summary.cases}, case accuracy ${percent(summary.caseAccuracy)}, accuracy ${percent(summary.accuracy)}, precision ${percent(summary.precision)}, recall ${percent(summary.recall)} (tp ${summary.confusion.tp} fp ${summary.confusion.fp} fn ${summary.confusion.fn} tn ${summary.confusion.tn})`,
    `  judge calls ${summary.judgeCalls}, p95 rules ${summary.p95RulesMs.toFixed(2)} ms, p95 judge ${summary.p95JudgeMs.toFixed(0)} ms, tokens ${summary.tokens.input}/${summary.tokens.output}, US$ ${summary.costUsd.toFixed(4)}`,
    " by channel:",
    ...rows(summary.byChannel),
    " by category:",
    ...rows(summary.byCategory),
    ` failed: ${summary.failed.join(" ") || "none"}`,
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const passes = Number(option("--passes", "3")) || 3;
  const offline = args.includes("--offline");
  const deciderName = option("--decider", "unified");
  const only = option("--only", undefined);
  const model = process.env.TURN_JUDGE_MODEL ?? "gpt-6-luna";
  const usage = { input: 0, output: 0 };
  let decide;
  if (deciderName === "mentions") decide = mentionsDecider();
  else if (deciderName === "unified") {
    const { createOpenAiTurnJudge, decideTurn } = await import("@agora/domain");
    let judge = offlineJudge;
    if (!offline) {
      const apiKey = readKey();
      if (!apiKey || apiKey === "set-me") {
        process.stderr.write("turn-taking eval: OPENAI_API_KEY is missing; use --offline to run without a model\n");
        process.exit(1);
      }
      countUsage(usage);
      judge = createOpenAiTurnJudge({ apiKey, model });
    }
    decide = unifiedDecider(decideTurn, judge);
  } else {
    process.stderr.write(`turn-taking eval: unknown decider ${deciderName} (unified, mentions)\n`);
    process.exit(1);
  }
  const cases = only === undefined ? CASES : CASES.filter((one) => one.id.startsWith(only));

  const all = [];
  for (let pass = 1; pass <= passes; pass += 1) {
    const results = await playCases(cases, decide, usage);
    all.push(...results);
    process.stdout.write(`${report(`pass ${pass}`, summarize(results))}\n\n`);
  }
  const total = summarize(all);
  const label = deciderName === "unified" && !offline ? `unified (${model})` : deciderName;
  process.stdout.write(`decider: ${label}; cases: ${cases.length}; passes: ${passes}\n`);
  process.stdout.write(`${report("total", total)}\n`);
  const passed = total.recall >= 0.9 && total.precision >= 0.9;
  process.stdout.write(
    `${passed ? "TURN_TAKING_EVAL_OK" : "TURN_TAKING_EVAL_BELOW_TARGET"} (precision ${percent(total.precision)}, recall ${percent(total.recall)}; target 90% and 90%)\n`,
  );
  process.exit(passed ? 0 : 1);
}

if (import.meta.main) await main();
