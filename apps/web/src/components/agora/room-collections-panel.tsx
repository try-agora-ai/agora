import { Layers, LayersPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LinkedCollection as Linked } from "@/hooks/use-room-collections.ts";
import { connectionKindsText } from "@/lib/collections.ts";
import { LinkedCollection } from "./linked-collection.tsx";
import { Notice } from "./notice.tsx";
import { SidePanelHeader } from "./side-panel-header.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  /** The Room's Collections; `null` while they are read for the first time. */
  collections: Linked[] | null;
  /** Why the list could not be read. */
  error: string | null;
  /** Whether the person is an admin of the Room: only then are Add collection and the "x" shown. */
  isAdmin: boolean;
  /** The name of who added a Collection, by user id. */
  nameOf: (userId: string) => string;
  onAdd: () => void;
  onRemove: (collection: Linked) => void;
  onShowMembers: () => void;
  onClose: () => void;
};

/**
 * pen.dev: the Collections panel of `collections.pen` (Admin view, No collections, Member view, Member view · None;
 * design/242-room-collections). Part of the layout beside the conversation, as the Members panel (docs/DESIGN.md):
 * what the Collections are for and who can be in the Room (#309, design/299-room-access), Add collection for an admin, and a Room / Linked collection
 * each. Who is not an admin sees the same list, without adding or removing, and a note saying who does (#248).
 */
export function RoomCollectionsPanel({
  collections,
  error,
  isAdmin,
  nameOf,
  onAdd,
  onRemove,
  onShowMembers,
  onClose,
}: Props) {
  const add = (
    <Button variant="outline" onClick={onAdd} className="self-start">
      <LayersPlus aria-hidden />
      Add collection
    </Button>
  );
  const empty = collections !== null && collections.length === 0;
  return (
    <aside aria-label="Collections" className="flex h-svh w-86 shrink-0 flex-col gap-4 border-l border-border p-4">
      <SidePanelHeader active="collections" onClose={onClose} onShowMembers={onShowMembers} />
      <p className="text-13 leading-normal text-muted-foreground">
        Agents in this Room search these Collections when they answer. Only people with access to all of them can be in
        the Room.
      </p>
      {error !== null && <Notice>{error}</Notice>}
      {empty ? (
        <div className="py-8">
          <WorkEmptyState
            icon={Layers}
            title={isAdmin ? "No Collections yet" : "No Collections in this Room"}
            description={
              isAdmin
                ? "Add one so agents in this Room can search it."
                : "Agents here answer without searching the Library."
            }
          >
            {isAdmin && add}
          </WorkEmptyState>
        </div>
      ) : (
        <>
          {isAdmin && add}
          <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
            {(collections ?? []).map((collection) => (
              <LinkedCollection
                key={collection.id}
                name={collection.name}
                origin={connectionKindsText(collection.connectionKinds)}
                addedBy={nameOf(collection.linkedBy)}
                view={isAdmin ? "admin" : "member"}
                onRemove={() => onRemove(collection)}
              />
            ))}
          </ul>
        </>
      )}
      {!isAdmin && (
        <p className="text-xs leading-normal text-muted-foreground">Only Room admins add and remove Collections.</p>
      )}
    </aside>
  );
}
