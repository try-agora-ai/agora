/**
 * The object storage (#244): the Railway bucket in staging, the S3 server of compose.yaml here. Only the Connectors
 * reach it, and only through this port; the S3 SDK lives in the adapter.
 */
export interface BlobStore {
  /** Writes the object, replacing one under the same key; `contentType` defaults to JSON, the queue's payloads. */
  put(key: string, body: string | Uint8Array, contentType?: string): Promise<void>;
  /** The object, or undefined when there is none under the key. */
  get(key: string): Promise<string | undefined>;
}
