import { Check, Layers } from "lucide-react";
import { cn } from "@/lib/utils.ts";

type Props = {
  name: string;
  /** #285: "From Notion and Files · 3 items"; empty when nothing says. */
  meta: string;
  /** pen.dev: State=Unchecked|Checked|Linked. Linked is a Collection the Room already uses: checked and dimmed. */
  state: "unchecked" | "checked" | "linked";
  onToggle: () => void;
  disabled: boolean;
};

/**
 * pen.dev: Room / Collection option (State=Unchecked|Checked|Linked, design/242-room-collections). A Collection in
 * "Add Collections"; the whole row is the checkbox's label.
 */
export function CollectionOption({ name, meta, state, onToggle, disabled }: Props) {
  const linked = state === "linked";
  const checked = state !== "unchecked";
  return (
    <label
      className={cn(
        "flex min-h-14 w-full shrink-0 items-center gap-3 rounded-md px-2 py-2 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        linked ? "cursor-default" : "cursor-pointer hover:bg-muted",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={linked || disabled}
        onChange={onToggle}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full",
          checked ? "bg-primary text-primary-foreground" : "border border-input bg-background",
          linked && "opacity-50",
        )}
      >
        {checked && <Check className="size-3" />}
      </span>
      <span className={cn("flex min-w-0 flex-1 items-center gap-3", linked && "opacity-50")}>
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
        >
          <Layers className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          {meta !== "" && <span className="text-xs leading-normal text-muted-foreground">{meta}</span>}
        </span>
      </span>
      {linked && <span className="shrink-0 text-xs leading-normal text-muted-foreground">In this Room</span>}
    </label>
  );
}
