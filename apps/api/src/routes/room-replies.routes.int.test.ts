import { Problem, ReplyRunsResponse, toPublicId } from "@agora/contracts";
import { changeRunState, listRoomEvents, postRunReply, queueRuns } from "@agora/domain";
import { makeTestDeps, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #666: the run behind each agent's reply, through the route the web reads for the header of the reply.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

// fails if: the route answers outside the contract, or lets someone of another workspace read the Room's runs
it("answers the Room's reader within the contract and someone of another workspace with 404", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: run.runId, text: "Friday." });
  if (!posted.ok) throw new Error(posted.error.code);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  const replySeq = log.ok ? log.value.events.find((event) => event.author.type === "agent")?.seq : undefined;
  if (replySeq === undefined) throw new Error("no reply was posted");
  // The request is a person's message, with no run.
  const path = `/rooms/${toPublicId("room", roomId)}/replies?seqs=${requestSeq},${replySeq}`;

  const read = await expectJson(
    await app.request(path, { headers: await signIn(deps, "google", ada) }),
    200,
    ReplyRunsResponse,
  );
  const outsider = await signIn(deps, "google", zed);
  await app.request("/workspaces", {
    method: "POST",
    headers: { ...Object.fromEntries(outsider), "content-type": "application/json" },
    body: JSON.stringify({ name: "Globex" }),
  });
  const refused = await expectJson(await app.request(path, { headers: outsider }), 404, Problem);

  expect(read).toEqual({
    replies: [
      { seq: replySeq, runId: toPublicId("run", run.runId), durationMs: 0, steps: 0, canSeeRun: true, toolCalls: [] },
    ],
  });
  expect(refused.code).toBe("not_found");
});
