import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils.ts";
import { Avatar } from "./avatar.tsx";

type Props = {
  name: string;
  email: string;
  /**
   * Missing access is someone who lacks a Collection the Room requires (#3, P1): the box turned off, with what they
   * lack and Request access; Requested is the same row once the Owners were emailed (P6).
   */
  state: "unchecked" | "checked" | "missing-access" | "requested";
  /** "Missing access · Sales playbook", in Missing access and Requested. */
  missing?: string;
  onToggle: () => void;
  onRequest?: () => void;
  /** The request is on its way: the button waits (docs/DESIGN.md, the button's State=Loading). */
  requesting?: boolean;
  disabled: boolean;
};

/**
 * agora-design-system, RoomSettingsStep (#419): a person of the workspace in Add people; the box, the avatar and the
 * texts are the checkbox's label. Who lacks a Collection reads "Missing access · …", with Request access under the
 * texts, which turns into Requested, turned off, once the Owners were emailed.
 */
export function CandidateRow({ name, email, state, missing, onToggle, onRequest, requesting, disabled }: Props) {
  const blocked = state === "missing-access" || state === "requested";
  const checked = state === "checked";
  return (
    <li className="flex w-full shrink-0 flex-col gap-1 rounded-md">
      <label
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3 rounded-md p-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
          blocked ? "cursor-default" : "cursor-pointer hover:bg-muted",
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
        <span className="shrink-0">
          <Avatar kind="person" name={name} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          <span className="truncate text-xs leading-normal text-muted-foreground">{email}</span>
          {blocked && missing && <span className="text-xs leading-normal text-muted-foreground">{missing}</span>}
        </span>
      </label>
      {blocked && (
        // Under the texts: the box (16), the avatar (32), the gaps (12 each) and the padding (8) before them.
        <span className="ml-20">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRequest}
            disabled={state === "requested" || requesting || disabled}
          >
            {requesting && <Spinner aria-hidden="true" />}
            {state === "requested" ? "Requested" : "Request access"}
          </Button>
        </span>
      )}
    </li>
  );
}
