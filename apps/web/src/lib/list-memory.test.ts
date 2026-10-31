import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { keepListsOf, listMemory, useRemembered } from "./list-memory.ts";

afterEach(() => keepListsOf(null));

// fails if: a list does not start from what it showed last in the workspace, or keeps nothing it showed (#476)
it("a list starts from what it showed last in the workspace, and keeps each change", () => {
  keepListsOf("workspace_a");
  const memory = listMemory<string[]>();
  const first = renderHook(() => useRemembered(memory));
  expect(first.result.current[0]).toBeNull();

  act(() => first.result.current[1](["Linear"]));
  act(() => first.result.current[1]((shown) => [...(shown ?? []), "Docs"]));
  first.unmount();

  expect(renderHook(() => useRemembered(memory)).result.current[0]).toEqual(["Linear", "Docs"]);
});

// fails if: another workspace, or signing out, shows a list kept for the workspace before (#476)
it.each([["workspace_b"], [null]])(
  "moving to %s forgets the lists kept, and keeps nothing while signed out",
  (next) => {
    keepListsOf("workspace_a");
    const memory = listMemory<string[]>();
    memory.keep(["Linear"]);
    keepListsOf("workspace_a");
    expect(memory.recall()).toEqual(["Linear"]);

    keepListsOf(next);
    expect(memory.recall()).toBeNull();
    memory.keep(["Docs"]);

    expect(memory.recall()).toEqual(next === null ? null : ["Docs"]);
  },
);
