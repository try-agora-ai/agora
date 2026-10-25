import { SpanKind, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { afterEach, expect, it } from "vitest";
import { safeSpanExporter } from "./safe-span-exporter.ts";
import { traceMcpToolCall } from "./telemetry.ts";

// #384: a call of an operation of a Tool is a span `execute_tool mcp`, with the Tool, the operation and how it ended,
// through the safe exporter: never an argument nor the result.

const memory = new InMemorySpanExporter();
trace.setGlobalTracerProvider(
  new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(safeSpanExporter(memory))] }),
);
afterEach(() => memory.reset());

const canary = "zzcanary-private-content";
const TOOL_ID = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

// fails if: the call leaves no span, one without the kind, the Tool, the operation or the outcome, or one with what
// the operation returned
it("a call of an operation becomes a span with the kind, the Tool, the operation and the outcome", async () => {
  const output = await traceMcpToolCall({ kind: "mcp", toolId: TOOL_ID, operation: "list_issues" }, async () => ({
    content: canary,
    resultCount: 1,
    outcome: "ok" as const,
  }));

  expect(output.content).toBe(canary);
  const [span] = memory.getFinishedSpans();
  expect(span?.name).toBe("execute_tool mcp");
  expect(span?.kind).toBe(SpanKind.INTERNAL);
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "mcp",
    "agora.tool.kind": "mcp",
    "agora.tool.id": TOOL_ID,
    "agora.tool.operation": "list_issues",
    "agora.tool.outcome": "ok",
    "agora.tool.result_count": 1,
  });
  expect(JSON.stringify(span)).not.toContain(canary);
});

// fails if: an operation's name or a Tool's id that is not one carries free text out of the process
it("an operation's name or a Tool's id out of their shapes does not leave the process", async () => {
  await traceMcpToolCall({ kind: "mcp", toolId: canary, operation: `${canary} with spaces` }, async () => ({
    content: "",
    resultCount: 0,
    outcome: "needs_approval" as const,
  }));

  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toEqual({
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": "mcp",
    "agora.tool.kind": "mcp",
    "agora.tool.outcome": "needs_approval",
    "agora.tool.result_count": 0,
  });
});

// fails if: a call that throws looks like success, or its message leaves
it("a call that throws leaves the span failed, with the outcome failed and no message", async () => {
  const failure = await traceMcpToolCall({ kind: "mcp", toolId: TOOL_ID, operation: "get_issue" }, async () => {
    throw new TypeError(canary);
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(TypeError);
  const [span] = memory.getFinishedSpans();
  expect(span?.attributes).toMatchObject({ "agora.tool.outcome": "failed", "error.type": "TypeError" });
  expect(JSON.stringify(span)).not.toContain(canary);
});
