import { expect, it } from "vitest";
import { readCalendarInvite } from "./calendar-invite.ts";

// A Google Calendar invite as Gmail sends it, anonymized: folded lines, TZID, the Meet link in X-GOOGLE-CONFERENCE.
const GOOGLE = [
  "BEGIN:VCALENDAR",
  "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
  "VERSION:2.0",
  "METHOD:REQUEST",
  "BEGIN:VTIMEZONE",
  "TZID:America/Sao_Paulo",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "DTSTART;TZID=America/Sao_Paulo:20261113T150000",
  "DTEND;TZID=America/Sao_Paulo:20261113T153000",
  "ORGANIZER;CN=Ana Lima:mailto:Ana@Acme.test",
  "UID:7kq2abc@google.com",
  'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Atlas";X-NUM-GUESTS=0:mailto:atlas-0123',
  " 456789ab@agents.tryagora.ai",
  "ATTENDEE;CN=Bruno:mailto:bruno@acme.test",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij",
  "SEQUENCE:0",
  "SUMMARY:Weekly sync\\, launch\\; Q4",
  "DESCRIPTION:Join with Google Meet: https://meet.google.com/abc-defg-hij\\n",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

// fails if: the time zone, the folded attendee, the escaped title or the Meet link is misread
it("reads a Google Calendar invite", () => {
  expect(readCalendarInvite(GOOGLE)).toEqual({
    method: "request",
    uid: "7kq2abc@google.com",
    sequence: 0,
    title: "Weekly sync, launch; Q4",
    // 15:00 in São Paulo (UTC-3, no daylight saving) is 18:00 UTC.
    startsAt: new Date("2026-11-13T18:00:00Z"),
    organizerEmail: "ana@acme.test",
    attendeeEmails: ["atlas-0123456789ab@agents.tryagora.ai", "bruno@acme.test"],
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    recurring: false,
  });
});

it("marks a recurring event", () => {
  expect(readCalendarInvite(GOOGLE.replace("SEQUENCE:0", "RRULE:FREQ=WEEKLY;BYDAY=TH\r\nSEQUENCE:0"))?.recurring).toBe(
    true,
  );
});

it("reads a cancellation and a new version", () => {
  const cancel = GOOGLE.replace("METHOD:REQUEST", "METHOD:CANCEL").replace("SEQUENCE:0", "SEQUENCE:2");
  expect(readCalendarInvite(cancel)).toMatchObject({ method: "cancel", sequence: 2 });
});

it("reads a time in UTC, and one in a zone with daylight saving", () => {
  expect(
    readCalendarInvite(GOOGLE.replace("DTSTART;TZID=America/Sao_Paulo:20261113T150000", "DTSTART:20261113T150000Z"))
      ?.startsAt,
  ).toEqual(new Date("2026-11-13T15:00:00Z"));
  // New York in July is UTC-4.
  expect(
    readCalendarInvite(
      GOOGLE.replace("TZID=America/Sao_Paulo:20261113T150000", "TZID=America/New_York:20260715T090000"),
    )?.startsAt,
  ).toEqual(new Date("2026-07-15T13:00:00Z"));
});

// fails if: an event without a time to join, or without an id, is taken as an invite
it.each<[string, string]>([
  ["an all-day event", GOOGLE.replace("DTSTART;TZID=America/Sao_Paulo:20261113T150000", "DTSTART;VALUE=DATE:20261113")],
  ["no UID", GOOGLE.replace("UID:7kq2abc@google.com\r\n", "")],
  ["no event", "BEGIN:VCALENDAR\r\nEND:VCALENDAR"],
])("refuses %s", (_name, ics) => {
  expect(readCalendarInvite(ics)).toBeNull();
});

it("has no meeting link when the invite has no Google Meet", () => {
  const zoom = GOOGLE.replace(/https:\/\/meet\.google\.com\/abc-defg-hij/g, "https://zoom.us/j/1");
  expect(readCalendarInvite(zoom)?.meetingUrl).toBeNull();
});
