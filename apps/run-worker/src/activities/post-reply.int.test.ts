import { changeRunState, listRoomEvents, queueRuns } from "@agora/domain";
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
