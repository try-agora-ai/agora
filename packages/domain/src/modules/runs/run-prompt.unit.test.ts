import { describe, expect, it } from "vitest";
import { contextBudget, systemPromptOf } from "./run-prompt.ts";

// #984 (phase 0 of the harness): the system prompt goes in the order the provider's prompt cache rewards, what is the
// same from run to run first, and the conversation's budget follows the model's window.

describe("systemPromptOf", () => {
  // fails if: a part that changes with each run comes before a fixed one, or the slot of the Room's memory is not
  // between the two
  it("puts the fixed parts first, then the Room's memory, then the parts that change with each run", () => {
    const prompt = systemPromptOf({
      fixed: ["tone", "instructions", "skills"],
      memory: ["memory index"],
      dynamic: ["section", "board"],
    });

    expect(prompt).toBe("tone\n\ninstructions\n\nskills\n\nmemory index\n\nsection\n\nboard");
  });

  // fails if: what changes from one run to the next moves the fixed prefix
  it("two runs whose dynamic parts differ share the whole fixed prefix", () => {
    const fixed = ["tone", "instructions", "skills"];
    const first = systemPromptOf({ fixed, memory: [], dynamic: ["Today is Monday.", "board of run 1"] });
    const second = systemPromptOf({ fixed, memory: [], dynamic: ["Today is Tuesday."] });

    const prefix = "tone\n\ninstructions\n\nskills\n\n";
    expect(first.startsWith(prefix) && second.startsWith(prefix)).toBe(true);
    expect(first.slice(prefix.length)).toBe("Today is Monday.\n\nboard of run 1");
    expect(second.slice(prefix.length)).toBe("Today is Tuesday.");
  });
});

describe("contextBudget", () => {
  const configured = { contextTokens: 16_000, mostContextTokens: 64_000 };

  // fails if: a model whose window is unknown gets anything but the configured default
  it("a model whose window is unknown gets the default budget", () => {
    expect(contextBudget(undefined, configured)).toBe(16_000);
  });

  // fails if: the budget does not grow with the window, or takes more than an eighth of it
  it.each([
    { window: 200_000, budget: 25_000 },
    { window: 400_000, budget: 50_000 },
    { window: 32_000, budget: 4_000 },
    { window: 1_001, budget: 125 },
  ])("a window of $window tokens gives the conversation $budget", ({ window, budget }) => {
    expect(contextBudget(window, configured)).toBe(budget);
  });

  // fails if: a very large window spends past the ceiling, or a ceiling is applied when none is configured
  it("the ceiling caps a large window; without one, the eighth of the window stands", () => {
    expect(contextBudget(1_047_576, configured)).toBe(64_000);
    expect(contextBudget(1_047_576, { contextTokens: 16_000 })).toBe(130_947);
  });
});
