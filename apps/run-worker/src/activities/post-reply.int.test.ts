import { beginGeneration, changeRunState, listRoomEvents, queueRuns, type RetrievedSource } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { defaultSettings } from "../testing/temporal.ts";
import { createActivities } from "./index.ts";

// #19, item 4: the activity that posts a run's reply, called again for the same run as Temporal does on a retry.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

// fails if: the post activity run twice for the same run writes a second message.posted
it("the post activity run twice for the same run writes a single message.posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const activities = createActivities({ ...deps, agentRuntime: new FakeAgentRuntime() }, defaultSettings());
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };

  const ends = [await activities.postReply(request, "Friday."), await activities.postReply(request, "Friday.")];

  expect(ends).toEqual([{ outcome: "posted" }, { outcome: "posted" }]);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const messages = log.ok ? log.value.events.filter((event) => event.type === "message.posted") : [];
  expect(messages.map((event) => [event.author.type, event.payload.text])).toEqual([
    ["user", "@Atlas sum it up"],
    ["agent", "Friday."],
  ]);
  expect(deps.logger.lines.filter((line) => line.msg === "run reply post repeated")).toHaveLength(1);
});

// fails if: a post scheduled by a workflow from before #308, which knows only one reason to redo, gets G4's refusal as
// a reason it cannot read; or the post of a workflow from #308 on does not say why the gate refused it
it("a citation outside the Room is a redo for both posts, said as permissions_changed to a workflow from before #308", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const activities = createActivities({ ...deps, agentRuntime: new FakeAgentRuntime() }, defaultSettings());
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  // A chunk of a data source no Collection of the Room covers.
  const source: RetrievedSource = {
    ref: "k3x",
    sourceKind: "notion",
    title: "Launch plan",
    sourceUrl: null,
    fileId: null,
    snippet: "We ship on Friday.",
    documentId: "page-launch-plan",
    dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
    parents: ["page-launch-plan"],
  };
  const reply = { text: "Friday :cite[k3x].", sources: [source], permissionsVersion: begun.value.permissionsVersion };

  const before = await activities.postGatedReplyV2(request, reply, 0);
  const now = await activities.postGatedReplyV3(request, reply, 0);

  expect([before, now]).toEqual([{ redo: "permissions_changed" }, { redo: "citation_outside_room" }]);
});
