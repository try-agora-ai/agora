import { expect, it } from "vitest";
import { exportLog } from "./telemetry.ts";
import { recordMetricsInMemory } from "./testing/metrics.ts";

const emit = (msg: string, fields: Record<string, unknown>) =>
  exportLog({ level: "info", time: new Date("2026-11-10T12:00:00Z"), msg, fields });

// fails if: automatic operations/refusals are not exported or arbitrary log fields become metric attributes
it("counts committed operations and refusals with closed attributes and no identifiers", async () => {
  const metric = recordMetricsInMemory();
  emit("memory maintenance operation", { operation: "SUPERSEDE", outcome: "admitted", conflict: false });
  emit("memory maintenance refusal", {
    operation: "ADD",
    outcome: "refused",
    reason: "invalid_evidence",
    roomId: "ROOM_CANARY",
    userId: "PERSON_CANARY",
    workspaceId: "WORKSPACE_CANARY",
    text: "TEXT_CANARY",
  });
  emit("memory maintenance refusal", { operation: "ADD", outcome: "refused", reason: "TEXT_CANARY" });
  emit("memory maintenance operation", { operation: "TEXT_CANARY", outcome: "admitted" });
  emit("memory admission", { outcome: "replayed", kind: "decision" });
  const records = await metric("agora.memory.operation.count");
  expect(records[0]?.points).toEqual([
    {
      attributes: {
        "agora.memory.operation": "SUPERSEDE",
        "agora.memory.outcome": "admitted",
        "agora.memory.reason": "none",
      },
      value: 1,
    },
    {
      attributes: {
        "agora.memory.operation": "ADD",
        "agora.memory.outcome": "refused",
        "agora.memory.reason": "invalid_evidence",
      },
      value: 1,
    },
    {
      attributes: {
        "agora.memory.operation": "ADD",
        "agora.memory.outcome": "refused",
        "agora.memory.reason": "other",
      },
      value: 1,
    },
  ]);
  expect(JSON.stringify(records)).not.toContain("CANARY");
});

// fails if: a refusal disappears, citations become fidelity, or sampled audits are conflated with verifier/eval results
it("keeps every operation/refusal and quality source distinct from recall", async () => {
  const metric = recordMetricsInMemory();
  const reasons = [
    "unsupported",
    "ambiguous",
    "irrelevant",
    "sensitive",
    "noop",
    "no_explicit_assertion",
    "invalid_operation",
    "invalid_evidence",
    "excluded_evidence",
    "no_new_primary_evidence",
    "similar_candidate",
    "batch_full",
    "conflict_unresolved",
    "invalid_statement",
    "duplicate",
    "memory_full",
    "memory_off",
    "room_archived",
    "room_not_found",
    "memory_not_found",
    "stale_assertion",
    "assignee_not_found",
    "model_unavailable",
    "stale_batch",
  ];
  for (const reason of reasons) emit("memory maintenance refusal", { operation: "ADD", outcome: "refused", reason });
  for (const operation of ["ADD", "REINFORCE", "SUPERSEDE", "RESOLVE", "NOOP"])
    emit("memory maintenance operation", { operation, outcome: "admitted", conflict: operation === "ADD" });
  for (const action of ["contested", "retracted", "erased"]) emit("memory lifecycle", { action });
  emit("memory quality", {
    source: "sample",
    verdict: "unsupported",
    model: "gpt-6-luna",
    prompt: "1",
    policy: "adr-0116",
    configuration: "room-maintenance-v1",
  });
  emit("memory quality", {
    source: "verification",
    verdict: "supported",
    model: "gpt-6-luna",
    prompt: "1",
    policy: "adr-0116",
    configuration: "room-maintenance-v1",
  });
  emit("memory quality", {
    source: "eval",
    verdict: "ambiguous",
    model: "gpt-6-luna",
    prompt: "1",
    policy: "adr-0116",
    configuration: "agent-evals-v1",
  });
  emit("memory quality", { source: "citation", verdict: "supported" });
  emit("memory quality", { source: "sample", verdict: "QUERY_CANARY", model: "PERSON_CANARY" });
  expect((await metric("agora.memory.operation.count"))[0]?.points).toHaveLength(29);
  expect(
    (await metric("agora.memory.operation.count"))[0]?.points
      .slice(0, 24)
      .map((point) => point.attributes["agora.memory.reason"]),
  ).toEqual(reasons);
  expect((await metric("agora.memory.conflict.count"))[0]?.points).toEqual([{ attributes: {}, value: 1 }]);
  expect(
    (await metric("agora.memory.lifecycle.count"))[0]?.points.map(
      (point) => point.attributes["agora.memory.operation"],
    ),
  ).toEqual(["contested", "retracted", "erased"]);
  const quality = await metric("agora.memory.quality.count");
  expect(
    quality[0]?.points.map((point) => [
      point.attributes["agora.memory.quality.source"],
      point.attributes["agora.memory.outcome"],
      point.value,
    ]),
  ).toEqual([
    ["sample", "unsupported", 1],
    ["verification", "supported", 1],
    ["eval", "ambiguous", 1],
  ]);
  expect(quality[0]?.points[2]?.attributes).toEqual({
    "agora.memory.quality.source": "eval",
    "agora.memory.outcome": "ambiguous",
    "gen_ai.request.model": "gpt-6-luna",
    "agora.memory.prompt.version": "1",
    "agora.memory.policy.version": "adr-0116",
    "agora.memory.configuration": "agent-evals-v1",
  });
});

// fails if: missing cache/cost becomes zero, a failed model call disappears, or maintenance is charged as a Run
it("measures per-stage attempted usage and distinguishes unknown provider values from zero", async () => {
  const metric = recordMetricsInMemory();
  const config = { model: "gpt-6-luna", prompt: "1", policy: "adr-0116", configuration: "room-maintenance-v1" };
  emit("memory model usage", { ...config, stage: "extractor", inputTokens: 120, outputTokens: 20, costUsd: 0.002 });
  emit("memory model usage", {
    ...config,
    stage: "verifier",
    inputTokens: 70,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 12,
    costUsd: 0,
  });
  emit("memory model usage", {
    ...config,
    stage: "summary",
    inputTokens: 30,
    outputTokens: 5,
    costUsd: null,
    cacheReadTokens: null,
  });
  emit("memory model usage", { ...config, stage: "QUERY_CANARY", inputTokens: 999 });
  const calls = (await metric("agora.memory.model_call.count"))[0]?.points;
  expect(
    calls?.map((point) => [
      point.attributes["agora.memory.stage"],
      point.attributes["agora.memory.cache.status"],
      point.value,
    ]),
  ).toEqual([
    ["extractor", "unknown", 1],
    ["verifier", "known", 1],
    ["summary", "unknown", 1],
  ]);
  const tokens = (await metric("agora.memory.token.usage"))[0]?.points;
  expect(
    tokens?.map((point) => [
      point.attributes["agora.memory.stage"],
      point.attributes["gen_ai.token.type"],
      Reflect.get(Object(point.value), "sum"),
    ]),
  ).toEqual([
    ["extractor", "input", 120],
    ["extractor", "output", 20],
    ["verifier", "input", 70],
    ["verifier", "output", 10],
    ["verifier", "cache_read", 0],
    ["verifier", "cache_write", 12],
    ["summary", "input", 30],
    ["summary", "output", 5],
  ]);
  expect(
    (await metric("agora.memory.cost"))[0]?.points.map((point) => [
      point.attributes["agora.memory.stage"],
      Reflect.get(Object(point.value), "sum"),
    ]),
  ).toEqual([
    ["extractor", 0.002],
    ["verifier", 0],
  ]);
  expect(await metric("agora.run.cost")).toEqual([]);
});

// fails if: freshness/coverage, saturation, propagation and observed invalidation cannot be alerted without content
it("exports freshness, bounded size and propagation without source attributes", async () => {
  const metric = recordMetricsInMemory();
  emit("memory maintenance", { outcome: "processed", lagMs: 86_400_001, coveredEvents: 12, pendingEvents: 3 });
  emit("memory hygiene", {
    activeItems: 20,
    expiredItems: 2,
    futureItems: 1,
    suspendedItems: 3,
    conflictedItems: 2,
    saturated: true,
  });
  emit("room checkpoint", { outcome: "published", recordTokens: 400, summaryTokens: 200 });
  emit("memory propagation", { outcome: "processed", added: 2, roomId: "ROOM_CANARY" });
  emit("memory invalidation", { outcome: "observed", layer: "derivative", count: 1 });
  emit("memory invalidation", { outcome: "observed", layer: "checkpoint", count: 1 });
  emit("memory maintenance refusal", { operation: "ADD", outcome: "refused", reason: "invalid_evidence" });
  expect((await metric("agora.memory.coverage.lag"))[0]?.points[0]?.value).toMatchObject({ sum: 86400.001 });
  expect(
    (await metric("agora.memory.coverage.events"))[0]?.points.map((point) => [
      point.attributes["agora.memory.measure"],
      Reflect.get(Object(point.value), "sum"),
    ]),
  ).toEqual([
    ["covered", 12],
    ["pending", 3],
  ]);
  expect((await metric("agora.memory.saturation.count"))[0]?.points).toEqual([
    { attributes: { "agora.memory.outcome": "saturated" }, value: 1 },
  ]);
  expect(
    (await metric("agora.memory.size"))[0]?.points.map((point) => [
      point.attributes["agora.memory.measure"],
      Reflect.get(Object(point.value), "sum"),
    ]),
  ).toEqual([
    ["activeItems", 20],
    ["expiredItems", 2],
    ["futureItems", 1],
    ["suspendedItems", 3],
    ["conflictedItems", 2],
    ["recordTokens", 400],
    ["summaryTokens", 200],
  ]);
  expect((await metric("agora.memory.propagation.count"))[0]?.points).toEqual([
    { attributes: { "agora.memory.outcome": "processed" }, value: 2 },
  ]);
  expect(
    (await metric("agora.memory.invalidation.count"))[0]?.points.map((point) => [
      point.attributes["agora.memory.stage"],
      point.value,
    ]),
  ).toEqual([
    ["derivative", 1],
    ["checkpoint", 1],
  ]);
  expect((await metric("agora.memory.alert.count"))[0]?.points).toEqual([
    { attributes: { "agora.memory.reason": "coverage_over_24h" }, value: 1 },
    { attributes: { "agora.memory.reason": "saturated" }, value: 1 },
    { attributes: { "agora.memory.reason": "invalid_evidence" }, value: 1 },
  ]);
});

// fails if: measurements for the new maintenance prompt are mixed with the previous prompt or labeled unknown
it("keeps both reviewed prompt versions separate", async () => {
  const metric = recordMetricsInMemory();
  for (const prompt of ["1", "2"])
    emit("memory model usage", {
      stage: "extractor",
      model: "gpt-6-luna",
      prompt,
      policy: "adr-0116",
      configuration: "room-maintenance-v1",
      inputTokens: 10,
      outputTokens: 2,
    });
  const points = (await metric("agora.memory.model_call.count"))[0]?.points;
  expect(points?.map((point) => point.attributes["agora.memory.prompt.version"])).toEqual(["1", "2"]);
});

// fails if: a direct admission correction is mislabeled ADD, or operational comparisons lose their configuration
it("retains the operation and reviewed configuration on direct admissions", async () => {
  const metric = recordMetricsInMemory();
  emit("memory admission", {
    operation: "RESOLVE",
    outcome: "admitted",
    model: "gpt-6-luna",
    prompt: "1",
    policy: "adr-0116",
    configuration: "room-maintenance-v1",
  });
  expect((await metric("agora.memory.operation.count"))[0]?.points).toEqual([
    {
      attributes: {
        "agora.memory.operation": "RESOLVE",
        "agora.memory.outcome": "admitted",
        "agora.memory.reason": "none",
        "gen_ai.request.model": "gpt-6-luna",
        "agora.memory.prompt.version": "1",
        "agora.memory.policy.version": "adr-0116",
        "agora.memory.configuration": "room-maintenance-v1",
      },
      value: 1,
    },
  ]);
});

// fails if: maintenance retry causes disappear or housekeeping and rendering sizes are mixed
it("separates maintenance failures, hygiene and rendering without adding content attributes", async () => {
  const metric = recordMetricsInMemory();
  emit("memory maintenance", { outcome: "retry", reason: "model_unavailable" });
  emit("memory hygiene", { activeItems: 2, saturated: false });
  emit("room checkpoint", { outcome: "published", recordTokens: 400 });
  expect((await metric("agora.memory.batch.count"))[0]?.points).toEqual([
    {
      attributes: { "agora.memory.outcome": "retry", "agora.memory.reason": "model_unavailable" },
      value: 1,
    },
  ]);
  expect((await metric("agora.memory.size"))[0]?.points.map((point) => point.attributes["agora.memory.stage"])).toEqual(
    ["hygiene", "rendering"],
  );
});
