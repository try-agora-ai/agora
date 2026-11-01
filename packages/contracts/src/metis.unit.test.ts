import { expect, it } from "vitest";
import { AgentAssistBody, AgentAssistResponse, MetisIdsSuggestion, MetisTextSuggestion } from "./metis.ts";
import { ProblemCode } from "./problem.ts";
import { AGENT_ASSIST_WORKFLOW } from "./runs.ts";

// #761, ADR-0083: the shapes of Metis in the agent's editor, between the web, the API and the Run Worker.

const draft = {
  name: "",
  description: "",
  instructions: "",
  model: "",
  toolIds: [],
  skillIds: [],
  collectionIds: [],
};

const issuesOf = (body: unknown) => {
  const parsed = AgentAssistBody.safeParse(body);
  return parsed.success ? parsed.data : parsed.error.issues.map((issue) => issue.message);
};

// fails if: a conversation that does not end with the person's question, an empty question, one too long, a
// conversation too long, or another field reaches Metis
it("an ask is the draft and a conversation of at most 40 messages that ends with the person's question", () => {
  const person = (text: string) => ({ from: "person", text });

  expect(issuesOf({ draft, messages: [person("  a pricing agent ")] })).toEqual({
    draft,
    messages: [{ from: "person", text: "a pricing agent" }],
  });
  expect(issuesOf({ draft, messages: [person("hi"), { from: "metis", text: "Hello" }] })).toEqual([
    "The last message is the person's.",
  ]);
  expect(issuesOf({ draft, messages: [person(" ")] })).toEqual(["Write something to ask Metis."]);
  expect(issuesOf({ draft, messages: [person("a".repeat(20_001))] })).toEqual([
    "Use at most 20,000 characters in a message.",
  ]);
  expect(issuesOf({ draft, messages: Array.from({ length: 41 }, () => person("again")) })).toEqual([
    "The conversation is too long: close the editor to start again.",
  ]);
  expect(AgentAssistBody.safeParse({ draft, messages: [] }).success).toBe(false);
  expect(AgentAssistBody.safeParse({ draft, messages: [person("hi")], model: "x" }).success).toBe(false);
  expect(
    AgentAssistBody.safeParse({ draft: { ...draft, toolIds: ["linear"] }, messages: [person("hi")] }).success,
  ).toBe(false);
});

// fails if: a suggestion with an id without its prefix, or of an unknown field, reaches the web
it("an answer's suggestions are typed by field, with their ids public", () => {
  const answer = (suggestions: unknown[]) => AgentAssistResponse.safeParse({ text: "Hi", suggestions }).success;

  expect(
    answer([
      { field: "name", value: "Pricing" },
      { field: "toolIds", value: ["tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1"] },
    ]),
  ).toBe(true);
  expect(answer([{ field: "toolIds", value: ["0199e5c2-7f3a-7b4c-8d5e-6f708192a4a1"] }])).toBe(false);
  expect(answer([{ field: "color", value: "blue" }])).toBe(false);
});

// fails if: the model's suggestions are read with the wrong kind of value for their field
it("the model's suggestions are read as text for a field of text and as a list for a list", () => {
  expect(MetisTextSuggestion.safeParse({ field: "instructions", value: "Answer briefly." }).success).toBe(true);
  expect(MetisTextSuggestion.safeParse({ field: "toolIds", value: "tool_1" }).success).toBe(false);
  expect(MetisIdsSuggestion.safeParse({ field: "skillIds", value: ["anything"] }).success).toBe(true);
  expect(MetisIdsSuggestion.safeParse({ field: "skillIds", value: "anything" }).success).toBe(false);
});

// fails if: the API and the Run Worker name Metis's workflow differently, or its refusal is not a code the web knows
it("Metis's workflow and its refusal have one name each", () => {
  expect(AGENT_ASSIST_WORKFLOW).toBe("agentAssistWorkflow");
  expect(ProblemCode.parse("agent_assist_unavailable")).toBe("agent_assist_unavailable");
});
