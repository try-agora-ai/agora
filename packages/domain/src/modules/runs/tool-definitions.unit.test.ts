import { expect, it } from "vitest";
import type { AgentTool } from "../../ports/agent-runtime.ts";
import { declaredDefinitionTokens } from "./tool-gateway.ts";

const tool = (name: string, deferred: boolean): AgentTool => ({
  name,
  description: "d".repeat(400),
  inputSchema: { type: "object" },
  ...(deferred && { deferred: true as const }),
  execute: async () => ({ content: "", resultCount: 0 }),
});

// fails if: the context budget leaves out the definitions a resumed reply declares from its first call (#1404)
it("the definitions counted are the declared tools and the deferred ones loaded before the pause", () => {
  const tools = [tool("fixed", false), tool("loaded_before", true), tool("never_loaded", true)];
  const one = declaredDefinitionTokens([tool("fixed", false)], []);

  expect(declaredDefinitionTokens(tools, [])).toBe(one);
  expect(declaredDefinitionTokens(tools, ["loaded_before"])).toBe(
    declaredDefinitionTokens([tool("fixed", false), tool("loaded_before", false)], []),
  );
  expect(declaredDefinitionTokens(tools, ["loaded_before"])).toBeGreaterThan(one + 100);
});
