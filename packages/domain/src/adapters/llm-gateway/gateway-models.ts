import type { ModelProvider, ProviderStatus } from "../../ports/model-provider.ts";
import { CATALOG_PROVIDERS, catalogModels } from "./model-catalog.ts";

/** #1225 (ADR-0141): where the LLM gateway is and the key Agora calls it with. */
export type GatewayOptions = { url: string; apiKey: string };

// A listing is cheap in the gateway (answered from its own configuration); a gateway that takes longer is down.
const LISTING_TIMEOUT_MS = 3_000;

/** The names of the gateway's Models the key may use, or `null` when the gateway did not answer with them. */
export async function gatewayModelNames(options: GatewayOptions): Promise<Set<string> | null> {
  try {
    const response = await fetch(`${options.url}/v1/models`, {
      headers: { authorization: `Bearer ${options.apiKey}` },
      signal: AbortSignal.timeout(LISTING_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
    if (!Array.isArray(data)) return null;
    return new Set(
      data.flatMap((each: unknown) =>
        typeof each === "object" && each !== null && "id" in each && typeof each.id === "string" ? [each.id] : [],
      ),
    );
  } catch {
    return null;
  }
}

/**
 * #1225 (ADR-0141): the catalog's models that the LLM gateway has a Model of, named with the catalog's id. The catalog
 * stays ours; the gateway only narrows it to what its provider keys can call. Asked on every listing, so a provider
 * the founder adds in the gateway's console shows at once.
 */
export function createGatewayModels(options: GatewayOptions): ModelProvider {
  return {
    async listModels() {
      const names = await gatewayModelNames(options);
      return names === null ? [] : catalogModels().filter((model) => names.has(model.id));
    },
    async providerStatus(): Promise<ProviderStatus[]> {
      const names = await gatewayModelNames(options);
      const offered = names === null ? [] : catalogModels().filter((model) => names.has(model.id));
      return CATALOG_PROVIDERS.map((provider) => ({
        provider,
        status:
          names === null
            ? "unreachable"
            : offered.some((model) => model.provider === provider)
              ? "ready"
              : "not_configured",
      }));
    },
  };
}
