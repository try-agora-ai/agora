import type { ModelProvider, ProviderStatus } from "../../ports/model-provider.ts";
import { CATALOG_PROVIDERS, catalogModels } from "./model-catalog.ts";

/** #1225 (ADR-0141): where the LLM gateway is and the key Agora calls it with. */
export type GatewayOptions = { url: string; apiKey: string };

/**
 * #1300 (ADR-0141): the gateway's id of each catalog model. Vercel AI Gateway names a model `provider/model`, and its
 * Claude versions use a dot (`claude-opus-5.5`) where Anthropic's API uses a dash. Checked against the gateway's
 * `GET /v1/models` on 2026-11-23. The catalog keeps its ids; only what goes to the gateway is translated.
 */
const GATEWAY_IDS: Record<string, string> = {
  "gpt-6.2-astra": "openai/gpt-6.2-astra",
  "gpt-6.2-sol": "openai/gpt-6.2-sol",
  "gpt-6.1-terra": "openai/gpt-6.1-terra",
  "gpt-6.1-sol": "openai/gpt-6.1-sol",
  "gpt-6-astra": "openai/gpt-6-astra",
  "gpt-6-sol": "openai/gpt-6-sol",
  "gpt-6-luna": "openai/gpt-6-luna",
  "claude-fable-5-2": "anthropic/claude-fable-5.2",
  "claude-opus-5-5": "anthropic/claude-opus-5.5",
  "claude-sonnet-5-5": "anthropic/claude-sonnet-5.5",
  "claude-haiku-5-5": "anthropic/claude-haiku-5.5",
  "deepseek-v4-pro": "deepseek/deepseek-v4-pro",
  "deepseek-flash": "deepseek/deepseek-v4.1-flash",
};

const CATALOG_IDS = new Map(Object.entries(GATEWAY_IDS).map(([catalog, gateway]) => [gateway, catalog]));

/** #1300: the gateway's id of a catalog model; `undefined` for a model the gateway is not asked for. */
export const gatewayModelId = (id: string): string | undefined => GATEWAY_IDS[id];

// A listing is cheap in the gateway (answered from its own configuration); a gateway that takes longer is down.
const LISTING_TIMEOUT_MS = 3_000;

/** The `status` of an annotation, whether it is the status itself or an object that carries it. */
const statusOf = (annotation: unknown): unknown =>
  typeof annotation === "object" && annotation !== null && "status" in annotation ? annotation.status : annotation;

/**
 * #1300: whether the gateway says this team can call the model now. Vercel lists its whole catalog; with the key and
 * `include_availability` each model carries `model_eligibility.status`, computed from the team's stored provider keys
 * (BYOK), allowlists and plan, and `request_context_availability`, whether a request from this runtime is admitted now
 * (a balance, a rate limit). A model serves only when it is `eligible` and, when the admission is given, `available`
 * (Vercel's REST API reference, "Team availability annotations"). `unknown` is not a promise that a run is served.
 */
const isEligible = (model: object) => {
  const eligibility = "model_eligibility" in model ? statusOf(model.model_eligibility) : undefined;
  const admission = "request_context_availability" in model ? statusOf(model.request_context_availability) : null;
  return eligibility === "eligible" && (admission === null || admission === undefined || admission === "available");
};

/**
 * The catalog ids of the models the gateway lets the key call, or `null` when the gateway did not answer with them.
 */
export async function gatewayModelNames(options: GatewayOptions): Promise<Set<string> | null> {
  try {
    const response = await fetch(`${options.url.replace(/\/+$/, "")}/v1/models?include_availability`, {
      headers: { authorization: `Bearer ${options.apiKey}` },
      signal: AbortSignal.timeout(LISTING_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
    if (!Array.isArray(data)) return null;
    return new Set(
      data.flatMap((each: unknown) => {
        if (typeof each !== "object" || each === null || !("id" in each) || typeof each.id !== "string") return [];
        const catalog = CATALOG_IDS.get(each.id);
        return catalog !== undefined && isEligible(each) ? [catalog] : [];
      }),
    );
  } catch {
    return null;
  }
}

/**
 * #1225 (ADR-0141): the catalog's models that the LLM gateway lets Agora call. The catalog stays ours; the gateway only
 * narrows it to what the founder's provider keys can call. Asked on every listing, so a provider key the founder adds
 * in the gateway shows at once.
 */
export function createGatewayModels(options: GatewayOptions): ModelProvider {
  // #1286: a reading of Manage asks for the models and the statuses at once; both answer from the same listing, so a
  // provider never reads as ready with no models because the two listings got different answers.
  let pending: Promise<Set<string> | null> | null = null;
  const names = () => {
    if (pending === null) {
      pending = gatewayModelNames(options).finally(() => {
        pending = null;
      });
    }
    return pending;
  };
  return {
    async listModels() {
      const listed = await names();
      return listed === null ? [] : catalogModels().filter((model) => listed.has(model.id));
    },
    async providerStatus(): Promise<ProviderStatus[]> {
      const listed = await names();
      const offered = listed === null ? [] : catalogModels().filter((model) => listed.has(model.id));
      return CATALOG_PROVIDERS.map((provider) => ({
        provider,
        status:
          listed === null
            ? "unreachable"
            : offered.some((model) => model.provider === provider)
              ? "ready"
              : "not_configured",
      }));
    },
  };
}
