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

// fails if: the models and the statuses Manage reads at once come from two listings, which may answer differently and
// show a provider as ready with no models, or a later reading reuses an old listing (#1286, review)
it("the models and the statuses read at once share one listing, and the next reading asks again", async () => {
  const models = await start(["gpt-6-luna"]);

  const [listed, statuses] = await Promise.all([
    models.listModels({ workspaceId: "w1" }),
    models.providerStatus?.({ workspaceId: "w1" }),
  ]);

  expect(listed.map((model) => model.id)).toEqual(["gpt-6-luna"]);
  expect(statuses?.find((each) => each.provider === "openai")?.status).toBe("ready");
  expect(gateway.requests.filter((each) => each.path === "/v1/models")).toHaveLength(1);
  gateway.models = ["gpt-6-sol"];
  expect((await models.listModels({ workspaceId: "w1" })).map((model) => model.id)).toEqual(["gpt-6-sol"]);
  expect(gateway.requests.filter((each) => each.path === "/v1/models")).toHaveLength(2);
});
