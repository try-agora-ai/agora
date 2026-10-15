/**
 * The last Room the person opened in a workspace, so Work opens it again (founder's decision, #108). It lives in
 * this browser only: another browser starts at "Choose a Room". Only the public id is kept, never the content.
 */
const keyOf = (userId: string, workspaceId: string) => `agora:last-room:${workspaceId}:${userId}`;

export function readLastRoom(userId: string, workspaceId: string): string | null {
  try {
    return window.localStorage.getItem(keyOf(userId, workspaceId));
  } catch {
    // Storage blocked by the browser: Work behaves as on a first visit.
    return null;
  }
}

/** `false` when the browser refused to store it; the next visit then starts at "Choose a Room", which is still correct. */
export function rememberLastRoom(userId: string, workspaceId: string, roomId: string): boolean {
  try {
    window.localStorage.setItem(keyOf(userId, workspaceId), roomId);
    return true;
  } catch {
    return false;
  }
}
