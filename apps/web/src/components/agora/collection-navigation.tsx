import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { SidebarMenuAction, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar";
import { collectionPath } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { inPage } from "./item.tsx";

type Props = {
  /** The Collections the person sees, as the API lists them; `null` before they are read or when reading failed. */
  collections: Array<{ id: string; name: string }> | null;
  /** The Collection open, if any. */
  selectedId: string | null;
  onOpen: (collectionId: string) => void;
};

/**
 * Prototype: Library / CollectionNavigation (agora-design-system#8, #423, #425), the tree of Collections under the
 * Collections item of Library. It lists the Collections the API gives the person, never what is in them.
 */
export function CollectionNavigation({ collections, selectedId, onOpen }: Props) {
  const [open, setOpen] = useState(true);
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
      {open && collections !== null && (
        <SidebarMenuSub aria-label="Collections" className="mt-1">
          {collections.map((collection) => {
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
          {collections.length === 0 && (
            <li className="px-2 py-1.5 text-xs text-sidebar-foreground/70">No Collections yet</li>
          )}
        </SidebarMenuSub>
      )}
    </>
  );
}
