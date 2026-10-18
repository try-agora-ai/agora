import type { CoreContract } from "@agora/contracts";
import type { z } from "zod";

/** The Core's upsert request (ADR-0042), the type generated from its Rust contract. */
export type CoreUpsertRequest = z.infer<typeof CoreContract.UpsertDocumentRequest>;

/**
 * Why the Core did not keep a document. Only `core_unavailable` (5xx, the network, the deadline) is worth another
 * attempt: the others answer the same way every time.
 */
export type CoreFailureCode =
  | "core_unavailable"
  | "core_unauthorized"
  | "data_source_not_found"
  | "invalid_request"
  | "core_refused";

type CoreUpsertResult =
  | { ok: true; value: { truncated: boolean; textBytes: number } }
  | { ok: false; error: { code: CoreFailureCode } };

/** The Core's internal HTTP API, as the Connectors use it. Only HTTP crosses to the Core (ADR-0004). */
export interface CoreClient {
  upsertDocument(request: CoreUpsertRequest): Promise<CoreUpsertResult>;
}
