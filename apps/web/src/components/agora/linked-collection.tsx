import { XIcon } from "lucide-react";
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
 * agora-design-system, RoomSettings (#419): a Collection of the Room in Room settings, its name, where its items come
 * from and who added it and, for who may, the "x" that removes it from the Room (#635).
 */
export function LinkedCollection({ name, origin, addedBy, view, onRemove }: Props) {
  return (
    <li aria-label={name} className="flex items-center gap-3 rounded-md py-2">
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
          aria-label={`Remove ${name} from Room`}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          <XIcon className="size-[18px]" />
        </Button>
      )}
    </li>
  );
}
