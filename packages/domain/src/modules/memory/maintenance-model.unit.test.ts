import { expect, it } from "vitest";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { askMaintenanceModel, parseVerification } from "./maintenance-model.ts";

// fails if: refusing a candidate without an assertion date invalidates the entire maintenance batch
it.each(["unsupported", "ambiguous", "supported"])("parses a %s NOOP without validity dates", (verdict) => {
  expect(() =>
    parseVerification({ verdict, operation: "NOOP", relevant: true, sensitive: false, explicitHumanAssertion: false }),
  ).not.toThrow();
});

// fails if: markdown wrappers, trailing text or braces inside JSON strings break an otherwise valid model reply
it("reads the first balanced JSON object without consuming trailing text", async () => {
  const runtime = new FakeAgentRuntime().willReply(
    'Here is the result:\n```json\n{"summary":"a } and \\"{\\"", "nested":{"ok":true}}\n``` trailing {"wrong":true}',
  );
  const reply = await askMaintenanceModel(
    runtime,
    "workspace",
    "summary",
    {},
    new AbortController().signal,
    () => undefined,
  );
  expect(reply).toEqual({ summary: 'a } and "{"', nested: { ok: true } });
});

// fails if: one retryable provider failure discards the call instead of allowing at most two new attempts
it("retries a transient call twice and stops retrying non-transient or malformed replies", async () => {
  const runtime = new FakeAgentRuntime().willFail(503, true).willFail(429, true).willReply('{"candidates":[]}');
  expect(
    await askMaintenanceModel(runtime, "workspace", "extract", {}, new AbortController().signal, () => undefined),
  ).toEqual({ candidates: [] });
  expect(runtime.calls).toHaveLength(3);
  const refused = new FakeAgentRuntime().willFail(401, false).willReply("{}");
  await expect(
    askMaintenanceModel(refused, "workspace", "extract", {}, new AbortController().signal, () => undefined),
  ).rejects.toThrow();
  expect(refused.calls).toHaveLength(1);
  const malformed = new FakeAgentRuntime().willReply("not json").willReply("{}");
  await expect(
    askMaintenanceModel(malformed, "workspace", "extract", {}, new AbortController().signal, () => undefined),
  ).rejects.toThrow();
  expect(malformed.calls).toHaveLength(1);
  const exhausted = new FakeAgentRuntime().willFail(503, true).willFail(503, true).willFail(503, true).willReply("{}");
  await expect(
    askMaintenanceModel(exhausted, "workspace", "extract", {}, new AbortController().signal, () => undefined),
  ).rejects.toThrow();
  expect(exhausted.calls).toHaveLength(3);
});
