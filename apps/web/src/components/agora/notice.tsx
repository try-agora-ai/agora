import { CircleAlert, Eye } from "lucide-react";

type Props = {
  children: string;
  /** `error` by default. */
  variant?: "error" | "info";
  /** The accessible name of an `info` notice, which says what it is about. */
  label?: string;
};

/**
 * pen.dev: Feedback / Notice. Variant=Error: a failure that stays on screen until the next attempt, in the place it is
 * about. Variant=Info: a fact that stays, such as who can read the Room (#21), with the eye icon of the design.
 */
export function Notice({ children, variant = "error", label }: Props) {
  if (variant === "info") {
    return (
      <p
        role="note"
        aria-label={label}
        className="flex gap-2 rounded-md bg-accent p-3 text-[13px] leading-[1.5] text-foreground"
      >
        <Eye aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-foreground" />
        <span className="min-w-0 flex-1">{children}</span>
      </p>
    );
  }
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
