import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { expect, it } from "vitest";
import { createS3BlobStore, type S3BlobStoreOptions } from "./s3-blob-store.ts";

// #250, 1st review of #282: the address a citation of a file opens is the one the SDK itself would send the GET of
// that object to, with the same options, so the download reaches the same endpoint as the upload. No request leaves.

const KEY = "files/workspace/a b/plan (1)!.md";
const AT = { now: new Date("2026-10-19T12:00:00Z"), expiresInSeconds: 300 };

/** Where the SDK sends the GET of `key`: caught as the request is built, before it is signed or sent. */
async function sdkAddress(options: S3BlobStoreOptions, key: string): Promise<string> {
  const client = new S3Client({
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    region: options.region,
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
    forcePathStyle: options.forcePathStyle,
  });
  const command = new GetObjectCommand({ Bucket: options.bucket, Key: key });
  let address = "";
  const caught = new Error("caught before the network");
  command.middlewareStack.add(
    () => async (args) => {
      const request: Partial<Record<"protocol" | "hostname" | "port" | "path", unknown>> =
        typeof args.request === "object" && args.request !== null ? args.request : {};
      address = `${request.protocol}//${request.hostname}${request.port === undefined ? "" : `:${request.port}`}${request.path}`;
      throw caught;
    },
    { step: "finalizeRequest", priority: "low" },
  );
  await expect(client.send(command)).rejects.toBe(caught);
  client.destroy();
  return address;
}

const options = (endpoint: string | undefined, bucket: string, forcePathStyle: boolean): S3BlobStoreOptions => ({
  endpoint,
  region: "us-east-1",
  bucket,
  accessKeyId: "agora",
  secretAccessKey: "agora-local-secret",
  forcePathStyle,
});

const matrix = [true, false].flatMap((forcePathStyle) =>
  ["review-bucket", "review.bucket"].flatMap((bucket) =>
    ["http", "https"].flatMap((scheme) =>
      ["", "/s3"].map((path) => ({ forcePathStyle, bucket, endpoint: `${scheme}://storage.example${path}` })),
    ),
  ),
);

// fails if: the address signed differs from the SDK's for the same object: a bucket with a dot in the host under
// HTTPS, whose certificate does not cover it; the endpoint's path dropped; or the path style not followed
it.each([
  ...matrix,
  { forcePathStyle: false, bucket: "review-bucket", endpoint: "http://localhost:7070" },
  { forcePathStyle: false, bucket: "review-bucket", endpoint: "http://127.0.0.1:7070" },
  { forcePathStyle: false, bucket: "review-bucket", endpoint: undefined },
  { forcePathStyle: false, bucket: "review.bucket", endpoint: undefined },
])(
  "with path style $forcePathStyle, bucket $bucket and endpoint $endpoint, the address is the SDK's",
  async ({ forcePathStyle, bucket, endpoint }) => {
    const given = options(endpoint, bucket, forcePathStyle);

    const signed = new URL(await createS3BlobStore(given).temporaryUrl(KEY, AT));

    expect(`${signed.protocol}//${signed.host}${signed.pathname}`).toBe(await sdkAddress(given, KEY));
  },
);
