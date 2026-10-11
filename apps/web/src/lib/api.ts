import type { AppType } from "@agora/api/client";
import { GreetingResponse, HealthResponse } from "@agora/contracts";
import { hc } from "hono/client";

export type ApiClientOptions = {
  /** Onde a API atende. O padrão é `/api`, na mesma origem da web. */
  baseUrl?: string;
  /** Só os testes passam: a rede simulada na borda. */
  fetch?: typeof fetch;
};

/** Cliente tipado derivado das rotas da API, sem geração de código. */
export function createApiClient(options: ApiClientOptions = {}) {
  return hc<AppType>(options.baseUrl ?? "/api", options.fetch ? { fetch: options.fetch } : {});
}
export type ApiClient = ReturnType<typeof createApiClient>;

export type ApiFailure = "unreachable" | "unexpected";
export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

// O cliente tipado só tipa. O status e o formato da resposta são conferidos aqui, com os
// mesmos schemas que a API usa.
async function read<T>(
  request: () => Promise<Response>,
  accepted: readonly number[],
  schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await request();
  } catch {
    return { ok: false, failure: "unreachable" };
  }
  if (!accepted.includes(res.status)) return { ok: false, failure: "unexpected" };
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: "unexpected" };
}

/** `GET /health` responde no mesmo formato com 200 e com 503. */
export const fetchHealth = (client: ApiClient) => read(() => client.health.$get(), [200, 503], HealthResponse);

export const fetchGreeting = (client: ApiClient, name: string) =>
  read(() => client.example.greeting.$get({ query: { name } }), [200], GreetingResponse);
