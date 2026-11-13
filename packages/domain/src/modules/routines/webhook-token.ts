import { createHash, randomBytes } from "node:crypto";

/** ADR-0117: the token is a secret of 256 bits; the database keeps only its SHA-256, so a read of it calls no webhook. */
export const hashWebhookToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function newWebhookToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashWebhookToken(token) };
}
