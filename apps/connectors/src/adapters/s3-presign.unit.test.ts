import { expect, it } from "vitest";
import { presignGetUrl } from "./s3-presign.ts";

// fails if: the query signature (AWS Signature Version 4) differs from the one AWS publishes for its own example, so
// no S3 would take the address (#250)
it("signs the address of AWS's own example as AWS does", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html, "An example presigned URL".
  const url = presignGetUrl(
    {
      endpoint: "https://s3.amazonaws.com",
      region: "us-east-1",
      bucket: "examplebucket",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      forcePathStyle: false,
    },
    "test.txt",
    { now: new Date("2013-05-24T00:00:00Z"), expiresInSeconds: 86_400 },
  );

  expect(url).toBe(
    "https://examplebucket.s3.amazonaws.com/test.txt" +
      "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
      "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
      "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
      "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

// fails if: the bucket of a path-style server, or a key with characters to escape, does not reach the address
it("puts the bucket in the path when asked, and escapes each part of the key", () => {
  const url = new URL(
    presignGetUrl(
      {
        endpoint: "http://localhost:7070",
        region: "us-east-1",
        bucket: "agora-connectors",
        accessKeyId: "agora",
        secretAccessKey: "agora-local-secret",
        forcePathStyle: true,
      },
      "files/a b/plan (1).md",
      { now: new Date("2026-10-19T12:00:00Z"), expiresInSeconds: 300 },
    ),
  );

  expect(`${url.origin}${url.pathname}`).toBe("http://localhost:7070/agora-connectors/files/a%20b/plan%20%281%29.md");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
});
