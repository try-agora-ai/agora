import { CircleAlert, Info, type LucideIcon } from "lucide-react";

type Props = {
  /** Error: a failure that stays until the next attempt. Info: context for what the person is about to do. */
  variant?: "error" | "info";
  children: string;
  /** The accessible name of an `info` notice that stays on screen, saying what it is about. */
  label?: string;
  /** The icon in place of the variant's own, as a screen draws it (the eye of who can read the Room, #21). */
  icon?: LucideIcon;
};

/** pen.dev: Feedback / Notice (Variant=Info|Error), in the place it is about. */
export function Notice({ variant = "error", children, label, icon }: Props) {
  if (variant === "error") {
    const Icon = icon ?? CircleAlert;
    return (
      <p
        role="alert"
        className="flex gap-2 rounded-md border border-destructive p-3 text-[13px] leading-[1.5] text-destructive"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1">{children}</span>
      </p>
    );
  }
  const Icon = icon ?? Info;
  return (
    <p
      role="note"
      aria-label={label}
      className="flex gap-2 rounded-md bg-accent p-3 text-[13px] leading-[1.5] text-foreground"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-foreground" />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}
