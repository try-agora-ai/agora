import { createHash, randomBytes } from "node:crypto";

/** The secret of an invite link: 32 random bytes. Only its hash is stored (ADR-0026). */
export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export const hashInviteToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/**
 * The web page that receives the invite. The token goes in the fragment, which the browser does not send to any
 * server: it stays out of access logs. The page sends it to the API in a request body.
 */
export const inviteLink = (webOrigin: string, token: string): string => `${webOrigin}/invite#token=${token}`;
