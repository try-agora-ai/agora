import { cn } from "@/lib/utils.ts";

/** #651: the hint of a keyboard shortcut beside what it does, as the Dust shows it in its sidebar. Decorative: the
 * control it is beside carries `aria-keyshortcuts`. */
export function Shortcut({ keys, className }: { keys: string; className?: string }) {
  return (
    <kbd
      aria-hidden
      className={cn(
        "rounded border border-sidebar-border px-1 font-sans text-11 leading-4 text-sidebar-foreground/64",
        className,
      )}
    >
      {keys}
    </kbd>
  );
}

/** How the search's shortcut reads on this keyboard: ⌘K on a Mac, Ctrl K elsewhere. */
export const searchKeys = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
