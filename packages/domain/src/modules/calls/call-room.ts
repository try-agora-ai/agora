import { toPublicId } from "@agora/contracts";

/**
 * #1214 (ADR-0138): the room of the call media for a call, named after it: the public id, so the media server's logs
 * and webhooks read as ours and a room's name gives back its call.
 */
export const callRoomName = (callId: string) => toPublicId("call", callId);
