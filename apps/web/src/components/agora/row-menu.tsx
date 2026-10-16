import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type Props = {
  /** Who or what the row is: the button reads "Actions for <label>". */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A change of this row is on its way: the menu waits for it. */
  busy: boolean;
  /** The Overlay / Menu item list. */
  children: ReactNode;
};

/** The "…" at the end of a People row and the menu it opens (pen.dev: the menus of `members.pen`). */
export function RowMenu({ label, open, onOpenChange, busy, children }: Props) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${label}`}
          disabled={busy}
          className="text-muted-foreground aria-expanded:bg-secondary"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-70">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
