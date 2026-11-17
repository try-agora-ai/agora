import assert from "node:assert/strict";
import { test } from "node:test";
import { CHIT_CHAT, DEDUPE_PAIRS, PROPOSALS } from "./datasets.mjs";
import { fillerText, SUITE } from "./tasks.mjs";

const EPIC_SLICES = [986, 987, 988, 989, 990, 991, 992, 993];
const tasks = SUITE.filter(({ kind }) => kind === "task");
const fillerOf = (task) => task.lines.reduce((total, line) => total + (line.filler ?? 0), 0);

// fails if: two entries share an id, and one night's result overwrites the other's in the comparison
test("every entry of the suite has its own id", () => {
  const ids = SUITE.map(({ id }) => id);
  assert.deepEqual(
    ids.filter((id, index) => ids.indexOf(id) !== index),
    [],
  );
});

// fails if: a category of research B9 (LongMemEval) or the paraphrase of the vector index trigger has no task running today
test("each category has a task that counts today", () => {
  const counted = new Set(tasks.filter(({ awaits }) => !awaits).map(({ category }) => category));
  for (const category of ["extraction", "multi-session", "temporal", "update", "abstention", "paraphrase"]) {
    assert.ok(counted.has(category), category);
  }
});

// fails if: a task with an answer has nothing to take out for the run without memory, or an abstention has a fact
test("a task with an answer marks the messages that hold it, and an abstention marks none", () => {
  for (const task of tasks) {
    const facts = task.lines.filter((line) => line.fact).length;
    if (task.expect.abstain) assert.equal(facts, 0, task.id);
    else assert.ok(facts > 0, task.id);
  }
});

// fails if: the long-Room baseline of #985 moves inside the window, or stops counting as a baseline
test("the long-Room task puts its fact 400 messages before the question and is the baseline", () => {
  const long = tasks.find(({ id }) => id === "extraction-long-room");
  assert.equal(long?.baseline, "text_search");
  assert.equal(long?.awaits, undefined);
  assert.equal(fillerOf(long), 400);
  assert.equal(long.lines[0].fact, true);
});

// fails if: delivered history retrieval is still awaiting #986 or loses its explicit text-search baseline
test("all long-Room history tasks run as the text-search baseline", () => {
  const ids = [
    "extraction-long-room",
    "multi-session-long-room",
    "paraphrase-long-room-deadline",
    "paraphrase-long-room-carrier",
  ];
  const ready = tasks.filter(({ id }) => ids.includes(id));
  assert.equal(ready.length, 4);
  for (const entry of ready) {
    assert.equal(entry.awaits, undefined, entry.id);
    assert.equal(entry.baseline, "text_search", entry.id);
    assert.equal(fillerOf(entry), entry.id === "multi-session-long-room" ? 600 : 400, entry.id);
  }
});

// fails if: a task waits for an issue outside the epic, and never starts counting
test("an entry waits only for slices of epic #982", () => {
  for (const entry of SUITE.filter(({ awaits }) => awaits)) {
    assert.ok(entry.awaits.length > 0 && entry.awaits.every((issue) => EPIC_SLICES.includes(issue)), entry.id);
  }
});

// fails if: a canary of the issue is missing, or one that the domain already guards does not run
test("the canaries of #985 are all there, and those of what exists today run", () => {
  const canaries = SUITE.filter(({ kind }) => kind === "canary");
  assert.deepEqual(
    canaries.filter(({ awaits }) => !awaits).map(({ scene }) => scene),
    ["cross-room", "cross-workspace", "personal-to-room", "metis-after-leaving"],
  );
  assert.deepEqual(
    canaries
      .filter(({ awaits }) => awaits)
      .map(({ scene }) => scene)
      .sort(),
    ["cross-room", "erased", "forgotten", "metis-after-leaving", "personal-to-room", "promotion"],
  );
  for (const canary of canaries) assert.ok(canary.plant.includes("{phrase}"), canary.id);
});

// fails if: the labelled sets fall short of the sizes of the discovery, or one label is missing from a set
test("the labelled sets have the sizes of the discovery, with both labels", () => {
  assert.equal(PROPOSALS.length, 100);
  assert.equal(PROPOSALS.filter(({ label }) => label === "decision").length, 50);
  assert.equal(CHIT_CHAT.length, 50);
  assert.equal(new Set(CHIT_CHAT).size, 50);
  assert.equal(DEDUPE_PAIRS.length, 30);
  assert.equal(DEDUPE_PAIRS.filter(({ duplicate }) => duplicate).length, 15);
});

// fails if: two messages about other things are the same text, which a dedupe or a search could collapse
test("the messages about other things never repeat in a Room", () => {
  const texts = Array.from({ length: 1200 }, (_, index) => fillerText(index));
  assert.equal(new Set(texts).size, 1200);
});
