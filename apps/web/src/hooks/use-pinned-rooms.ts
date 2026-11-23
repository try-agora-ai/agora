import { useCallback, useEffect, useMemo, useState } from "react";

/** #1234: what a sidebar list needs to offer "Pin to top" and "Unpin" on its rows and leave the pinned ones out. */
export type Pins = {
  has: (id: string) => boolean;
  pin: (id: string) => void;
  unpin: (id: string) => void;
};

const keyOf = (workspaceId: string, userId: string) => `agora:sidebar-pinned:${workspaceId}:${userId}`;

function read(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // A blocked browser store: the sidebar goes on without pins.
    return null;
  }
}

/**
 * #1234: the Rooms and direct messages the person pinned to the top of Work's sidebar, in the order they were pinned.
 * Kept in this browser only, per workspace and person, as the collapsed Knowledge group is; ids the lists no longer
 * carry (archived, left, no longer seen) are skipped by whoever draws them, not dropped, so a Room unarchived later
 * comes back pinned. `null` when the browser store is blocked: no pins and no pin action.
 */
export function usePinnedRooms(workspaceId: string, userId: string): { ids: readonly string[]; pins: Pins } | null {
  const key = keyOf(workspaceId, userId);
  const [state, setState] = useState(() => ({ key, ids: read(key) }));
  // Another workspace or person in the same tab reads its own pins.
  const ids = state.key === key ? state.ids : read(key);
  if (state.key !== key) setState({ key, ids });

  // Another tab of the same person pinned or unpinned: this one shows it too.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === key) setState({ key, ids: read(key) });
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [key]);

  const save = useCallback(
    (change: (ids: string[]) => string[]) =>
      setState((current) => {
        if (current.ids === null) return current;
        // From what is stored now, not what this tab read: another tab may have pinned since, and its pin must stay.
        const next = change(read(current.key) ?? current.ids);
        try {
          localStorage.setItem(current.key, JSON.stringify(next));
          return { key: current.key, ids: next };
        } catch {
          // A store that refuses the write (full, or blocked after the read): the pins stay as stored, so the sidebar
          // never shows a pin that a reload would drop.
          return current;
        }
      }),
    [],
  );

  const pins = useMemo<Pins | null>(() => {
    if (ids === null) return null;
    const pinned = new Set(ids);
    return {
      has: (id) => pinned.has(id),
      pin: (id) => save((current) => (current.includes(id) ? current : [...current, id])),
      unpin: (id) => save((current) => current.filter((each) => each !== id)),
    };
  }, [ids, save]);

  return ids === null || pins === null ? null : { ids, pins };
}
