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
import { presignGetUrl } from "./s3-presign.ts";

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
    async temporaryUrl(key, at) {
      return presignGetUrl(options, key, at);
    },
  };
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
