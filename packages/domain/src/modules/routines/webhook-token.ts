import { createHash, randomBytes } from "node:crypto";

/** ADR-0117: the token is a secret of 256 bits; the database keeps only its SHA-256, so a read of it calls no webhook. */
export const hashWebhookToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function newWebhookToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashWebhookToken(token) };
}

/**
 * ADR-0117: the `eventId` of a firing's request, the same for every retry of one firing. The request is a person's
 * message, so it is not a version 8 id, which `appendEvent` keeps for the system's own events (ADR-0040): it is a
 * version 4 made from the Routine and the firing's key, which no one can guess without both.
 */
export function firingEventId(routineId: string, dedupeKey: string): string {
  const bytes = createHash("sha256").update(`routine:${routineId}:${dedupeKey}`).digest().subarray(0, 16);
  bytes[6] = 0x40 | ((bytes[6] ?? 0) & 0x0f); // version 4
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // variant 10
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
