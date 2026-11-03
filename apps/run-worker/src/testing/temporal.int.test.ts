import { FakeAgentRuntime } from "@agora/domain/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "./temporal.ts";

let env: Awaited<ReturnType<typeof startTemporal>>;

beforeAll(async () => {
  env = await startTemporal();
});

afterAll(async () => {
  await env?.teardown();
});

// fails if: each worker a test makes compiles the workflows again, which was most of this package's test time (#819)
it("two workers of a test share one compilation of the workflows", async () => {
  const first = await runWorkerFor(env, new FakeAgentRuntime());
  await first.runUntil(async () => undefined);
  const second = await runWorkerFor(env, new FakeAgentRuntime());
  await second.runUntil(async () => undefined);

  expect(first.options.workflowBundle).toEqual(expect.objectContaining({ code: expect.any(String) }));
  expect(second.options.workflowBundle).toBe(first.options.workflowBundle);
});
