import { expect, it } from "vitest";
import { presignGetUrl } from "./s3-presign.ts";

// fails if: the query signature (AWS Signature Version 4) differs from the one AWS publishes for its own example, so
// no S3 would take the address (#250)
it("signs the address of AWS's own example as AWS does", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html, "An example presigned URL".
  const url = presignGetUrl(
    {
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
    { protocol: "https:", hostname: "examplebucket.s3.amazonaws.com", path: "/test.txt" },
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

// fails if: the port of the endpoint is left out of the address or of the host signed, so a local server refuses it
it("keeps the port in the address it signs", () => {
  const url = new URL(
    presignGetUrl(
      { region: "us-east-1", accessKeyId: "agora", secretAccessKey: "agora-local-secret" },
      { protocol: "http:", hostname: "localhost", port: 7070, path: "/agora-connectors/files/a%20b/plan%20%281%29.md" },
      { now: new Date("2026-10-19T12:00:00Z"), expiresInSeconds: 300 },
    ),
  );

  expect(`${url.origin}${url.pathname}`).toBe("http://localhost:7070/agora-connectors/files/a%20b/plan%20%281%29.md");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
});

// fails if: the Content-Disposition and the Content-Type asked of the storage are left out of the address, or out of
// what is signed, so it would answer without them or refuse the address (#709 review)
it("signs the Content-Disposition and the Content-Type asked of the storage, and asks none when none is given", () => {
  const sign = (response?: { disposition: string; contentType: string }) =>
    new URL(
      presignGetUrl(
        { region: "us-east-1", accessKeyId: "agora", secretAccessKey: "agora-local-secret" },
        { protocol: "http:", hostname: "localhost", port: 7070, path: "/agora-connectors/attachments/a" },
        { now: new Date("2026-10-19T12:00:00Z"), expiresInSeconds: 300, response },
      ),
    );

  const plain = sign();
  const download = sign({ disposition: "attachment; filename*=UTF-8''Plan.md", contentType: "text/markdown" });

  expect([...plain.searchParams.keys()].filter((name) => name.startsWith("response-"))).toEqual([]);
  expect([
    download.searchParams.get("response-content-disposition"),
    download.searchParams.get("response-content-type"),
  ]).toEqual(["attachment; filename*=UTF-8''Plan.md", "text/markdown"]);
  expect(download.searchParams.get("X-Amz-Signature")).not.toBe(plain.searchParams.get("X-Amz-Signature"));
});
