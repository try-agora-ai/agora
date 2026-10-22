import { Hash, Layers, Pencil, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils.ts";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  name: string;
  /** Where it comes from and how much: "From Notion and Google Drive · 5 items". */
  meta: string;
  onOpen: () => void;
} & (
  | {
      /** pen.dev: View=Owner, with who has access and the row menu. */
      view: "owner";
      /** "4 people have access", "Only Owners have access"; `null` when the API did not say. */
      access: string | null;
      /** "In 2 Rooms", "Not in any Room"; `null` when the API did not say. */
      rooms: string | null;
      onEdit: () => void;
      onRemove: () => void;
    }
  | {
      /** pen.dev: View=Member, without the menu. */
      view: "member";
    }
);

/** The tile of a Collection, in its row and at the top of its page. */
export function CollectionTile() {
  return (
    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
      <Layers className="size-5 text-muted-foreground" />
    </span>
  );
}

/**
 * pen.dev: Collections / Collection row (View=Owner|Member), design/241-library-collections. One Collection of
 * Library → Collections; the name opens its page.
 */
export function CollectionRow(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <li
      aria-label={props.name}
      className={cn("flex h-18 items-center gap-4 rounded-md px-4 hover:bg-muted/50", open && "bg-muted")}
    >
      <CollectionTile />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button
          type="button"
          onClick={props.onOpen}
          className="w-fit truncate text-left text-sm leading-normal font-semibold hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {props.name}
        </button>
        <span className="truncate text-13 leading-normal text-muted-foreground">{props.meta}</span>
      </span>
      {props.view === "owner" && (
        <>
          <span className="flex w-60 shrink-0 items-center gap-2 text-13 leading-normal text-muted-foreground">
            <Users aria-hidden className="size-4" />
            {props.access ?? ""}
          </span>
          <span className="flex w-40 shrink-0 items-center gap-2 text-13 leading-normal text-muted-foreground">
            <Hash aria-hidden className="size-4" />
            {props.rooms ?? ""}
          </span>
          <RowMenu label={props.name} open={open} onOpenChange={setOpen} busy={false}>
            <DropdownMenuItem onSelect={props.onEdit} className="gap-2 p-2">
              <Pencil aria-hidden />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={props.onRemove} className="gap-2 p-2">
              <Trash2 aria-hidden />
              Remove
            </DropdownMenuItem>
          </RowMenu>
        </>
      )}
    </li>
  );
}
