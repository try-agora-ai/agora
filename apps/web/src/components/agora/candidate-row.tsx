import { Check, Lock, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";

type Props = {
  name: string;
  email: string;
  /**
   * pen.dev: State=Unchecked|Checked|Missing access|Requested. Missing access is someone who lacks a Collection the
   * Room requires (#3, P1): dimmed, the box turned off, with what they lack and Request access; Requested is the same
   * row once the Owners were emailed (P6).
   */
  state: "unchecked" | "checked" | "missing-access" | "requested";
  /** "No access to Sales playbook", in Missing access and Requested. */
  missing?: string;
  onToggle: () => void;
  onRequest?: () => void;
  /** The request is on its way: the button waits (docs/DESIGN.md, the button's State=Loading). */
  requesting?: boolean;
  disabled: boolean;
};

/**
 * pen.dev: Room / Candidate row (design/299-room-access, `design/spike-pen/lib/room.mjs`). A person of the workspace
 * in Add people; the box, the avatar and the texts are the checkbox's label, and Request access sits beside it.
 */
export function CandidateRow({ name, email, state, missing, onToggle, onRequest, requesting, disabled }: Props) {
  const blocked = state === "missing-access" || state === "requested";
  const checked = state === "checked";
  return (
    <li className="flex w-full shrink-0 items-center gap-3 rounded-md">
      <label
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3 rounded-md p-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
          // The row's gap is all that separates the texts from what sits beside them (pen.dev: padding 8, gap 12).
          blocked ? "cursor-default pr-0" : "cursor-pointer hover:bg-muted",
        )}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={blocked || disabled}
          onChange={onToggle}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-sm",
            checked && "bg-primary text-primary-foreground",
            state === "unchecked" && "border border-input bg-background",
            blocked && "border border-input bg-muted opacity-50",
          )}
        >
          {checked && <Check className="size-3" />}
        </span>
        <span className={cn("shrink-0", blocked && "opacity-50")}>
          <Avatar kind="person" name={name} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn("truncate text-sm leading-normal font-medium", blocked && "opacity-50")}>{name}</span>
          <span className={cn("truncate text-xs leading-normal text-muted-foreground", blocked && "opacity-50")}>
            {email}
          </span>
          {blocked && missing && (
            <span className="flex items-center gap-1 text-xs leading-normal text-muted-foreground">
              <Lock aria-hidden className="size-3 shrink-0" />
              {missing}
            </span>
          )}
        </span>
      </label>
      {state === "missing-access" && (
        <Button
          type="button"
          variant="outline"
          onClick={onRequest}
          disabled={requesting || disabled}
          className="mr-2 shrink-0"
        >
          {requesting && <Spinner aria-hidden="true" />}
          Request access
        </Button>
      )}
      {state === "requested" && (
        <span className="mr-2 flex shrink-0 items-center gap-1 text-xs leading-normal font-medium text-muted-foreground">
          <MailCheck aria-hidden className="size-3.5" />
          Requested
        </span>
      )}
    </li>
  );
}
