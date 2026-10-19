/**
 * The object storage (#244): the Railway bucket in staging, the S3 server of compose.yaml here. Only the Connectors
 * reach it, and only through this port; the S3 SDK lives in the adapter.
 */
export interface BlobStore {
  /** Writes the object, replacing one under the same key; `contentType` defaults to JSON, the queue's payloads. */
  put(key: string, body: string | Uint8Array, contentType?: string): Promise<void>;
  /** The object, or undefined when there is none under the key. */
  get(key: string): Promise<string | undefined>;
  /**
   * #250: an address anyone holding it downloads the object from, signed now for `expiresInSeconds`; the storage
   * refuses it after that, or once anything in it changes.
   */
  temporaryUrl(key: string, options: { now: Date; expiresInSeconds: number }): Promise<string>;
}
