import { type Dispatch, type SetStateAction, useEffect, useState } from "react";

/** The workspace whose lists are kept; `null` while no one is signed in to one. */
let scope: string | null = null;
const forgetters = new Set<() => void>();

/**
 * #476: the lists are kept for the workspace open; another workspace, or no one signed in, forgets them all. Called
 * by `App` as it renders the person's workspace, or no workspace at all.
 */
export function keepListsOf(workspaceId: string | null) {
  if (workspaceId === scope) return;
  scope = workspaceId;
  for (const forget of forgetters) forget();
}

/** #476: where one list of an area keeps its last answer, in memory, for the workspace open. */
export function listMemory<T>() {
  let kept: T | null = null;
  forgetters.add(() => {
    kept = null;
  });
  return {
    recall: () => kept,
    keep: (value: T) => {
      if (scope !== null) kept = value;
    },
  };
}

type ListMemory<T> = ReturnType<typeof listMemory<T>>;

/**
 * #476: a list's state that starts from what the area showed last, at once, while it reads the list again behind it;
 * every change it shows is kept for the next visit.
 */
export function useRemembered<T>(memory: ListMemory<T>): [T | null, Dispatch<SetStateAction<T | null>>] {
  const [value, setValue] = useState<T | null>(memory.recall);
  useEffect(() => {
    if (value !== null) memory.keep(value);
  }, [memory, value]);
  return [value, setValue];
}
