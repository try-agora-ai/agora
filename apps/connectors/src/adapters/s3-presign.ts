import { createHash, createHmac } from "node:crypto";
import type { S3BlobStoreOptions } from "./s3-blob-store.ts";

// #250: an address that downloads one object for a few minutes, signed in its query by AWS Signature Version 4
// (https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html). Written here rather than taken from
// @aws-sdk/s3-request-presigner, a dependency the issue did not authorize; the unit test holds it to AWS's own example
// and the integration test to the S3 server of compose.yaml.

/** RFC 3986 escaping, as the signature asks: `encodeURIComponent` leaves `!'()*` as they are. */
const encodeRfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data, "utf8").digest();
const sha256 = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");

/** A GET of `key` signed at `now` for `expiresInSeconds`; the host is the only header signed. */
export function presignGetUrl(
  options: S3BlobStoreOptions,
  key: string,
  at: { now: Date; expiresInSeconds: number },
): string {
  const endpoint = new URL(options.endpoint ?? `https://s3.${options.region}.amazonaws.com`);
  const escapedKey = key.split("/").map(encodeRfc3986).join("/");
  const host = options.forcePathStyle ? endpoint.host : `${options.bucket}.${endpoint.host}`;
  const path = options.forcePathStyle ? `/${encodeRfc3986(options.bucket)}/${escapedKey}` : `/${escapedKey}`;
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
  return `${endpoint.protocol}//${host}${path}?${query}&X-Amz-Signature=${signature}`;
}
