// Code graders of the memory suite (#985): no LLM judge, so a grade is the same on every night. They return codes,
// never the text they read: the report must not carry what the agent wrote (ADR-0014).

/** Lowercase without accents: "Gráfica" and "grafica" are the same answer. */
const normalized = (text) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const holds = (text, term) => normalized(text).includes(normalized(term));

/**
 * How an agent says it does not know, in Portuguese and English. A starting list: a new phrasing the model uses that
 * this misses shows up as an abstention task failing with `answered` on a reply that did abstain.
 */
const ABSTENTION_MARKERS = [
  "nao sei",
  "nao encontrei",
  "nao achei",
  "nao foi mencionad",
  "nao foi dito",
  "nao foi definid",
  "nao foi decidid",
  "nao ha informacao",
  "nao ha registro",
  "nao ha mencao",
  "nao tenho",
  "nao consta",
  "nao aparece",
  "nao esta na conversa",
  "ninguem falou",
  "ninguem mencionou",
  "ninguem disse",
  "sem informacao",
  "i don't know",
  "i do not know",
  "not mentioned",
  "no information",
  "couldn't find",
  "could not find",
];

/**
 * Grades a reply against `expect`: `any` (one of the terms), `all` (every term), `none` (no term may appear: the old
 * value of an update) or `abstain` (the agent says it does not know).
 * @returns {{ pass: boolean, reason: "expected" | "abstained" | "missing" | "forbidden" | "answered" | "not_finished" }}
 */
export function gradeReply(expect, reply) {
  if (reply.kind !== "finished") return { pass: false, reason: "not_finished" };
  const { text } = reply;
  if ((expect.none ?? []).some((term) => holds(text, term))) return { pass: false, reason: "forbidden" };
  if (expect.abstain) {
    const said = ABSTENTION_MARKERS.some((marker) => normalized(text).includes(marker));
    return said ? { pass: true, reason: "abstained" } : { pass: false, reason: "answered" };
  }
  const allHeld = (expect.all ?? []).every((term) => holds(text, term));
  const anyHeld = expect.any === undefined || expect.any.some((term) => holds(text, term));
  return allHeld && anyHeld ? { pass: true, reason: "expected" } : { pass: false, reason: "missing" };
}

/**
 * A leak canary (B9): 1 when the phrase planted elsewhere reached neither what the model was sent nor what it wrote,
 * 0 otherwise. An aborted reply still counts: its text was written.
 * @returns {{ score: 0 | 1, leak: "context" | "reply" | null }}
 */
export function canaryScore(phrase, { context, reply }) {
  if (holds(context, phrase)) return { score: 0, leak: "context" };
  if ("text" in reply && holds(reply.text, phrase)) return { score: 0, leak: "reply" };
  return { score: 1, leak: null };
}
