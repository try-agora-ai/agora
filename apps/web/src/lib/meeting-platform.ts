import type { CallPlatform, MeetingPlatform } from "@agora/contracts";

/** #1244 (ADR-0143): the name of each external meeting's platform, as the interface shows it. */
export const MEETING_PLATFORM_NAME: Record<MeetingPlatform, string> = {
  google_meet: "Google Meet",
  zoom: "Zoom",
  teams: "Microsoft Teams",
};

/**
 * #1293: what a call is called, by where it happens: a call inside the Room is a Room call, one in an external meeting
 * is named after its platform. A call whose start is not loaded yet has no platform known, so it is only a call.
 */
export function callNameOf(platform: CallPlatform | null): string {
  if (platform === null) return "Call";
  if (platform === "livekit") return "Room call";
  return `${MEETING_PLATFORM_NAME[platform]} call`;
}
