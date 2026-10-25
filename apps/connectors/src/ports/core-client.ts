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

/**
 * `superseded` (#288): the Core already applied a newer write of the document, upsert or removal, and this one changed
 * nothing.
 */
type CoreUpsertResult =
  | { ok: true; value: { truncated: boolean; textBytes: number; superseded: boolean } }
  | { ok: false; error: { code: CoreFailureCode } };

/** The types of file whose text the Core extracts (#249). */
type CoreFileKind = z.infer<typeof CoreContract.FileKind>;

/**
 * Why the Core gave no text of a file: the file's own answer (`no_extractable_text`, `file_unreadable`), which is the
 * same every time, or one of the Core's failures.
 */
export type ExtractFailureCode = "no_extractable_text" | "file_unreadable" | CoreFailureCode;

type ExtractResult =
  | { ok: true; value: { sections: CoreUpsertRequest["sections"]; truncated: boolean } }
  | { ok: false; error: { code: ExtractFailureCode } };

/** The Core's internal HTTP API, as the Connectors use it. Only HTTP crosses to the Core (ADR-0004). */
export interface CoreClient {
  upsertDocument(request: CoreUpsertRequest): Promise<CoreUpsertResult>;
  /**
   * #252: takes a document out of the Core's search, straight, off the queue. `removed` is false when the Core had no
   * such document, which is no failure. A failure is `answered` when the Core sent a response: the network or the
   * deadline leave the removal on its way, and it may still reach the Core. `superseded` (#288): the Core already
   * applied a newer write of the document, and the removal took nothing out.
   */
  removeDocument(
    request: z.infer<typeof CoreContract.RemoveDocumentRequest>,
  ): Promise<
    | { ok: true; value: { removed: boolean; superseded: boolean } }
    | { ok: false; error: { code: CoreFailureCode; answered: boolean } }
  >;
  /**
   * #316: takes the data source of a removed Connection out of the Core, with every document of it; the Core refuses
   * any write to it after. `removed` is false when it was removed before, which is no failure.
   */
  removeDataSource(
    request: z.infer<typeof CoreContract.RemoveDataSourceRequest>,
  ): Promise<{ ok: true; value: { removed: boolean } } | { ok: false; error: { code: CoreFailureCode } }>;
  /** The text of a file in sections, cut at the Core's ceilings of text and of rows (#249). */
  extractText(kind: CoreFileKind, bytes: Uint8Array): Promise<ExtractResult>;
}
