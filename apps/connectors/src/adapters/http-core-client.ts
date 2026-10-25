import { CoreContract } from "@agora/contracts";
import type { CoreClient, CoreFailureCode, ExtractFailureCode } from "../ports/core-client.ts";

export type HttpCoreClientOptions = {
  url: string;
  token: string;
  timeoutMs: number;
  /** #332: the headers that carry the caller's trace to the Core at the moment of each call (`traceHeaders`). */
  traceHeaders?: () => Record<string, string>;
};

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
          headers: {
            ...options.traceHeaders?.(),
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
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
        const { truncated, text_bytes: textBytes, superseded = false } = parsed.data;
        return { ok: true, value: { truncated, textBytes, superseded } };
      }
      return { ok: false, error: { code: failureOf(response.status, body) } };
    },

    async removeDocument(request) {
      let response: Response;
      try {
        response = await fetch(`${base}/v1/documents/remove`, {
          method: "POST",
          headers: {
            ...options.traceHeaders?.(),
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(CoreContract.RemoveDocumentRequest.parse(request)),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        return { ok: false, error: { code: "core_unavailable", answered: false } };
      }
      const body: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        const parsed = CoreContract.RemoveDocumentResponse.safeParse(body);
        if (!parsed.success) return { ok: false, error: { code: "core_unavailable", answered: true } };
        return { ok: true, value: { removed: parsed.data.removed, superseded: parsed.data.superseded ?? false } };
      }
      return { ok: false, error: { code: failureOf(response.status, body), answered: true } };
    },

    async removeDataSource(request) {
      let response: Response;
      try {
        response = await fetch(`${base}/v1/data-sources/remove`, {
          method: "POST",
          headers: {
            ...options.traceHeaders?.(),
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(CoreContract.RemoveDataSourceRequest.parse(request)),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        return { ok: false, error: { code: "core_unavailable" } };
      }
      const body: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        const parsed = CoreContract.RemoveDataSourceResponse.safeParse(body);
        if (!parsed.success) return { ok: false, error: { code: "core_unavailable" } };
        return { ok: true, value: { removed: parsed.data.removed } };
      }
      return { ok: false, error: { code: failureOf(response.status, body) } };
    },

    async extractText(kind, bytes) {
      let response: Response;
      try {
        // The file as it was sent, its type in the query: a JSON body would grow it by a third (ADR-0042).
        response = await fetch(`${base}/v1/extract?${new URLSearchParams({ kind })}`, {
          method: "POST",
          headers: {
            ...options.traceHeaders?.(),
            authorization: `Bearer ${options.token}`,
            "content-type": "application/octet-stream",
          },
          body: new Uint8Array(bytes),
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch {
        return { ok: false, error: { code: "core_unavailable" } };
      }
      const body: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        const parsed = CoreContract.ExtractResponse.safeParse(body);
        if (!parsed.success) return { ok: false, error: { code: "core_unavailable" } };
        return { ok: true, value: { sections: parsed.data.sections, truncated: parsed.data.truncated } };
      }
      return { ok: false, error: { code: extractFailureOf(response.status, body) } };
    },
  };
}

/** A file without text or a broken one is the file's answer; anything else is the Core's, as for an upsert. */
function extractFailureOf(status: number, body: unknown): ExtractFailureCode {
  const problem = CoreContract.Problem.safeParse(body);
  if (status === 422 && problem.success) {
    if (problem.data.code === "no_extractable_text") return "no_extractable_text";
    if (problem.data.code === "file_unreadable") return "file_unreadable";
  }
  return failureOf(status, body);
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
