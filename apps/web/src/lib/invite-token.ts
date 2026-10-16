// The secret of an invite link arrives in the fragment (`/invite#token=…`), which the browser sends to no server
// (ADR-0026). It is kept in the browser until the invite is answered, because the login in between leaves the page,
// and the emailed sign-in link opens in another tab.
const KEY = "agora:invite-token";

/** Keeps the token of an invite link opened at `hash`, and reports whether there was one. */
export function keepInviteToken(hash: string): boolean {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  if (!token) return false;
  window.localStorage.setItem(KEY, token);
  return true;
}

export const readInviteToken = () => window.localStorage.getItem(KEY);

/** The invite was answered, or the person left it: the link is no longer needed. */
export const forgetInviteToken = () => window.localStorage.removeItem(KEY);
