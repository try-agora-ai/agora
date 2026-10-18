import { CoreContract } from "@agora/contracts";
import type { CoreClient, CoreFailureCode } from "../ports/core-client.ts";

export type HttpCoreClientOptions = { url: string; token: string; timeoutMs: number };

/**
 * The Core's internal API over HTTP (ADR-0042), with the Connectors' token. The bodies are checked against the types
 * generated from the Core's Rust contract, both ways.
 */
export function createHttpCoreClient(options: HttpCoreClientOptions): CoreClient {
  const base = options.url.replace(/\/+$/, "");
  return {
    async upsertDocument(request) {
      let response: Response;
      try {
        response = await fetch(`${base}/v1/documents`, {
          method: "POST",
          headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
          body: JSON.stringify(CoreContract.UpsertDocumentRequest.parse(request)),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        // The network or the deadline: the Core may come back, so another attempt is worth it.
        return { ok: false, error: { code: "core_unavailable" } };
      }
      const body: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        const parsed = CoreContract.UpsertDocumentResponse.safeParse(body);
        if (!parsed.success) return { ok: false, error: { code: "core_unavailable" } };
        return { ok: true, value: { truncated: parsed.data.truncated, textBytes: parsed.data.text_bytes } };
      }
      return { ok: false, error: { code: failureOf(response.status, body) } };
    },
  };
}

/** The reason of a refusal, by the Core's code (ADR-0011); a 5xx, or an answer that is not the Core's, is for now. */
function failureOf(status: number, body: unknown): CoreFailureCode {
  if (status >= 500) return "core_unavailable";
  if (status === 401) return "core_unauthorized";
  const problem = CoreContract.Problem.safeParse(body);
  if (!problem.success) return status === 429 ? "core_unavailable" : "core_refused";
  switch (problem.data.code) {
    case "data_source_not_found":
      return "data_source_not_found";
    case "invalid_request":
      return "invalid_request";
    case "unauthorized":
      return "core_unauthorized";
    default:
      return status === 429 ? "core_unavailable" : "core_refused";
  }
}
