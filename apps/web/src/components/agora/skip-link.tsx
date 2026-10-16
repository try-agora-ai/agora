import type { MouseEvent } from "react";

type Props = {
  /** The id of the element that takes the focus; it needs `tabIndex={-1}` to be focusable. */
  targetId: string;
  children: string;
};

/**
 * #179: the first stop of the Tab order, hidden until it has the focus, so a keyboard or screen reader skips the
 * sidebar. `Navigation / Skip link` in the pen.dev library (design/179-skip-link/), a proposal pending the founder.
 */
export function SkipLink({ targetId, children }: Props) {
  function skip(event: MouseEvent<HTMLAnchorElement>) {
    // Moving the focus by hand: following the fragment would change the address and, in some browsers, not the focus.
    event.preventDefault();
    document.getElementById(targetId)?.focus();
  }

  return (
    <a
      href={`#${targetId}`}
      onClick={skip}
      className="fixed top-3 left-3 z-50 rounded-lg border border-border bg-background px-3 py-2 text-[13px] font-medium text-foreground outline-none not-focus:sr-only focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
    </a>
  );
}
