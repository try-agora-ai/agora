import { expect, it } from "vitest";
import { meetingPlatformOf, StartCallBody } from "./calls.ts";
import { toPublicId } from "./ids.ts";

// fails if: a link of Google Meet, Zoom or Teams is not recognized as its platform, or any other link is taken
it.each<[string, "google_meet" | "zoom" | "teams" | null]>([
  ["https://meet.google.com/abc-defg-hij", "google_meet"],
  ["https://meet.google.com/abc-defg-hij?authuser=1", "google_meet"],
  ["https://zoom.us/j/81234567890", "zoom"],
  ["https://us06web.zoom.us/j/81234567890?pwd=abc123", "zoom"],
  ["https://acme.zoom.us/w/81234567890?tk=x", "zoom"],
  ["https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d", "teams"],
  ["https://teams.live.com/meet/9876543210123?p=abc", "teams"],
  ["https://teams.microsoft.com/meet/2345678901234?p=abc", "teams"],
  ["http://meet.google.com/abc-defg-hij", null],
  ["https://meet.google.com/abc", null],
  ["https://zoom.us.evil.test/j/81234567890", null],
  ["https://evilzoom.us/j/81234567890", null],
  ["https://zoom.us/signin", null],
  ["https://teams.microsoft.com.evil.test/l/meetup-join/x", null],
  ["https://example.com/j/81234567890", null],
  ["not a link", null],
])("%s is %s", (url, expected) => {
  expect(meetingPlatformOf(url)).toBe(expected);
});

// fails if: a start with a link no platform recognizes is accepted
it("refuses a start whose meeting link is not Google Meet, Zoom or Teams", () => {
  const body = {
    eventId: "0190a0b0-0000-7000-8000-000000000001",
    agentIds: [toPublicId("agent", "0190a0b0-0000-7000-8000-00000000000a")],
  };
  expect(StartCallBody.safeParse({ ...body, meetingUrl: "https://zoom.us/j/81234567890" }).success).toBe(true);
  expect(StartCallBody.safeParse({ ...body, meetingUrl: "https://example.com/j/1" }).success).toBe(false);
});
