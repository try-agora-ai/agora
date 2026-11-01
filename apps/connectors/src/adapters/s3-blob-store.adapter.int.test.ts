import { afterAll, beforeAll, expect, it } from "vitest";
import { removeTestBucket, testBucket } from "../testing/deps.ts";
import { createS3BlobStore } from "./s3-blob-store.ts";

// #244: the object storage over S3, against the local server of compose.yaml, as the Railway bucket in staging.

let bucket: Awaited<ReturnType<typeof testBucket>>;
beforeAll(async () => {
  bucket = await testBucket();
});
afterAll(() => removeTestBucket(bucket));

// fails if: what is written is not what is read back, byte for byte, or a second write does not replace the first
it("an object written is read back as it was, and a second write replaces it", async () => {
  const blobs = createS3BlobStore(bucket);

  await blobs.put("upserts/w1/one.json", '{"title":"Plano de ação — 2º trimestre"}');
  const first = await blobs.get("upserts/w1/one.json");
  await blobs.put("upserts/w1/one.json", '{"title":"again"}');

  expect({ first, second: await blobs.get("upserts/w1/one.json") }).toEqual({
    first: '{"title":"Plano de ação — 2º trimestre"}',
    second: '{"title":"again"}',
  });
});

// fails if: a missing object reads as an error the queue would retry, or as an empty payload
it("an object that is not there reads as undefined", async () => {
  const blobs = createS3BlobStore(bucket);

  expect(await blobs.get("upserts/w1/missing.json")).toBeUndefined();
});

// fails if: the adapter ignores its credentials, so a wrong secret still reads and writes
it("a wrong secret is refused by the server", async () => {
  const blobs = createS3BlobStore({ ...bucket, secretAccessKey: "not-the-secret" });

  await expect(blobs.put("upserts/w1/refused.json", "{}")).rejects.toThrow();
  expect(await createS3BlobStore(bucket).get("upserts/w1/refused.json")).toBeUndefined();
});

// #709 (c2b): an attachment read for a run, byte for byte.
// fails if: the bytes read back are not those written, a missing object reads as some, or a refusal passes for bytes
it("an object's bytes are read back as written; a missing one is none, and a refusal fails", async () => {
  const blobs = createS3BlobStore(bucket);
  const written = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);

  await blobs.put("attachments/w1/image", written, "image/png");

  expect(await blobs.bytes("attachments/w1/image")).toEqual(written);
  expect(await blobs.bytes("attachments/w1/missing")).toBeUndefined();
  await expect(
    createS3BlobStore({ ...bucket, secretAccessKey: "not-the-secret" }).bytes("attachments/w1/image"),
  ).rejects.toThrow("The storage answered 403");
});
