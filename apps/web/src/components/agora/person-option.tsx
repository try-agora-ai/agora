import { Check } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { Avatar, type PersonPhoto } from "./avatar.tsx";

type Props = {
  name: string;
  /** The line under the name: the address, or what restricting a Collection does to the person (ADR-0104). */
  email: string;
  /** pen.dev: State=Unchecked|Checked|Has access. Has access is someone who already has it: checked and dimmed. */
  state: "unchecked" | "checked" | "has-access";
  onToggle: () => void;
  disabled: boolean;
  /** ADR-0137 (#1203): the person's provider photo; the initials without one. */
  photo?: PersonPhoto | undefined;
};

/**
 * pen.dev: Collections / Person option (State=Unchecked|Checked|Has access), design/241-library-collections. A person
 * of the workspace in Give access; the whole row is the checkbox's label.
 */
export function PersonOption({ name, email, state, onToggle, disabled, photo }: Props) {
  const hasAccess = state === "has-access";
  const checked = state === "checked" || hasAccess;
  return (
    <label
      className={cn(
        "flex h-13 w-full shrink-0 items-center gap-3 rounded-md px-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        hasAccess ? "cursor-default" : "cursor-pointer hover:bg-muted",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={hasAccess || disabled}
        onChange={onToggle}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-sm",
          checked ? "bg-primary text-primary-foreground" : "border border-input bg-background",
          hasAccess && "opacity-50",
        )}
      >
        {checked && <Check className="size-3" />}
      </span>
      <span className={cn("flex min-w-0 flex-1 items-center gap-3", hasAccess && "opacity-50")}>
        <Avatar kind="person" name={name} photo={photo} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          <span className="truncate text-13 leading-normal text-muted-foreground">{email}</span>
        </span>
      </span>
      {hasAccess && <span className="shrink-0 text-xs leading-normal text-muted-foreground">Has access</span>}
    </label>
  );
}
