import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether an `Authorization` header carries `Bearer <expected>`, compared in constant time: both sides hashed first,
 * so their lengths tell nothing either. For the internal routes of our own services (ADR-0140, ADR-0144).
 */
export function hasBearerToken(header: string | undefined, expected: string): boolean {
  const value = header ?? "";
  const given = value.startsWith("Bearer ") ? value.slice("Bearer ".length) : "";
  return timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());
}
