// #1231: the text a person is writing in a Room or direct message, kept in this tab per person, workspace and Room, so
// opening another Room or reloading the page does not lose it. Only the text: files and the mentions picked from the
// list are not kept (a name written whole becomes a mention again on sending). A browser that refuses storage keeps
// nothing, and the composer works as before.
// Orchestrator's decision (2026-11-23, open to the founder): sessionStorage, which is the tab's own, so no tab can
// keep or bring back another's draft, and each forgets its own when its session ends. The cost: a draft does not show
// in another tab, and closing the tab drops it.
const PREFIX = "agora:composer-draft:";
// The tab's session ended: what is still being sent and comes back refused (the send queue outlives the Room) is not
// kept for whoever signs in next. In memory, as the tab's own; the next session the API confirms ends it.
let sessionEnded = false;

/** Where the draft of `roomId` is kept, for this person in this workspace. */
export const composerDraftKey = (userId: string, workspaceId: string, roomId: string) =>
  `${PREFIX}${userId}:${workspaceId}:${roomId}`;

export function readComposerDraft(key: string): string {
  try {
    return window.sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/**
 * An empty draft is forgotten, as after a message is sent. Answers whether it was kept: storage refused or full keeps
 * nothing, and the draft lives only while the Room is open.
 */
export function keepComposerDraft(key: string, text: string): boolean {
  if (sessionEnded) return false;
  try {
    if (text === "") window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/** A message refused after its Room was closed goes back ahead of what was written since, neither lost. */
export function giveBackToComposerDraft(key: string, text: string) {
  const written = readComposerDraft(key);
  keepComposerDraft(key, written === "" ? text : `${text}\n\n${written}`);
}

/** The API confirmed a session in this tab: its composers keep drafts again. */
export function resumeComposerDrafts() {
  sessionEnded = false;
}

/** The session ended in this tab: none of its drafts stay. Answers false where storage is refused (nothing was kept). */
export function forgetComposerDrafts(): boolean {
  sessionEnded = true;
  try {
    const storage = window.sessionStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
