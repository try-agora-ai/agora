import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import type { RetrievedSource } from "./citations.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #250: the reply posted carries the citations of the refs it marks (D15 of epic #2), once, with the message.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

const DATA_SOURCE = "0199e5c2-7f3a-7b4c-8d5e-000000000001";
const FILE = "0199e5c2-7f3a-7b4c-8d5e-000000000002";

const plan: RetrievedSource = {
  ref: "k3x",
  sourceKind: "notion",
  title: "Launch plan",
  sourceUrl: "https://www.notion.so/acme/launch-plan",
  fileId: null,
  snippet: "We ship on Friday.",
  documentId: "page-launch-plan",
  dataSourceId: DATA_SOURCE,
};

const memo: RetrievedSource = {
  ref: "m7q",
  sourceKind: "file",
  title: "memo.md",
  sourceUrl: null,
  fileId: FILE,
  snippet: "The review is on Thursday.",
  documentId: `file_${FILE}`,
  dataSourceId: DATA_SOURCE,
};

/**
 * Ada's Room with Atlas and a run of her request, working: the model's turn is over. The Room has a Collection of the
 * whole data source the sources come from: the gate posts only citations its slices cover (#308).
 */
async function workingRun(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  // ADR-0082: Atlas learns the Collection in its version 2, the version its reply records.
  await collectionInRoom(deps, owner, roomId, {
    name: "Acme",
    source: { name: "Acme Notion", kind: "notion", id: DATA_SOURCE },
    documents: [],
  });
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return { owner, roomId, runId: queued.runId, requestSeq };
}

async function agentMessages(deps: TestDeps, reader: AuthContext, roomId: string): Promise<unknown[]> {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload] : [],
  );
}

// fails if: the message does not carry the citations of its marks, numbered as they first appear, or keeps a mark
// of a ref the run did not receive
it("the reply posted carries the citations of its marks, and a ref the run did not receive leaves the text", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, requestSeq } = await workingRun(deps);

  const posted = await postRunReply(deps, owner, {
    runId,
    text: "The review is on Thursday :cite[m7q] and we ship on Friday :cite[k3x, zz9] :cite[zz8].",
    sources: [plan, memo],
  });

  // What the worker counts (#250, observability): the citations, and the refs dropped, once, by the post that wrote.
  expect(posted).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false, citations: { cited: 2, dropped: 2 } },
  });
  expect(await agentMessages(deps, owner, roomId)).toEqual([
    {
      text: "The review is on Thursday :cite[1] and we ship on Friday :cite[2].",
      replyToSeq: requestSeq,
      agentVersion: 2,
      citations: [
        {
          number: 1,
          sourceKind: "file",
          title: "memo.md",
          sourceUrl: null,
          fileId: FILE,
          snippet: "The review is on Thursday.",
          documentId: `file_${FILE}`,
          dataSourceId: DATA_SOURCE,
        },
        {
          number: 2,
          sourceKind: "notion",
          title: "Launch plan",
          sourceUrl: "https://www.notion.so/acme/launch-plan",
          fileId: null,
          snippet: "We ship on Friday.",
          documentId: "page-launch-plan",
          dataSourceId: DATA_SOURCE,
        },
      ],
    },
  ]);
  // The source of the counter of marks dropped (#250, observability): counts, never the text nor a title.
  expect(deps.logger.lines.find((line) => line.msg === "run reply posted")).toMatchObject({
    citations: 2,
    droppedCitationRefs: 2,
  });
});

// fails if: repeating the post (ADR-0035) writes a second message or doubles the citations
it("posting the reply again writes neither a second message nor a second set of citations", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, requestSeq } = await workingRun(deps);

  await postRunReply(deps, owner, { runId, text: "Friday :cite[k3x].", sources: [plan] });
  const again = await postRunReply(deps, owner, { runId, text: "Friday :cite[k3x].", sources: [plan] });

  expect(again).toEqual({ ok: true, value: { outcome: "posted", resent: true } });
  const { ref: _ref, ...cited } = plan;
  expect(await agentMessages(deps, owner, roomId)).toEqual([
    { text: "Friday :cite[1].", replyToSeq: requestSeq, agentVersion: 2, citations: [{ number: 1, ...cited }] },
  ]);
});

// fails if: a reply that cites nothing gets a field the messages before #250 never had
it("a reply that cites nothing is posted as before, without citations", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId, requestSeq } = await workingRun(deps);

  await postRunReply(deps, owner, { runId, text: "Friday.", sources: [plan] });

  expect(await agentMessages(deps, owner, roomId)).toEqual([
    { text: "Friday.", replyToSeq: requestSeq, agentVersion: 2 },
  ]);
});

// fails if: a reply containing both an emoji and a citation is reduced to a reaction and loses its source
it("an emoji followed by a citation remains a cited message", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await workingRun(deps);
  await postRunReply(deps, owner, { runId, text: "👍 :cite[k3x]", sources: [plan] });
  const messages = await agentMessages(deps, owner, roomId);
  expect(messages).toMatchObject([{ text: "👍 :cite[1]", citations: [{ number: 1, title: "Launch plan" }] }]);
});
