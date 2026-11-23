// #1231: the text a person is writing in a Room or direct message, kept in this browser per person, workspace and
// Room, so opening another Room or reloading the page does not lose it. Only the text: files and the mentions picked
// from the list are not kept (a name written whole becomes a mention again on sending). A browser that refuses storage
// keeps nothing, and the composer works as before.
const PREFIX = "agora:composer-draft:";
// When this browser last signed out, written before the drafts are forgotten. A tab opened before that moment keeps
// nothing more, with no need to hear of the sign-out first. Reading the mark and writing are two steps, so a write
// looks at the mark again after it lands and takes itself back: a write that lands before the clean-up goes with it,
// and one that lands after it finds the mark, which was written before the clean-up.
const FORGOTTEN = "agora:composer-drafts-forgotten";

const signedOutSince = (storage: Storage, openedAt: number) => Number(storage.getItem(FORGOTTEN) ?? 0) >= openedAt;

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
 * Keeps `text` for a composer opened at `openedAt`, unless the browser signed out since then. An empty draft is
 * forgotten, as after a message is sent. Answers whether it was kept: storage refused or full keeps nothing, and the
 * draft lives only while the Room is open.
 */
export function keepComposerDraft(key: string, text: string, openedAt: number): boolean {
  try {
    const storage = window.localStorage;
    if (signedOutSince(storage, openedAt)) return false;
    if (text === "") storage.removeItem(key);
    else storage.setItem(key, text);
    if (!signedOutSince(storage, openedAt)) return true;
    storage.removeItem(key);
    return false;
  } catch {
    return false;
  }
}

/** A message refused after its Room was closed goes back ahead of what was written since, neither lost. */
export function giveBackToComposerDraft(key: string, text: string, openedAt: number) {
  const written = readComposerDraft(key);
  keepComposerDraft(key, written === "" ? text : `${text}\n\n${written}`, openedAt);
}

/** Signing out: no draft of anyone stays in this browser. Answers false where storage is refused (nothing was kept). */
export function forgetComposerDrafts(): boolean {
  try {
    const storage = window.localStorage;
    // The mark first: from here on no tab keeps a draft, so none comes back after the clean-up below. A storage too
    // full for the mark still loses the drafts; with the room they leave the mark goes in, and the clean-up runs once
    // more for what another tab kept in that room before the mark landed.
    if (mark(storage)) {
      forgetAll(storage);
      return true;
    }
    forgetAll(storage);
    const marked = mark(storage);
    forgetAll(storage);
    return marked;
  } catch {
    return false;
  }
}

function forgetAll(storage: Storage) {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) if (key?.startsWith(PREFIX)) storage.removeItem(key);
}

function mark(storage: Storage): boolean {
  try {
    storage.setItem(FORGOTTEN, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
