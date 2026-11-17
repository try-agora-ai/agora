import { describe, expect, it } from "vitest";
import { CONTEXT_READING_INSTRUCTIONS, contextBudget, systemPromptOf } from "./run-prompt.ts";

// #984 (phase 0 of the harness): the system prompt goes in the order the provider's prompt cache rewards, what is the
// same from run to run first, and the conversation's budget follows a fixed policy.

describe("systemPromptOf", () => {
  // fails if: a part that changes with each run comes before a fixed one, or the slot of the Room's memory is not
  // between the two
  it("keeps only the fixed parts and the snapshot in the system prefix", () => {
    const prompt = systemPromptOf({
      fixed: ["tone", "instructions", "skills"],
      memory: ["memory index"],
      dynamic: ["section", "board"],
    });

    expect(prompt).toBe("tone\n\ninstructions\n\nskills\n\nmemory index");
  });

  // fails if: what changes from one run to the next moves the fixed prefix
  it("two runs whose dynamic parts differ share the whole fixed prefix", () => {
    const fixed = ["tone", "instructions", "skills"];
    const first = systemPromptOf({ fixed, memory: [], dynamic: ["Today is Monday.", "board of run 1"] });
    const second = systemPromptOf({ fixed, memory: [], dynamic: ["Today is Tuesday."] });

    const prefix = "tone\n\ninstructions\n\nskills";
    expect(first.startsWith(prefix) && second.startsWith(prefix)).toBe(true);
    expect(first).toBe(prefix);
    expect(second).toBe(prefix);
  });
});

describe("contextBudget", () => {
  const configured = { contextTokens: 16_000, mostContextTokens: 64_000 };

  // fails if: a model whose window is unknown gets anything but the configured default
  it("a model whose window is unknown gets the default budget", () => {
    expect(contextBudget(undefined, configured)).toBe(10_000);
  });

  // fails if: a larger catalog window increases the policy budget, or a small window is exceeded
  it.each([
    { window: 200_000, budget: 10_000 },
    { window: 400_000, budget: 10_000 },
    { window: 32_000, budget: 10_000 },
    { window: 1_001, budget: 1_001 },
  ])("a window of $window tokens gives the conversation $budget", ({ window, budget }) => {
    expect(contextBudget(window, configured)).toBe(budget);
  });

  // fails if: a large or unknown model window bypasses the conversation policy
  it("the conversation cap applies with and without an explicit total ceiling", () => {
    expect(contextBudget(1_047_576, configured)).toBe(10_000);
    expect(contextBudget(1_047_576, { contextTokens: 16_000 })).toBe(10_000);
  });
});

// fails if: changing the provider catalog enlarges a conversation beyond the policy's 10k cap
it("uses the same conversation budget for 272k and 1.05M model windows", () => {
  expect(contextBudget(272_000, { contextTokens: 16_000, mostContextTokens: 32_000 })).toBe(10_000);
  expect(contextBudget(1_050_000, { contextTokens: 16_000, mostContextTokens: 32_000 })).toBe(10_000);
});

// fails if: the model is not told to answer only the message that asked it now, and answers an older request that got
// no reply, as when an agent opened with "Yes, I hear you" to a greeting whose run had failed hours before (QA in
// staging, 2026-11-13)
it("the reading instructions keep an older unanswered request as context, not a task", () => {
  expect(CONTEXT_READING_INSTRUCTIONS).toContain(
    "Answer the last message of the conversation, the one that asked you now. An earlier message that asked you and got no answer is context: do not answer it again unless the last message asks for it; if it matters, say so in one line.",
  );
});
