// #1043 (F8): sends a calendar invite to the local API as the email worker of the invite domain would, signed with
// CALENDAR_INVITE_SECRET, to try the agenda without email routing:
//   node scripts/calls-invite.mjs <agent address> <meet link> <minutes from now> <organizer email> [cancel]
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const env = Object.fromEntries(
  readFileSync(envFile, "utf8")
    .split("\n")
    .filter((line) => /^[A-Z0-9_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
);
const [to, meetingUrl, minutes, organizer, cancel] = process.argv.slice(2);
if (!to || !meetingUrl || !minutes || !organizer) {
  console.error(
    "usage: node scripts/calls-invite.mjs <agent address> <meet link> <minutes from now> <organizer email> [cancel]",
  );
  process.exit(1);
}
const stamp = (date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
const start = new Date(Date.now() + Number(minutes) * 60_000);
const uid = process.env.INVITE_UID ?? `${randomUUID()}@agora.local`;
const ics = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  `METHOD:${cancel === "cancel" ? "CANCEL" : "REQUEST"}`,
  "BEGIN:VEVENT",
  `UID:${uid}`,
  `DTSTART:${stamp(start)}`,
  `DTEND:${stamp(new Date(start.getTime() + 30 * 60_000))}`,
  `ORGANIZER:mailto:${organizer}`,
  `ATTENDEE:mailto:${to}`,
  `SEQUENCE:${process.env.INVITE_SEQUENCE ?? "0"}`,
  "SUMMARY:Agora call test",
  `X-GOOGLE-CONFERENCE:${meetingUrl}`,
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");
const body = JSON.stringify({ to: [to], from: organizer, ics });
const timestamp = String(Date.now());
const signature = createHmac("sha256", env.CALENDAR_INVITE_SECRET ?? "")
  .update(`${timestamp}.${body}`)
  .digest("hex");
const response = await fetch(`http://localhost:${env.PORT || "3000"}/internal/calendar/invites`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-agora-timestamp": timestamp, "x-agora-signature": signature },
  body,
});
console.log(response.status, await response.text(), `uid=${uid}`);
