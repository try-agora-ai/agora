// #1214 (ADR-0138): the media of an internal call, a room of a media server per call where the Room's members and its
// agents speak. The first implementation is LiveKit (LiveKit Cloud for the test, a server of our own later); no type
// of its SDK appears here.

/**
 * Who a join token is for: a member of the Room, an agent of the call (through the call's voice bridge), or (#1230,
 * ADR-0143) the external meeting of the call, carried in by the meeting gateway.
 */
type CallParticipantKind = "person" | "agent" | "meeting";

/** What a webhook of the media server tells, already verified and translated. Never any audio or text. */
export type CallMediaEvent =
  | { kind: "participant_joined"; room: string; identity: string }
  | { kind: "participant_left"; room: string; identity: string }
  | { kind: "room_finished"; room: string }
  | { kind: "ignored" };

export type CallMedia = {
  /** Where a browser or the voice bridge connects, as the media server's client SDKs take it (`wss://…`). */
  readonly url: string;
  /** Opens the room of a call; a room that is already open is a success. */
  openRoom(room: string): Promise<void>;
  /**
   * A short token that lets `identity` (`user_…`, `agent_…` or `meeting_…`) into `room` alone, shown as `name`. It only admits:
   * a participant that is in keeps its place after it expires.
   */
  joinToken(input: {
    room: string;
    identity: string;
    name: string;
    kind: CallParticipantKind;
    ttlSeconds: number;
  }): Promise<string>;
  /**
   * #1268: takes `identity` out of `room` now, as the media server does when the room closes; one who is not in it, or
   * a room that is gone, is a success. A token of theirs still valid admits them again: what they enter is checked
   * when the media server tells it (`participant_joined`).
   */
  removeParticipant(input: { room: string; identity: string }): Promise<void>;
  /**
   * #1294: the identities (`user_…`, `agent_…`, `meeting_…`) in `room` now, for the Room to show who is in its call
   * before one joins; a room that is gone has nobody. Never their names: the Room names its own people.
   */
  listParticipants(room: string): Promise<string[]>;
  /** Closes the room and takes everyone out of it; a room that is gone already is a success. */
  closeRoom(room: string): Promise<void>;
  /**
   * Verifies and translates a webhook: null when its signature does not hold, which the caller answers without
   * reading anything.
   */
  readWebhook(rawBody: string, headers: { authorization: string | null }): Promise<CallMediaEvent | null>;
};

export class CallMediaError extends Error {
  readonly operation: "open_room" | "close_room" | "remove_participant" | "list_participants";
  readonly status: number | null;
  constructor(operation: CallMediaError["operation"], status: number | null) {
    super(`The call media failed to ${operation.replaceAll("_", " ")}${status === null ? "" : ` (status ${status})`}`);
    this.name = "CallMediaError";
    this.operation = operation;
    this.status = status;
  }
}
