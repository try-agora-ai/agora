import { Layers, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  name: string;
  /** #285: where its items come from, "Notion, Google Drive and Files"; empty when none says. */
  origin: string;
  /** Who added it to the Room, by the name the Room knows. */
  addedBy: string;
  /** pen.dev: View=Admin|Member. Only an admin has the "x" that removes it. */
  view: "admin" | "member";
  onRemove?: () => void;
};

/**
 * pen.dev: Room / Linked collection (View=Admin|Member, design/242-room-collections). A Collection in the Collections
 * panel: its name, where its items come from and who added it and, for an admin, the "x" that removes it from the Room.
 */
export function LinkedCollection({ name, origin, addedBy, view, onRemove }: Props) {
  return (
    <li aria-label={name} className="flex items-start gap-3 rounded-md px-2 py-2">
      <span
        aria-hidden
        className="mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
      >
        <Layers className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium">{name}</span>
        <span className="text-xs leading-normal text-muted-foreground">
          {[origin, `Added by ${addedBy}`].filter(Boolean).join(" · ")}
        </span>
      </span>
      {view === "admin" && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <XIcon className="size-[18px]" />
        </Button>
      )}
    </li>
  );
}
