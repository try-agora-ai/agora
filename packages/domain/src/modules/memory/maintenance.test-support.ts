import { randomUUID } from "node:crypto";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { createRoom, postMessage } from "../rooms/index.ts";
import type { AdmissionInput, MemorySystemActor } from "./admit-room-memory.ts";

export const TEXT = "We have agreed to launch the beta on 15 January";
export async function scenario() {
  const deps = {
    ...makeTestDeps({ clock: { now: () => new Date("2026-11-10T12:00:00Z") } }),
    agentRuntime: new FakeAgentRuntime(),
  };
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const created = await createRoom(deps, auth, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: TEXT });
  if (!posted.ok) throw new Error(posted.error.code);
  const seq = posted.value.event.seq;
  const actor: MemorySystemActor = { type: "room_memory", workspaceId: auth.workspaceId, roomId };
  const candidate = {
    kind: "decision",
    statement: TEXT,
    evidence: [{ seq, start: 0, end: TEXT.length, quote: TEXT }] satisfies [AdmissionInput["evidence"][number]],
    confidence: 0.99,
  };
  const verdict = {
    verdict: "supported",
    relevant: true,
    sensitive: false,
    explicitHumanAssertion: true,
    operation: "ADD",
    validFrom: "2026-11-01T12:00:00Z",
  };
  return { deps, auth, roomId, seq, actor, candidate, verdict };
}
