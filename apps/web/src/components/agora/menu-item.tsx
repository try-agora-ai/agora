import type { LucideIcon } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

type Props = {
  icon: LucideIcon;
  label: string;
  /** Variant=Destructive: the action takes something away (remove, revoke). */
  destructive?: boolean;
  /** State=Disabled: the item stays in the menu, turned off, and says why. */
  unavailable?: string;
  onSelect: () => void;
};

/** pen.dev: Overlay / Menu item (Variant=Default|Destructive, State=Default|Disabled), one action of a row's menu. */
export function MenuItem({ icon: Icon, label, destructive = false, unavailable, onSelect }: Props) {
  return (
    <DropdownMenuItem
      variant={destructive && unavailable === undefined ? "destructive" : "default"}
      disabled={unavailable !== undefined}
      onSelect={onSelect}
      // A turned-off item still reads: it says why, in the menu itself (#123, "Last Owner").
      className="items-start gap-2 p-2 data-disabled:text-muted-foreground data-disabled:opacity-100"
    >
      <Icon aria-hidden className="mt-0.5" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] leading-5 font-medium">{label}</span>
        {unavailable !== undefined && (
          <span className="text-xs leading-[18px] text-muted-foreground">{unavailable}</span>
        )}
      </span>
    </DropdownMenuItem>
  );
}
