import { type ComponentType, lazy, useState } from "react";

/**
 * Set, for one chunk, while the page reloads because that chunk could not download, so a chunk that is really gone is
 * not a loop. One per chunk: another area that loads says nothing of this one.
 */
export const reloadedFor = (chunk: string) => `agora.reloaded-for-chunk.${chunk}`;

/**
 * #457: a screen in a chunk of its own. Once the chunk is in (`preload`, or a first render), the screen renders at once,
 * as a static import does; only a render before that suspends, and the nearest `Suspense` shows its fallback.
 */
export function lazyArea<P extends object>(
  chunk: string,
  load: () => Promise<ComponentType<P>>,
  /** Loads the page again; only tests pass it. */
  reload = () => window.location.reload(),
) {
  let loaded: ComponentType<P> | null = null;
  const preload = () =>
    load().then(
      (area) => {
        loaded = area;
        window.sessionStorage.removeItem(reloadedFor(chunk));
        return area;
      },
      (error: unknown) => {
        // A deploy replaced the chunks the open page knows: it reloads once, for the new ones.
        if (window.sessionStorage.getItem(reloadedFor(chunk)) !== null) throw error;
        window.sessionStorage.setItem(reloadedFor(chunk), "1");
        reload();
        return new Promise<never>(() => undefined);
      },
    );
  const Suspending = lazy(() => preload().then((area) => ({ default: area })));
  function Area(props: P) {
    // The same component for the life of each instance: switching would remount the screen and lose its state.
    const [Shown] = useState<ComponentType<P>>(() => loaded ?? Suspending);
    return <Shown {...props} />;
  }
  return { Area, preload, loaded: () => loaded !== null };
}
