import { afterEach, expect, it } from "vitest";
import { FakeLlmGateway } from "../../testing/fakes/llm-gateway.ts";
import { createGatewayModels, gatewayModelId } from "./gateway-models.ts";
import { catalogModels } from "./model-catalog.ts";

// #1225, #1300: the catalog through the LLM gateway (Vercel AI Gateway, ADR-0141), faked at the network edge.

let gateway: FakeLlmGateway;

async function start(models: string[] | null, ineligible: string[] = []) {
  gateway = new FakeLlmGateway();
  gateway.models = models;
  gateway.ineligible = ineligible;
  const url = await gateway.start();
  return createGatewayModels({ url, apiKey: "sk-gateway-test" });
}

afterEach(async () => {
  await gateway?.stop();
});

// fails if: a model the gateway has no Model of is offered (every run of it would fail), a gateway Model outside our
// catalog is offered, or the listing goes without the gateway's key
it("offers the catalog's models the gateway has, in the catalog's order, and nothing else", async () => {
  const models = await start([
    "deepseek/deepseek-v4.1-flash",
    "alibaba/qwen-3-14b",
    "anthropic/claude-opus-5.5",
    "openai/gpt-6-luna",
  ]);

  expect(await models.listModels({ workspaceId: "w1" })).toEqual([
    { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", provider: "deepseek" },
  ]);
  expect(gateway.requests.map((each) => [each.path, each.headers.authorization])).toEqual([
    ["/v1/models?include_availability", "Bearer sk-gateway-test"],
  ]);
});

// fails if: a provider the gateway offers nothing of disappears from Manage instead of showing it is not configured
it("a provider is ready with a model in the gateway, and not configured without one", async () => {
  const models = await start(["openai/gpt-6-luna", "openai/gpt-6-sol"]);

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
  const models = await start(["openai/gpt-6-luna"]);

  const [listed, statuses] = await Promise.all([
    models.listModels({ workspaceId: "w1" }),
    models.providerStatus?.({ workspaceId: "w1" }),
  ]);

  expect(listed.map((model) => model.id)).toEqual(["gpt-6-luna"]);
  expect(statuses?.find((each) => each.provider === "openai")?.status).toBe("ready");
  expect(gateway.requests.filter((each) => each.path.startsWith("/v1/models"))).toHaveLength(1);
  gateway.models = ["openai/gpt-6-sol"];
  expect((await models.listModels({ workspaceId: "w1" })).map((model) => model.id)).toEqual(["gpt-6-sol"]);
  expect(gateway.requests.filter((each) => each.path.startsWith("/v1/models"))).toHaveLength(2);
});

// fails if: a model Vercel lists for everyone but the founder's keys cannot call is offered (#1300: Vercel lists its
// whole catalog; only `eligible` means the team can call it)
it("a model the gateway lists but the key may not call is not offered, and its provider is not configured", async () => {
  const models = await start(["openai/gpt-6-luna"], ["anthropic/claude-opus-5.5", "deepseek/deepseek-v4-pro"]);

  expect((await models.listModels({ workspaceId: "w1" })).map((model) => model.id)).toEqual(["gpt-6-luna"]);
  expect((await models.providerStatus?.({ workspaceId: "w1" }))?.map((each) => each.status)).toEqual([
    "ready",
    "not_configured",
    "not_configured",
  ]);
});

// fails if: a model the team is eligible for reads as ready while the gateway admits no request now (no balance), or
// one admitted is hidden
it.each([
  ["unavailable", [], "not_configured"],
  ["available", ["gpt-6-luna"], "ready"],
] as const)("a model whose requests are %s now is offered: %j", async (admission, offered, openai) => {
  const models = await start(["openai/gpt-6-luna"]);
  gateway.admission = admission;

  expect((await models.listModels({ workspaceId: "w1" })).map((model) => model.id)).toEqual(offered);
  expect((await models.providerStatus?.({ workspaceId: "w1" }))?.[0]).toEqual({ provider: "openai", status: openai });
});

// fails if: a catalog model has no id in the gateway (it would never be offered) or one of another provider
it("every catalog model has the gateway's id, under its own provider", () => {
  expect(catalogModels().filter((model) => !gatewayModelId(model.id)?.startsWith(`${model.provider}/`))).toEqual([]);
});
