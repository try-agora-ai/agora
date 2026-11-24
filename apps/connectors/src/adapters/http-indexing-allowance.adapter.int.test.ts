import { toPublicId } from "@agora/contracts";
import { createJsonLogger } from "@agora/domain/logger";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AGORA_API_TOKEN, FakeAgoraApi } from "../testing/fake-agora-api.ts";
import { createHttpIndexingAllowance } from "./http-indexing-allowance.ts";

// ADR-0159 (#1350): the Connectors ask the API whether a workspace may index more, and go on when it does not answer.

const acme = "0199e5c2-0000-7000-8000-0000000000a1";
const globex = "0199e5c2-0000-7000-8000-0000000000a2";

let api: FakeAgoraApi;
beforeEach(async () => {
  api = await new FakeAgoraApi().start();
});
afterEach(() => api.close());

function allowance(url: string, logs: string[] = []) {
  const logger = createJsonLogger({ level: "debug", write: (line) => logs.push(line) });
  return createHttpIndexingAllowance({ url: `${url}/`, token: AGORA_API_TOKEN, timeoutMs: 5_000, logger });
}

// fails if: the answer of one workspace is taken for another, or the question goes without the token or the prefix
it("asks the API for each workspace, with its token and the prefixed id", async () => {
  api.stop(acme);
  const indexing = allowance(api.url);

  expect(await indexing.allows(acme)).toBe(false);
  expect(await indexing.allows(globex)).toBe(true);
  expect(api.asked).toEqual([toPublicId("workspace", acme), toPublicId("workspace", globex)]);
  expect(api.unscripted).toEqual([]);
});

// fails if: an API that fails or is gone stops the indexing, or does so without a trace in the log
it("lets the document through when the API fails or does not answer, and logs it", async () => {
  api.stop(acme).fail();
  const logs: string[] = [];
  expect(await allowance(api.url, logs).allows(acme)).toBe(true);

  const gone = api.url;
  await api.close();
  expect(await allowance(gone, logs).allows(acme)).toBe(true);
  api = await new FakeAgoraApi().start();

  const lines = logs.map((line) => JSON.parse(line));
  expect(lines.map((line) => [line.msg, line.workspaceId])).toEqual([
    ["indexing allowance unanswered", toPublicId("workspace", acme)],
    ["indexing allowance unanswered", toPublicId("workspace", acme)],
  ]);
  expect(lines[0].status).toBe(500);
});

// fails if: the Connectors without the API's address configured ask anything or stop a document
it("without the API's address, every workspace may index and nothing is asked", async () => {
  api.stop(acme);
  expect(await createHttpIndexingAllowance(undefined).allows(acme)).toBe(true);
  expect(api.asked).toEqual([]);
});
