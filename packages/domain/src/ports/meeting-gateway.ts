// #1230 (ADR-0143): the meeting gateway, which takes the agents of a call to an external meeting (Google Meet, Zoom,
// Teams). It joins the meeting as a guest and carries its audio, both ways, into the call's room of the call media;
// there the voice bridge hears and speaks as in a call inside the Room (ADR-0140). It has no brain and no database.
// The first implementation will be our own service (`apps/meeting-gateway`); no type of a vendor appears here.

/**
 * Where the gateway is in the meeting: `joining` until the meeting answers, `lobby` while it waits for the host to let
 * it in, `in_call` once in, `denied` when the host or the platform refused it, `left` when it went out (the meeting
 * ended, it was removed, or it was asked to leave), and `failed` when it could not go on.
 */
export type MeetingGatewayState = "joining" | "lobby" | "in_call" | "denied" | "left" | "failed";

export type MeetingGateway = {
  /**
   * Takes the call's agents to the meeting at `meetingUrl`, shown there under their names, and into the call's room
   * of the call media with `livekit`'s token. Resolves once the gateway took the request; where it is after that comes
   * as its `state`. Attending a call it already attends is a success.
   */
  attend(input: {
    callId: string;
    meetingUrl: string;
    agentNames: string[];
    livekit: { url: string; room: string; token: string };
  }): Promise<void>;
  /**
   * Where the gateway is in the call's meeting now, asked of the gateway itself; null when it does not attend the
   * call. It reports only states, never what is said or who is in the meeting by name.
   */
  state(callId: string): Promise<MeetingGatewayState | null>;
  /** Takes the call's agents out of the meeting; a call it does not attend (any more) is a success. */
  leave(callId: string): Promise<void>;
};
