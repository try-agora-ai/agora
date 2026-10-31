import { randomUUID } from "node:crypto";
import { createAgent } from "../modules/agents/create-agent.ts";
import { addRoomAgent } from "../modules/rooms/add-room-agent.ts";
import { createRoom } from "../modules/rooms/create-room.ts";
import { listRooms } from "../modules/rooms/list-rooms.ts";
import { postMessage } from "../modules/rooms/post-message.ts";
import type { AuthContext } from "../platform/auth-context.ts";
import type { makeTestDeps } from "./deps.ts";
import type { FakeAccount } from "./fakes/oauth-providers.ts";
import { joinRoom } from "./join-room.ts";
import { ownerOfNewWorkspace, personIn } from "./people.ts";

type TestDeps = ReturnType<typeof makeTestDeps>;

/** The agent of the scenarios: its instructions are the run's system prompt. */
export const ATLAS = {
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Answer in one sentence.",
  model: "test-small",
};

/** The mention of `agentId` in `text`, where "@Atlas" is written in it; none when it is not. */
export function mentionOf(text: string, agentId: string) {
  const start = text.indexOf(`@${ATLAS.name}`);
  if (start < 0) return {};
  const mention = { type: "agent" as const, id: agentId };
  return { mentions: [mention], mentionSpans: [{ ...mention, start, end: start + ATLAS.name.length + 1 }] };
}

/**
 * A new workspace of `account`, with the agent Atlas in its default Room, and a message of its Owner there: the
 * message a run answers (`requestSeq`). "@Atlas" in `text` is a mention of Atlas. `model` must be one of
 * `deps.modelProviders`; a real provider's, for a test against the real agent runtime.
 */
export async function roomWithAgent(
  deps: TestDeps,
  account: FakeAccount,
  text = "@Atlas sum it up",
  // #440: `roomName`, a Room of the owner's own with that name in place of the default one, which is never archived.
  { model = ATLAS.model, roomName }: { model?: string; roomName?: string } = {},
): Promise<{ owner: AuthContext; roomId: string; agentId: string; requestSeq: number }> {
  const { auth: owner } = await ownerOfNewWorkspace(deps, account);
  const created = roomName === undefined ? undefined : await createRoom(deps, owner, { name: roomName });
  if (created && !created.ok) throw new Error(created.error.code);
  const [room] = created?.ok ? [created.value] : await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const agent = await createAgent(deps, owner, { ...ATLAS, model });
  if (!agent.ok) throw new Error(agent.error.code);
  const added = await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.value.id });
  if (!added.ok) throw new Error(added.error.code);
  const message = await postMessage(deps, owner, {
    roomId: room.id,
    eventId: randomUUID(),
    text,
    ...mentionOf(text, agent.value.id),
  });
  if (!message.ok) throw new Error(message.error.code);
  return { owner, roomId: room.id, agentId: agent.value.id, requestSeq: message.value.event.seq };
}

/** #386: `account` signs in, joins `owner`'s workspace as a member and the Room `roomId` as an active member of it. */
export async function memberOfRoom(
  deps: TestDeps,
  owner: AuthContext,
  roomId: string,
  account: FakeAccount,
): Promise<AuthContext> {
  const person = await personIn(deps, owner.workspaceId, account, "member");
  await joinRoom(deps, person.headers, roomId);
  return person.auth;
}

/**
 * #385: a new workspace of `account`, with an agent of each name in `names` in its default Room (Atlas's settings,
 * each with its own instructions), and a message of its Owner there that mentions them all, in the order of `names`.
 */
export async function roomWithAgents(
  deps: TestDeps,
  account: FakeAccount,
  names: string[],
): Promise<{ owner: AuthContext; roomId: string; agentIds: string[]; requestSeq: number }> {
  const { auth: owner } = await ownerOfNewWorkspace(deps, account);
  const [room] = await listRooms(deps, owner);
  if (!room) throw new Error("the workspace has no default Room");
  const agentIds: string[] = [];
  for (const name of names) {
    const agent = await createAgent(deps, owner, { ...ATLAS, name, instructions: `You are ${name}.` });
    if (!agent.ok) throw new Error(agent.error.code);
    const added = await addRoomAgent(deps, owner, { roomId: room.id, eventId: randomUUID(), agentId: agent.value.id });
    if (!added.ok) throw new Error(added.error.code);
    agentIds.push(agent.value.id);
  }
  let text = "";
  const mentionSpans = agentIds.map((id, index) => {
    const start = text.length;
    text += `@${names[index]} `;
    return { type: "agent" as const, id, start, end: start + (names[index]?.length ?? 0) + 1 };
  });
  text += "give me the summary of the quarter";
  const message = await postMessage(deps, owner, {
    roomId: room.id,
    eventId: randomUUID(),
    text,
    mentions: agentIds.map((id) => ({ type: "agent" as const, id })),
    mentionSpans,
  });
  if (!message.ok) throw new Error(message.error.code);
  return { owner, roomId: room.id, agentIds, requestSeq: message.value.event.seq };
}
