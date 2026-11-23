// #1231: the text a person is writing in a Room or direct message, kept in this browser per person, workspace and
// Room, so opening another Room or reloading the page does not lose it. Only the text: files and the mentions picked
// from the list are not kept (a name written whole becomes a mention again on sending). A browser that refuses storage
// keeps nothing, and the composer works as before.
const PREFIX = "agora:composer-draft:";
// Written on signing out, so a tab left open drops what it had not kept yet (the `storage` event reaches other tabs).
const FORGOTTEN = "agora:composer-drafts-forgotten";

/** Where the draft of `roomId` is kept, for this person in this workspace. */
export const composerDraftKey = (userId: string, workspaceId: string, roomId: string) =>
  `${PREFIX}${userId}:${workspaceId}:${roomId}`;

export function readComposerDraft(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/**
 * An empty draft is forgotten, as after a message is sent. Answers whether it was kept: storage refused or full
 * keeps nothing, and the draft lives only while the Room is open.
 */
export function keepComposerDraft(key: string, text: string): boolean {
  try {
    if (text === "") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, text);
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

/** Signing out: no draft of anyone stays in this browser. Answers false where storage is refused (nothing was kept). */
export function forgetComposerDrafts(): boolean {
  try {
    const storage = window.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
    storage.setItem(FORGOTTEN, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/** Calls `then` when another tab of this browser signs out and forgets every draft. */
export function onComposerDraftsForgotten(then: () => void): () => void {
  const listen = (event: StorageEvent) => {
    if (event.key === FORGOTTEN) then();
  };
  window.addEventListener("storage", listen);
  return () => window.removeEventListener("storage", listen);
}
