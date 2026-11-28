import type { ComponentType, ReactNode } from "react";

/**
 * #1215 (ADR-0138): the audio of the call inside the Room, as the web sees it. No type of the media server's SDK appears
 * here: the only implementation, on LiveKit, is `livekit-call-audio.tsx`, and the tests use a fake.
 */

/** Someone in the call: a person (`user_…`) or an agent (`agent_…`), by the identity the API gave their token. */
export type CallAudioParticipant = {
  identity: string;
  /** The name the token carried; the Room's own name for them is preferred where the Room knows them. */
  name: string;
  speaking: boolean;
  muted: boolean;
  /** This tab's own person. */
  self: boolean;
};

export type CallAudioSession = {
  status: "connecting" | "connected";
  /** `blocked`: the browser refused the microphone; `unavailable`: none was found, or another app holds it. */
  microphone: "on" | "muted" | "blocked" | "unavailable";
  participants: CallAudioParticipant[];
  /** The browser holds the others' audio until the person allows it with a click. */
  audioBlocked: boolean;
  startAudio: () => void;
  setMuted: (muted: boolean) => void;
};

export type CallAudioProps = {
  url: string;
  token: string;
  /**
   * The media server let the person go (`left`: the call's channel closed), could not take them in (`failed`), or
   * replaced this tab (`moved`: the same person joined the call from another tab).
   */
  onGone: (reason: "left" | "failed" | "moved") => void;
  children: (session: CallAudioSession) => ReactNode;
};

/** Mounting it connects to the call's audio channel with the token; unmounting it leaves. */
export type CallAudio = ComponentType<CallAudioProps>;
