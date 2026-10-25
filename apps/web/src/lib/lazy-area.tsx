import { type ComponentType, lazy, useState } from "react";

/** Set while the page reloads for a chunk it could not download, so a chunk that is really gone is not a loop. */
const RELOADED_FOR_CHUNK = "agora.reloaded-for-chunk";

/**
 * #457: a screen in a chunk of its own. Once the chunk is in (`preload`, or a first render), the screen renders at once,
 * as a static import does; only a render before that suspends, and the nearest `Suspense` shows its fallback.
 */
export function lazyArea<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  const preload = () =>
    load().then(
      (area) => {
        loaded = area;
        window.sessionStorage.removeItem(RELOADED_FOR_CHUNK);
        return area;
      },
      (error: unknown) => {
        // A deploy replaced the chunks the open page knows: it reloads once, for the new ones.
        if (window.sessionStorage.getItem(RELOADED_FOR_CHUNK) !== null) throw error;
        window.sessionStorage.setItem(RELOADED_FOR_CHUNK, "1");
        window.location.reload();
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
