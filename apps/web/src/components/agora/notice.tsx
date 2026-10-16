import { CircleAlert } from "lucide-react";

/**
 * pen.dev: Feedback / Notice (Variant=Error). A failure that stays on screen until the next attempt, in the place it
 * is about. Variant=Info has no use in the web yet.
 */
export function Notice({ children }: { children: string }) {
  return (
    <p
      role="alert"
      className="flex gap-2 rounded-md border border-destructive p-3 text-[13px] leading-[1.5] text-destructive"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}
