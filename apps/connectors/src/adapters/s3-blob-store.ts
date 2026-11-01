import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { BlobStore } from "../ports/blob-store.ts";
import { presignGetUrl, type S3Address } from "./s3-presign.ts";

export type S3BlobStoreOptions = {
  /** Unset, AWS's own; the Railway bucket and the local server give theirs. */
  endpoint?: string | undefined;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The bucket in the path (`/bucket/key`) instead of the host name, as the local server needs. */
  forcePathStyle: boolean;
};

/** The object storage over S3 (#244): the only file that imports the SDK. */
export function createS3BlobStore(options: S3BlobStoreOptions): BlobStore {
  const client = clientOf(options);
  return {
    async put(key, body, contentType = "application/json") {
      await client.send(
        new PutObjectCommand({ Bucket: options.bucket, Key: key, Body: body, ContentType: contentType }),
      );
    },
    async get(key) {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket: options.bucket, Key: key }));
        return await object.Body?.transformToString("utf8");
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
    // #709 (c2b): by a signed address, read at once: the bytes as written, or the storage's status.
    async bytes(key) {
      const address = await addressOf(client, options.bucket, key);
      const response = await fetch(presignGetUrl(options, address, { now: new Date(), expiresInSeconds: 60 }));
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`The storage answered ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    async temporaryUrl(key, at) {
      return presignGetUrl(options, await addressOf(client, options.bucket, key), at);
    },
  };
}

/** The SDK's HTTP request, read by its fields: its class lives in a package this one does not depend on. */
function isBuiltRequest(value: unknown): value is S3Address {
  return (
    typeof value === "object" &&
    value !== null &&
    "protocol" in value &&
    typeof value.protocol === "string" &&
    "hostname" in value &&
    typeof value.hostname === "string" &&
    "path" in value &&
    typeof value.path === "string" &&
    (!("port" in value) || value.port === undefined || typeof value.port === "number")
  );
}

/** Stops a request the SDK built only to read where it goes. */
class AddressCaught extends Error {
  readonly address: S3Address;

  constructor(address: S3Address) {
    super("The S3 address was read before any request left");
    this.address = address;
  }
}

/**
 * Where the SDK sends the GET of `key` (1st review of #282): its endpoint rules put a bucket with a dot in the path
 * under HTTPS, whose certificate covers no name below it, keep the endpoint's own path, and follow `forcePathStyle`.
 * The request is built and caught before it is signed or sent, so nothing reaches the network.
 */
async function addressOf(client: S3Client, bucket: string, key: string): Promise<S3Address> {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  command.middlewareStack.add(
    () => async (args) => {
      const { request } = args;
      if (!isBuiltRequest(request)) throw new Error("The SDK built a request that is not an HTTP one");
      const { protocol, hostname, port, path } = request;
      throw new AddressCaught({ protocol, hostname, port, path });
    },
    { step: "build", priority: "low" },
  );
  try {
    await client.send(command);
  } catch (error) {
    if (error instanceof AddressCaught) return error.address;
    throw error;
  }
  throw new Error("The SDK sent a request meant only to be built");
}

/** Creates the bucket when it is missing; the local server has none until someone asks. */
export async function createS3Bucket(options: S3BlobStoreOptions): Promise<void> {
  const client = clientOf(options);
  try {
    await client.send(new CreateBucketCommand({ Bucket: options.bucket }));
  } catch (error) {
    if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
  } finally {
    client.destroy();
  }
}

/** Empties the bucket and removes it: the end of a test's own bucket. */
export async function removeS3Bucket(options: S3BlobStoreOptions): Promise<void> {
  const client = clientOf(options);
  try {
    for (;;) {
      const listed = await client.send(new ListObjectsV2Command({ Bucket: options.bucket }));
      const keys = (listed.Contents ?? []).flatMap((object) => (object.Key === undefined ? [] : [{ Key: object.Key }]));
      if (keys.length === 0) break;
      await client.send(new DeleteObjectsCommand({ Bucket: options.bucket, Delete: { Objects: keys } }));
    }
    await client.send(new DeleteBucketCommand({ Bucket: options.bucket }));
  } finally {
    client.destroy();
  }
}

const clientOf = (options: S3BlobStoreOptions): S3Client =>
  new S3Client({
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    region: options.region,
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
    forcePathStyle: options.forcePathStyle,
  });
