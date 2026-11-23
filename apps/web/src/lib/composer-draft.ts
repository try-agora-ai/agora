// #1231: the text a person is writing in a Room or direct message, kept in this browser per person, workspace and
// Room, so opening another Room or reloading the page does not lose it. Only the text: files and the mentions picked
// from the list are not kept (a name written whole becomes a mention again on sending). A browser that refuses storage
// keeps nothing, and the composer works as before.
const PREFIX = "agora:composer-draft:";
// The drafts' epoch: started when the API confirms a session, and removed on signing out, which never needs room in a
// full storage. A composer keeps a draft only while the epoch is the one it opened with, so every tab opened before a
// sign-out stops keeping at once, with no need to hear of it first, and a Room opened after it keeps nothing until
// the next sign-in. Checking and writing are two steps, so a write checks again after it lands and takes itself
// back: a write that lands before the clean-up goes with it, and one that lands after it finds the epoch gone.
const EPOCH = "agora:composer-drafts-epoch";

/** Where the draft of `roomId` is kept, for this person in this workspace. */
export const composerDraftKey = (userId: string, workspaceId: string, roomId: string) =>
  `${PREFIX}${userId}:${workspaceId}:${roomId}`;

/** The API confirmed a session: drafts may be kept, in the epoch there is or a new one. */
export function startComposerDrafts(): boolean {
  try {
    const storage = window.localStorage;
    if (storage.getItem(EPOCH) === null) storage.setItem(EPOCH, crypto.randomUUID());
    return true;
  } catch {
    return false;
  }
}

/** The epoch a composer opening now keeps its drafts in; null after a sign-out, or where none can be kept. */
export function openComposerDrafts(): string | null {
  try {
    return window.localStorage.getItem(EPOCH);
  } catch {
    return null;
  }
}

export function readComposerDraft(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/**
 * Keeps `text` while the drafts are still in `epoch`, the one the composer opened with. An empty draft is forgotten,
 * as after a message is sent. Answers whether it was kept: storage refused or full keeps nothing, and the draft lives
 * only while the Room is open.
 */
export function keepComposerDraft(key: string, text: string, epoch: string | null): boolean {
  try {
    const storage = window.localStorage;
    if (epoch === null || storage.getItem(EPOCH) !== epoch) return false;
    if (text === "") storage.removeItem(key);
    else storage.setItem(key, text);
    if (storage.getItem(EPOCH) === epoch) return true;
    storage.removeItem(key);
    return false;
  } catch {
    return false;
  }
}

/** A message refused after its Room was closed goes back ahead of what was written since, neither lost. */
export function giveBackToComposerDraft(key: string, text: string, epoch: string | null) {
  const written = readComposerDraft(key);
  keepComposerDraft(key, written === "" ? text : `${text}\n\n${written}`, epoch);
}

/** Signing out: no draft of anyone stays in this browser. Answers false where storage is refused (nothing was kept). */
export function forgetComposerDrafts(): boolean {
  try {
    const storage = window.localStorage;
    // The epoch first: from here on no tab keeps a draft, so none comes back after the clean-up below.
    storage.removeItem(EPOCH);
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
