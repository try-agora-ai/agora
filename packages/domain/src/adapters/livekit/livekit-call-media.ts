import { AccessToken, RoomServiceClient, TrackSource, TwirpError, WebhookReceiver } from "livekit-server-sdk";
import { type CallMedia, CallMediaError, type CallMediaEvent } from "../../ports/call-media.ts";

/** How long an open room waits for its first participant, and for one to come back after the last left, in seconds. */
const EMPTY_TIMEOUT_SECONDS = 600;
const DEPARTURE_TIMEOUT_SECONDS = 120;

const statusOf = (error: unknown) => (error instanceof TwirpError ? error.status : null);

/**
 * #1214 (ADR-0138): the media of the calls on a LiveKit server, the Cloud for now or our own later: only its URL and
 * key change. LiveKit signs its webhooks with the same key, so there is no secret of its own for them.
 */
export function createLiveKitCallMedia(options: { url: string; apiKey: string; apiSecret: string }): CallMedia {
  // The SDK turns the `wss://` of the clients into the `https://` of its API.
  const rooms = new RoomServiceClient(options.url, options.apiKey, options.apiSecret, { requestTimeout: 10 });
  const webhooks = new WebhookReceiver(options.apiKey, options.apiSecret);
  return {
    url: options.url,
    async openRoom(room) {
      try {
        await rooms.createRoom({
          name: room,
          emptyTimeout: EMPTY_TIMEOUT_SECONDS,
          departureTimeout: DEPARTURE_TIMEOUT_SECONDS,
        });
      } catch (error) {
        throw new CallMediaError("open_room", statusOf(error));
      }
    },
    async joinToken(input) {
      const token = new AccessToken(options.apiKey, options.apiSecret, {
        identity: input.identity,
        name: input.name,
        ttl: input.ttlSeconds,
      });
      token.kind = input.kind === "agent" ? "agent" : "standard";
      // ADR-0138: voice only (the microphone; no camera, no screen), and no data channel: what the Room keeps goes
      // through the API, not through the media server. ADR-0144: the meeting gateway alone tells the room who is in
      // the external meeting and who speaks there, for the voice bridge to name each turn; the Room keeps none of it.
      token.addGrant({
        room: input.room,
        roomJoin: true,
        canPublish: true,
        canPublishSources: [TrackSource.MICROPHONE],
        canSubscribe: true,
        canPublishData: input.kind === "meeting",
      });
      return token.toJwt();
    },
    async removeParticipant(input) {
      try {
        await rooms.removeParticipant(input.room, input.identity);
      } catch (error) {
        // Not in the room, or the room is gone: they are out already.
        if (error instanceof TwirpError && error.code === "not_found") return;
        throw new CallMediaError("remove_participant", statusOf(error));
      }
    },
    async listParticipants(room) {
      try {
        return (await rooms.listParticipants(room)).map((participant) => participant.identity);
      } catch (error) {
        // The room is gone, or not open yet: nobody is in it.
        if (error instanceof TwirpError && error.code === "not_found") return [];
        throw new CallMediaError("list_participants", statusOf(error));
      }
    },
    async closeRoom(room) {
      try {
        await rooms.deleteRoom(room);
      } catch (error) {
        if (error instanceof TwirpError && error.code === "not_found") return;
        throw new CallMediaError("close_room", statusOf(error));
      }
    },
    async readWebhook(rawBody, headers): Promise<CallMediaEvent | null> {
      if (headers.authorization === null) return null;
      let event: Awaited<ReturnType<WebhookReceiver["receive"]>>;
      try {
        event = await webhooks.receive(rawBody, headers.authorization);
      } catch {
        // A wrong key, a body that is not the signed one, or a header that is no token: all the same refusal.
        return null;
      }
      const room = event.room?.name;
      const identity = event.participant?.identity;
      if (room === undefined) return { kind: "ignored" };
      switch (event.event) {
        case "participant_joined":
        case "participant_left":
          return identity === undefined ? { kind: "ignored" } : { kind: event.event, room, identity };
        case "room_finished":
          return { kind: "room_finished", room };
        default:
          return { kind: "ignored" };
      }
    },
  };
}
