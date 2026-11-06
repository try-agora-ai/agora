import { randomUUID } from "node:crypto";
import { createConversation } from "../modules/rooms/index.ts";
import { beginGeneration, changeRunState, postMessageAndRequestRuns } from "../modules/runs/index.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";

/** A real personal run, after its request message and queued event. */
export async function queuedPersonalRun(deps: ReturnType<typeof makeTestDeps>, auth: AuthContext) {
  const conversation = await createConversation(deps, auth, {});
  if (!conversation.ok) throw new Error(conversation.error.code);
  const index = deps.runLauncher.launched.length;
  const requestEventId = randomUUID();
  const message = await postMessageAndRequestRuns(deps, auth, {
    roomId: conversation.value.id,
    eventId: requestEventId,
    text: "Help me write a Skill",
  });
  if (!message.ok) throw new Error(message.error.code);
  const run = deps.runLauncher.launched[index];
  if (!run) throw new Error("No personal run was requested");
  return { conversationId: conversation.value.id, agentId: run.agentId, runId: run.runId, requestEventId, after: 2 };
}

/** A real personal run, after its message, queued and working events; generation has captured G0. */
export async function workingPersonalRun(deps: ReturnType<typeof makeTestDeps>, auth: AuthContext) {
  const scene = await queuedPersonalRun(deps, auth);
  const run = { runId: scene.runId };
  const started = await changeRunState(deps, auth, { runId: run.runId, status: "working" });
  if (!started.ok) throw new Error(started.error.code);
  const generation = await beginGeneration(deps, auth, { runId: run.runId });
  if (!generation.ok) throw new Error(generation.error.code);
  return {
    ...scene,
    permissionsVersion: generation.value.permissionsVersion,
    after: 3,
  };
}
