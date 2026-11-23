import { afterEach, expect, it } from "vitest";
import { FakeLlmGateway } from "../../testing/fakes/llm-gateway.ts";
import { createGatewayModels } from "./gateway-models.ts";

// #1225: the catalog through the LLM gateway (ADR-0141), with the gateway faked at the network edge.

let gateway: FakeLlmGateway;

async function start(models: string[] | null) {
  gateway = new FakeLlmGateway();
  gateway.models = models;
  const url = await gateway.start();
  return createGatewayModels({ url, apiKey: "sk-gateway-test" });
}

afterEach(async () => {
  await gateway?.stop();
});

// fails if: a model the gateway has no Model of is offered (every run of it would fail), a gateway Model outside our
// catalog is offered, or the listing goes without the gateway's key
it("offers the catalog's models the gateway has, in the catalog's order, and nothing else", async () => {
  const models = await start(["deepseek-flash", "some-other-model", "claude-opus-5-5", "gpt-6-luna"]);

  expect(await models.listModels({ workspaceId: "w1" })).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" },
  ]);
  expect(gateway.requests.map((each) => [each.path, each.headers.authorization])).toEqual([
    ["/v1/models", "Bearer sk-gateway-test"],
  ]);
});

// fails if: a provider the gateway offers nothing of disappears from Manage instead of showing it is not configured
it("a provider is ready with a model in the gateway, and not configured without one", async () => {
  const models = await start(["gpt-6-luna", "gpt-6-sol"]);

  expect(await models.providerStatus?.({ workspaceId: "w1" })).toEqual([
    { provider: "openai", status: "ready" },
    { provider: "anthropic", status: "not_configured" },
    { provider: "deepseek", status: "not_configured" },
  ]);
});

// fails if: a gateway that does not answer breaks every page that lists models, or reads as "not configured"
it("a gateway that does not answer offers no model and shows every provider as unreachable", async () => {
  const models = await start(null);

  expect(await models.listModels({ workspaceId: "w1" })).toEqual([]);
  expect(await models.providerStatus?.({ workspaceId: "w1" })).toEqual([
    { provider: "openai", status: "unreachable" },
    { provider: "anthropic", status: "unreachable" },
    { provider: "deepseek", status: "unreachable" },
  ]);
});
