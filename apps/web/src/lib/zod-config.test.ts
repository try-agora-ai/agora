// The configuration applies to schemas built after it, so it is imported before the contracts, as in main.tsx.
import "./zod-config.ts";
import { MeResponse } from "@agora/contracts";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

// fails if: parsing a contract probes string evaluation, which the web CSP (script-src 'self') reports as a violation
it("parses a contract without evaluating strings", () => {
  const evaluate = vi.spyOn(globalThis, "Function");

  MeResponse.safeParse({});

  expect(evaluate).not.toHaveBeenCalled();
});
