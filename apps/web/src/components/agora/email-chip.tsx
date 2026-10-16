import { CircleAlert, RefreshCw, X } from "lucide-react";
import { cn } from "@/lib/utils.ts";

const LOOK = {
  default: "bg-muted text-foreground border border-border",
  error: "border border-destructive text-destructive",
  resend: "bg-accent text-accent-foreground",
};

type Props = {
  email: string;
  /** Error: it will not be sent. Resend: it has a pending invite, which goes again with a new link. */
  state: keyof typeof LOOK;
  /** Off while the invites are on their way. */
  disabled: boolean;
  onRemove: () => void;
};

/** pen.dev: Controls / Email chip (State=Default|Error|Resend), one address typed in "Invite people". */
export function EmailChip({ email, state, disabled, onRemove }: Props) {
  const Icon = state === "error" ? CircleAlert : state === "resend" ? RefreshCw : null;
  return (
    <li className={cn("flex h-7 items-center gap-1.5 rounded-sm px-2 text-[13px]", LOOK[state])}>
      {Icon && <Icon aria-hidden className="size-3.5" />}
      {email}
      <button
        type="button"
        aria-label={`Remove ${email}`}
        disabled={disabled}
        onClick={onRemove}
        className="rounded-sm disabled:opacity-50"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </li>
  );
}
