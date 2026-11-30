import type { CollectionListResponse, DataSourceListResponse } from "@agora/contracts";
import { Folder } from "lucide-react";
import { Fragment, useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { connectionsOf, countOf } from "@/lib/collections.ts";
import { collectionMetadata, collectionRemovable } from "./collection-presentation.ts";
import { LibraryRow } from "./library-row.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  collection: CollectionListResponse["collections"][number];
  /** The workspace's data sources, which only an Owner reads; `null` before them or for a member. */
  dataSources: DataSourceListResponse["dataSources"] | null;
  onOpen: () => void;
  onEdit: () => void;
  onRemove: () => void;
};

/** The widths of Sources, Access and Used by, shared by the row and the heading of the list. */
export const COLLECTION_COLUMNS = "hidden shrink-0 grid-cols-[--spacing(19)_--spacing(35)_--spacing(31)] gap-4 sm:grid";

/** "4 people", or that only Owners have access, who always have it (#241); `null` when the API did not say. */
function accessText(people: number | null): string | null {
  if (people === null) return null;
  if (people === 0) return "Only Owners";
  return people === 1 ? "1 person" : `${people} people`;
}

/**
 * Who reads the Collection: the whole company for the Company, everyone for an open one and, for a restricted one, how
 * many people when the API says (#1409); a Collection from before ADR-0101 by its grants.
 */
function accessCell(collection: Props["collection"]): string {
  const people = collection.peopleWithAccess;
  if (collection.isCompany === true) return "Whole company";
  if (collection.audience === "open") return "Open to everyone";
  if (collection.audience === "restricted")
    return people !== null && people > 0 ? `Restricted · ${accessText(people)}` : "Restricted";
  return accessText(people) ?? (collection.canManage ? "" : "Shared with you");
}

/** "2 Rooms", or that no Room uses it (#241); `null` when the API did not say. */
function usedByText(rooms: number | null): string | null {
  if (rooms === null) return null;
  if (rooms === 0) return "Not used yet";
  return rooms === 1 ? "1 Room" : `${rooms} Rooms`;
}

/**
 * Prototype: Collections / CollectionCatalogItem (agora-design-system#8, #423, #425). The row opens the Collection;
 * Access and Used by come only to an Owner, as a member's count of Rooms would take ones they are not in (#285). The
 * menu with Edit and Remove shows only to who may manage the Collection.
 */
export function CollectionCatalogItem({ collection, dataSources, onOpen, onEdit, onRemove }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const cells = [
    ["Sources", countOf(collection.items)],
    ["Access", accessCell(collection)],
    ["Used by", usedByText(collection.roomCount) ?? ""],
  ] as const;
  return (
    <LibraryRow
      title={collection.name}
      description={
        collection.description || connectionsOf(collection.items, dataSources) || "Content from your Connections"
      }
      metadata={collectionMetadata(collection)}
      icon={
        <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Folder aria-hidden className="size-4.5" />
        </span>
      }
      onOpen={onOpen}
      columns={
        <span className={`${COLLECTION_COLUMNS} text-xs leading-5 text-muted-foreground`}>
          {/* #637: the spaces between the cells and after each label keep the words apart in the row's description;
          the grid and the start of a line do not lay them out. */}
          {cells.map(([label, text]) => (
            <Fragment key={label}>
              <span className="truncate">
                {text !== "" && <span className="sr-only">{label}:</span>} {text}
              </span>{" "}
            </Fragment>
          ))}
        </span>
      }
      actions={
        collection.canManage && (
          <RowMenu label={collection.name} open={menuOpen} onOpenChange={setMenuOpen} busy={false}>
            <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
            {collectionRemovable(collection) && (
              <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                Remove
              </DropdownMenuItem>
            )}
          </RowMenu>
        )
      }
    />
  );
}
