import type { MeResponse } from "@agora/contracts";
import { type ApiClient, fetchConversation, fetchRoom, fetchRoomEvents } from "./api.ts";
import { loadMarkdown } from "./load-markdown.ts";

/** One opening owns both reads, including when they start before Work's chunk arrives. */
export function startRoomOpening(client: ApiClient, roomId: string, parent: AbortSignal) {
  void loadMarkdown();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  return {
    roomId,
    controller,
    room: fetchRoom(client, roomId, signal),
    history: fetchRoomEvents(client, roomId, undefined, signal),
  };
}

/** ADR-0169: a conversation's opening also says which agent it is with, `null` with Metis. */
export type RoomOpening = ReturnType<typeof startRoomOpening> & { agentId?: Promise<string | null> };

/**
 * ADR-0086: a conversation of the personal chat opens as a Room, for the Room's own view: its owner the one member, no
 * agents of a Room and nothing to change in it. It reads `/conversations/:id`, which answers only its owner and never
 * for a Room, so a Room at this address is not found.
 */
export function startConversationOpening(
  client: ApiClient,
  conversationId: string,
  owner: MeResponse["user"],
  parent: AbortSignal,
): RoomOpening {
  void loadMarkdown();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const read = fetchConversation(client, conversationId, signal);
  return {
    roomId: conversationId,
    controller,
    agentId: read.then((result) => (result.ok ? result.value.agentId : null)),
    room: read.then((result) =>
      result.ok
        ? {
            ok: true,
            value: {
              id: result.value.id,
              name: result.value.title ?? "",
              createdAt: result.value.createdAt,
              lastSeq: result.value.lastSeq,
              members: [
                {
                  userId: owner.id,
                  name: owner.name,
                  photoVersion: owner.photoVersion,
                  role: "member",
                  status: "active",
                },
              ],
              agents: [],
              canRename: false,
              canManageMembers: false,
              canManageAgents: false,
              archived: false,
              canArchive: false,
              canRestore: false,
              canMarkMemory: false,
              canStartCall: false,
              canBringAgentToMeeting: false,
              turnTaking: "natural",
              canChangeTurnTaking: false,
              welcomeNewMembers: true,
              canChangeWelcome: false,
            },
          }
        : result,
    ),
    history: fetchRoomEvents(client, conversationId, undefined, signal),
  };
}
