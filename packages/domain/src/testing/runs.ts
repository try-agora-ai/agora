import { randomUUID } from "node:crypto";
import { createAgent } from "../modules/agents/create-agent.ts";
import { listRooms } from "../modules/rooms/list-rooms.ts";
import { postMessage } from "../modules/rooms/post-message.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeAccount } from "./fakes/oauth-providers.ts";
import { ownerOfNewWorkspace } from "./people.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** The agent of the scenarios: its instructions are the run's system prompt. */
export const ATLAS = {
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Answer in one sentence.",
  model: "test-small",
};

/**
 * A new workspace of `account`, with the agent Atlas, and a message of its Owner in the default Room: the message
 * a run answers (`requestSeq`).
 */
export async function roomWithAgent(
  deps: TestDeps,
  account: FakeAccount,
  text = "@Atlas sum it up",
): Promise<{ owner: AuthContext; roomId: string; agentId: string; requestSeq: number }> {
  const { auth: owner } = await ownerOfNewWorkspace(deps, account);
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const agent = await createAgent(deps, owner, ATLAS);
  if (!agent.ok) throw new Error(agent.error.code);
  const message = await postMessage(deps, owner, { roomId: room.id, eventId: randomUUID(), text });
  if (!message.ok) throw new Error(message.error.code);
  return { owner, roomId: room.id, agentId: agent.value.id, requestSeq: message.value.event.seq };
}
