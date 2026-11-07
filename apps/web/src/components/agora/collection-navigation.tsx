import type { CollectionResponse } from "@agora/contracts";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { SidebarMenuAction, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar";
import { collectionPath } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { collectionSections } from "./collection-presentation.ts";
import { inPage } from "./item.tsx";

/** A Collection as the tree names it, with the audience that places it under Open to everyone or Restricted (#944). */
export type NavigationCollection = { id: string; name: string; audience?: CollectionResponse["audience"] };

type Props = {
  /** The Collections the person sees, as the API lists them; `null` before they are read or when reading failed. */
  collections: NavigationCollection[] | null;
  /** The Collection open, if any. */
  selectedId: string | null;
  onOpen: (collectionId: string) => void;
};

/**
 * Prototype: Library / CollectionNavigation (agora-design-system#8, #423, #425), the tree of Collections under the
 * Collections item of Library. It lists the Collections the API gives the person, never what is in them, in the
 * sections Open to everyone and Restricted (#944): a restricted Collection the person cannot read never reaches it.
 */
export function CollectionNavigation({ collections, selectedId, onOpen }: Props) {
  const [open, setOpen] = useState(true);
  const id = useId();
  if (collections === null || collections.length === 0) return null;
  return (
    <>
      <SidebarMenuAction
        aria-label={open ? "Collapse Collections" : "Expand Collections"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="top-2 right-2"
      >
        <ChevronRight aria-hidden className={cn("transition-transform", open && "rotate-90")} />
      </SidebarMenuAction>
      {open && (
        <SidebarMenuSub aria-label="Collections" className="mt-1 gap-3">
          {collectionSections(collections).map((section) => (
            <SidebarMenuSubItem key={section.key} className="flex flex-col gap-1">
              <span id={`${id}-${section.key}`} className="px-2 text-xs leading-5 text-sidebar-foreground/70">
                {section.label}
              </span>
              <ul aria-labelledby={`${id}-${section.key}`} className="flex flex-col gap-1">
                {section.collections.map((collection) => {
                  const active = collection.id === selectedId;
                  return (
                    <SidebarMenuSubItem key={collection.id}>
                      <SidebarMenuSubButton asChild size="sm" isActive={active} className="h-8 text-13">
                        <a
                          href={collectionPath(collection.id)}
                          // Collections stays the page of the sidebar; the Collection open is the current one of the tree.
                          aria-current={active ? "true" : undefined}
                          onClick={inPage(() => onOpen(collection.id))}
                        >
                          <span>{collection.name}</span>
                        </a>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  );
                })}
              </ul>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
    </>
  );
}
