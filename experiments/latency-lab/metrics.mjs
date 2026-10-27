import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { percentiles } from "./common.mjs";

/** Below this many observations a cell describes too little of the sample to be compared (the 2026-10-26 method). */
export const MINIMUM_OBSERVATIONS = 20;

/**
 * The statements the API instance sent to Postgres to deliver one message to every stream that follows its Room.
 * The reads run on the Valkey subscriber's callback, so they carry its trace, not the POST's: the count takes the
 * traces of the "room events delivered" records of this seq, from the notice until the sample settled. Another
 * request (a POST /read, a heartbeat) has a trace of its own and stays out.
 */
export function deliveryQueries(probes, row) {
  const appended = probes.find((p) => p.message === "room event appended" && p.eventId === row.eventId);
  if (!appended) throw new Error(`Missing append ${row.eventId}`);
  const notice = probes.find((p) => p.kind === "publish" && p.trace_id === appended.trace_id && p.seq === appended.seq);
  if (!notice) throw new Error(`Missing notice ${row.eventId}`);
  const traces = new Set(
    probes
      .filter((p) => p.message === "room events delivered" && p.roomId === appended.roomId && p.seq === appended.seq)
      .map((p) => p.trace_id),
  );
  const statements = probes.filter(
    (p) => p.kind === "sql" && traces.has(p.trace_id) && p.began >= notice.began && p.began <= row.settled,
  );
  return { statements: statements.length, selects: statements.filter((p) => p.operation === "SELECT").length };
}

/** The one difference that may be negative for real: the pending bubble can come after the HTTP answer. */
export const SIGNED_METRICS = new Set(["otimismo atual: vantagem sobre aguardar HTTP"]);

/**
 * Percentiles of each (metric, people, RTT) cell. An observation below zero is invalid (two clocks that disagreed,
 * never a real order) and leaves the cell; a cell short of the minimum is refused instead, saying how many were.
 */
export function cells(values) {
  const groups = new Map();
  for (const value of values) {
    const key = JSON.stringify([value.metric, value.count, value.rtt]);
    const group = groups.get(key) ?? { valid: [], invalid: 0 };
    if (value.value < 0 && !SIGNED_METRICS.has(value.metric)) group.invalid++;
    else group.valid.push(value.value);
    groups.set(key, group);
  }
  const accepted = [];
  const refused = [];
  for (const [key, { valid, invalid }] of groups) {
    const [metric, count, rtt] = JSON.parse(key);
    if (valid.length < MINIMUM_OBSERVATIONS || invalid)
      refused.push({ metric, count, rtt, n: valid.length, ...(invalid ? { invalid } : {}) });
    else accepted.push({ metric, count, rtt, ...percentiles(valid) });
  }
  return { accepted, refused };
}

/**
 * The passes of a run whose sampling finished: `complete.json` is written only after the last sample, and a failed
 * sample leaves `failure.jsonl` (a sample is never repeated). Anything else was interrupted and is not read.
 */
export function completedPasses(root) {
  const accepted = [];
  const interrupted = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const pass = join(root, entry.name);
    if (existsSync(join(pass, "complete.json")) && !existsSync(join(pass, "failure.jsonl"))) accepted.push(pass);
    else interrupted.push(pass);
  }
  return { accepted, interrupted };
}

/**
 * From the server warning this person's stream at the end of its lifetime (closing in older versions) to the first ready of the next one. The
 * request id ties the close to the person: "room subscription started" logs both under the same request logger.
 */
export function plannedCloseToReady(probes, row) {
  const own = new Set(
    probes.filter((p) => p.message === "room subscription started" && p.userId === row.userId).map((p) => p.requestId),
  );
  const ready = row.marks.find((m) => m.kind === "ready");
  if (!ready) throw new Error(`Missing ready after the planned close: ${row.i}`);
  const candidates = probes.filter(
    (p) =>
      (p.message === "realtime stream rotating" || p.message === "realtime stream closed") &&
      p.reason === "lifetime" &&
      own.has(p.requestId) &&
      p.at >= row.start &&
      p.at <= ready.at,
  );
  const close = candidates.filter((p) => p.message === "realtime stream rotating").at(-1) ?? candidates.at(-1);
  if (!close) throw new Error(`Missing planned close: ${row.i}`);
  return ready.at - close.at;
}

/**
 * Mention to the first sign of the agent on the recipient's frame: the working line. The label beside the mention does
 * not exist yet (#392); its selector joins the probe when it does. A sample where the answer came before any line
 * counts the answer, and says so.
 */
export function agentFirstSignal(row) {
  const line = row.marks.find((m) => m.kind === "agent-signal-frame" && m.at >= row.start);
  const answer = row.marks.find((m) => m.kind === "frame" && m.id === row.token);
  if (!answer) throw new Error(`Missing answer frame: ${row.i}`);
  const first = line && line.at <= answer.at ? line : answer;
  return { ms: first.at - row.start, answerFirst: first === answer };
}
