import { createHash, createHmac } from "node:crypto";
import type { S3BlobStoreOptions } from "./s3-blob-store.ts";

// #250: an address that downloads one object for a few minutes, signed in its query by AWS Signature Version 4
// (https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html). Written here rather than taken from
// @aws-sdk/s3-request-presigner, a dependency the issue did not authorize; only the signature is ours, the address is
// the SDK's. The unit test holds it to AWS's own example and the integration test to the S3 server of compose.yaml.

/** RFC 3986 escaping, as the signature asks: `encodeURIComponent` leaves `!'()*` as they are. */
const encodeRfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf8").digest();
const sha256 = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");

/** Where a request goes, as the SDK built it: the path already escaped and holding the endpoint's own path. */
export type S3Address = { protocol: string; hostname: string; port?: number | undefined; path: string };

/**
 * A GET of the object at `address` signed at `now` for `expiresInSeconds`; the host is the only header signed. The
 * address comes from the SDK (`s3-blob-store.ts`), which alone decides the host, the path style and the escaping.
 * #709: `response` asks the storage to answer with that Content-Disposition and Content-Type, as part of what is signed.
 */
export function presignGetUrl(
  options: Pick<S3BlobStoreOptions, "region" | "accessKeyId" | "secretAccessKey">,
  address: S3Address,
  at: { now: Date; expiresInSeconds: number; response?: { disposition: string; contentType: string } | undefined },
): string {
  const host = address.port === undefined ? address.hostname : `${address.hostname}:${address.port}`;
  const path = address.path;
  const amzDate = at.now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${options.region}/s3/aws4_request`;
  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${options.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(at.expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
    ...(at.response
      ? [
          ["response-content-disposition", at.response.disposition],
          ["response-content-type", at.response.contentType],
        ]
      : []),
  ]
    .map(([name = "", value = ""]) => `${encodeRfc3986(name)}=${encodeRfc3986(value)}`)
    .sort()
    .join("&");
  const canonicalRequest = ["GET", path, query, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${options.secretAccessKey}`, day), options.region), "s3"),
    "aws4_request",
  );
  const signature = hmac(signingKey, stringToSign).toString("hex");
  return `${address.protocol}//${host}${path}?${query}&X-Amz-Signature=${signature}`;
}
