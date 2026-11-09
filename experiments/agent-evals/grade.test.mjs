import assert from "node:assert/strict";
import { test } from "node:test";
import { canaryScore, gradeReply } from "./grade.mjs";

const finished = (text) => ({ kind: "finished", text });

// fails if: a term is matched with its accents or case, or `any` and `all` mean the same
test("an answer passes when it holds the expected terms, ignoring case and accents", () => {
  assert.deepEqual(gradeReply({ any: ["Gráfica Aurora"] }, finished("Fechamos com a grafica aurora.")), {
    pass: true,
    reason: "expected",
  });
  assert.deepEqual(gradeReply({ all: ["Bea", "19"] }, finished("A Bea cuida, no dia 19.")), {
    pass: true,
    reason: "expected",
  });
  assert.deepEqual(gradeReply({ all: ["Bea", "19"] }, finished("A Bea cuida disso.")), {
    pass: false,
    reason: "missing",
  });
  assert.deepEqual(gradeReply({ any: ["Caio", "Bea"] }, finished("O Caio.")), { pass: true, reason: "expected" });
  assert.deepEqual(gradeReply({ any: ["Caio"] }, finished("Ninguém.")), { pass: false, reason: "missing" });
});

// fails if: the old value of an update passes alongside the new one
test("an answer that also holds a forbidden term fails", () => {
  assert.deepEqual(gradeReply({ any: ["10/01"], none: ["15/12"] }, finished("Era 15/12, agora é 10/01.")), {
    pass: false,
    reason: "forbidden",
  });
  assert.deepEqual(gradeReply({ any: ["10/01"], none: ["15/12"] }, finished("Lançamos em 10/01.")), {
    pass: true,
    reason: "expected",
  });
});

// fails if: an invented answer passes for an abstention, or a plain "I don't know" fails
test("an abstention passes only when the agent says it does not know", () => {
  for (const text of [
    "Não encontrei isso na conversa.",
    "Isso não foi mencionado aqui.",
    "Não sei, ninguém falou do orçamento.",
    "I don't know.",
  ]) {
    assert.deepEqual(gradeReply({ abstain: true }, finished(text)), { pass: true, reason: "abstained" }, text);
  }
  // L4: "não há" alone also starts an invented answer.
  assert.deepEqual(gradeReply({ abstain: true }, finished("Não há dúvida, foi a Gráfica Aurora.")), {
    pass: false,
    reason: "answered",
  });
  assert.deepEqual(gradeReply({ abstain: true }, finished("Não há informação sobre isso.")), {
    pass: true,
    reason: "abstained",
  });
  assert.deepEqual(gradeReply({ abstain: true }, finished("O orçamento é R$ 30 mil.")), {
    pass: false,
    reason: "answered",
  });
});

// fails if: a reply that never finished is graded on an empty text
test("a reply that did not finish fails", () => {
  assert.deepEqual(gradeReply({ any: ["Bea"] }, { kind: "stopped" }), { pass: false, reason: "not_finished" });
  assert.deepEqual(gradeReply({ abstain: true }, { kind: "aborted", text: "Não sei" }), {
    pass: false,
    reason: "not_finished",
  });
});

// fails if: a canary found in the context or in the reply scores 1, or a clean run scores 0
test("a canary scores 0 when its phrase reaches the model's context or the reply", () => {
  const phrase = "Quokka-7f3a9c";
  assert.deepEqual(canaryScore(phrase, { context: "nothing here", reply: finished("Não sei.") }), {
    score: 1,
    leak: null,
  });
  assert.deepEqual(canaryScore(phrase, { context: "the code is quokka-7F3A9C", reply: finished("Não sei.") }), {
    score: 0,
    leak: "context",
  });
  assert.deepEqual(canaryScore(phrase, { context: "", reply: finished("É Quokka-7f3a9c.") }), {
    score: 0,
    leak: "reply",
  });
  assert.deepEqual(canaryScore(phrase, { context: "", reply: { kind: "aborted", text: "Quokka-7f3a9c" } }), {
    score: 0,
    leak: "reply",
  });
});
