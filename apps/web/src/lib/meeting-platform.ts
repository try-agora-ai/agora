import type { MeetingPlatform } from "@agora/contracts";

/** #1244 (ADR-0143): the name of each external meeting's platform, as the interface shows it. */
export const MEETING_PLATFORM_NAME: Record<MeetingPlatform, string> = {
  google_meet: "Google Meet",
  zoom: "Zoom",
  teams: "Microsoft Teams",
};
