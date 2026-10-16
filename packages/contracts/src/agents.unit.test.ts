import { expect, it } from "vitest";
import { AgentBody } from "./agents.ts";

const valid = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "gpt-5" };

const nameError = (name: string) => {
  const parsed = AgentBody.safeParse({ ...valid, name });
  return parsed.success ? null : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

// fails if: a name people can type is refused, or one that breaks @name is accepted (#16)
it.each([
  { name: "with spaces and accents", input: "Análise de Mercado", want: null },
  { name: "exactly 30 characters", input: "a".repeat(30), want: null },
  { name: "without the word Agent", input: "Atlas", want: null },
  { name: "empty", input: "", want: ["name: Enter a name for the agent."] },
  { name: "only spaces", input: "   ", want: ["name: Enter a name for the agent."] },
  { name: "31 characters", input: "a".repeat(31), want: ["name: Use at most 30 characters."] },
  { name: "an @", input: "At@las", want: ["name: The name cannot contain @."] },
  { name: "a line break", input: "At\nlas", want: ["name: The name cannot contain line breaks."] },
  { name: "a carriage return", input: "At\rlas", want: ["name: The name cannot contain line breaks."] },
  { name: "a line break at the end", input: "Atlas\n", want: ["name: The name cannot contain line breaks."] },
  { name: "a line break at the start", input: "\r\nAtlas", want: ["name: The name cannot contain line breaks."] },
])("the agent name: $name", ({ input, want }) => {
  expect(nameError(input)).toEqual(want);
});

// fails if: the spaces around the name are kept, so " Atlas" and "Atlas" would be two names
it("trims the spaces around the name", () => {
  expect(AgentBody.parse({ ...valid, name: "  Atlas  " }).name).toBe("Atlas");
});

// fails if: empty instructions, a long description or a missing model pass
it.each([
  {
    name: "empty instructions",
    input: { ...valid, instructions: "  " },
    want: "instructions: Enter the instructions.",
  },
  {
    name: "161-character description",
    input: { ...valid, description: "d".repeat(161) },
    want: "description: Use at most 160 characters.",
  },
  { name: "no model", input: { ...valid, model: "" }, want: "model: Choose a model." },
])("refuses $name", ({ input, want }) => {
  const parsed = AgentBody.safeParse(input);
  expect(parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)).toEqual(
    [want],
  );
});

// fails if: the description becomes required
it("accepts an empty description", () => {
  expect(AgentBody.safeParse({ ...valid, description: "" }).success).toBe(true);
});
