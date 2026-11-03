import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

afterEach(() => {
  vi.restoreAllMocks();
  // #819: Zod is one copy per process, and the next file in this worker runs without the configuration of main.tsx.
  z.config({ jitless: false });
});

// fails if: parsing a contract probes string evaluation, which the web CSP (script-src 'self') reports as a violation
it("parses a contract without evaluating strings", async () => {
  // #819: the configuration applies to schemas built after it, so this builds the contracts again, in the order of
  // main.tsx, whatever the earlier files of this worker already loaded.
  vi.resetModules();
  await import("./zod-config.ts");
  const { MeResponse } = await import("@agora/contracts");
  const evaluate = vi.spyOn(globalThis, "Function");

  MeResponse.safeParse({});

  expect(evaluate).not.toHaveBeenCalled();
});
