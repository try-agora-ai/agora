import { createHash, randomBytes } from "node:crypto";

/**
 * A UUID version 7 (RFC 9562): 48 bits of Unix time in milliseconds, then random bits. Ids sort by creation
 * time, so new rows stay together in the primary key index (ADR-0013). Node 24 has no built-in generator.
 */
export function uuidv7(now: Date): string {
  const bytes = randomBytes(16);
  let time = now.getTime();
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f); // version 7
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // variant 10
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A UUID version 8 (RFC 9562) made from `name` by SHA-256: the same name always gives the same id. For the
 * `event_id` of an event written by the system, so a retried step finds the event it already wrote (ADR-0010).
 */
export function nameBasedUuid(name: string): string {
  const bytes = createHash("sha256").update(name).digest().subarray(0, 16);
  bytes[6] = 0x80 | ((bytes[6] ?? 0) & 0x0f); // version 8
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f); // variant 10
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Whether `id` is in the space of `nameBasedUuid` (version 8): the ids the system derives for its own events, which
 * no person's event may take (ADR-0040).
 */
export const isNameBasedUuid = (id: string): boolean => id[14] === "8";
