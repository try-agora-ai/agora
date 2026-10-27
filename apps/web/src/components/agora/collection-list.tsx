import type { CollectionListResponse, DataSourceListResponse } from "@agora/contracts";
import { Layers, Plus } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiClient, type ApiFailure, fetchCollections, fetchDataSources, removeCollection } from "@/lib/api.ts";
import { originOf } from "@/lib/collections.ts";
import { CollectionRow } from "./collection-row.tsx";
import { LoadError } from "./load-error.tsx";
import { outcomeOf, RemoveCollectionDialog } from "./remove-collection-dialog.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpen: (collectionId: string) => void;
  onNew: () => void;
  onEdit: (collectionId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Listed = CollectionListResponse["collections"][number];
type List = { collections: Listed[]; canCreate: boolean };

/** "4 people have access", or that only Owners do, who always have it (#241). */
function accessText(people: number | null): string | null {
  if (people === null) return null;
  if (people === 0) return "Only Owners have access";
  return people === 1 ? "1 person has access" : `${people} people have access`;
}

/** "In 2 Rooms", or "Not in any Room" (#241). */
function roomsText(rooms: number | null): string | null {
  if (rooms === null) return null;
  if (rooms === 0) return "Not in any Room";
  return rooms === 1 ? "In 1 Room" : `In ${rooms} Rooms`;
}

/**
 * Library → Collections (#258), as `collections.pen` draws it (design/241-library-collections): an Owner sees every
 * Collection of the workspace, who has access and the row menu; a member sees only the ones given to them, without
 * actions. What shows is what the API answers for the person; it decides again on every change.
 */
export function CollectionList({ client, failureText, onSignedOut, onOpen, onNew, onEdit, banner }: Props) {
  const [reads, setReads] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataSources, setDataSources] = useState<DataSourceListResponse["dataSources"] | null>(null);
  const [removing, setRemoving] = useState<Listed | null>(null);

  useEffect(() => {
    let current = true;
    void fetchCollections(client).then((result) => {
      if (!current) return;
      if (!result.ok) {
        if (result.failure === "unauthenticated") onSignedOut();
        else setLoadError(failureText(result.failure));
        return;
      }
      setList(result.value);
      setLoadError(null);
      // Only an Owner manages: the names of the Connections are theirs to read. Who has access and the Rooms come
      // with the list (#285), not by a call per Collection.
      if (!result.value.canCreate) return;
      void fetchDataSources(client).then((sources) => {
        if (current && sources.ok) setDataSources(sources.value.dataSources);
      });
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut, reads]);

  async function remove(collection: Listed) {
    const outcome = outcomeOf(await removeCollection(client, collection.id), failureText);
    if (outcome === null) {
      onSignedOut();
      return { kind: "removed" } as const;
    }
    if (outcome.kind === "removed") {
      setList((shown) =>
        shown === null
          ? shown
          : { ...shown, collections: shown.collections.filter((other) => other.id !== collection.id) },
      );
    }
    return outcome;
  }

  const owner = list?.canCreate ?? false;
  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="truncate text-lg leading-normal font-semibold">Collections</h1>
          {list !== null && (
            <p className="text-sm leading-normal text-muted-foreground">
              {owner
                ? "Pick what agents can search from your Connections, give people access, and link it to Rooms."
                : "The Collections an Owner gave you access to. Link them to the Rooms you admin, so agents there can search them."}
            </p>
          )}
        </div>
        {owner && (list?.collections.length ?? 0) > 0 && (
          <Button onClick={onNew} className="mt-1">
            <Plus aria-hidden />
            New collection
          </Button>
        )}
      </header>
      {banner}
      {loadError !== null && <LoadError message={loadError} onRetry={() => setReads((count) => count + 1)} />}
      {list === null && loadError === null && <Skeleton className="h-18" />}
      {list !== null && list.collections.length === 0 && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
          {owner ? (
            <WorkEmptyState
              icon={Layers}
              title="No collections yet"
              description="A Collection picks pages, folders and files from your Connections. Give people access, and they can link it to their Rooms."
            >
              <Button onClick={onNew}>
                <Plus aria-hidden />
                New collection
              </Button>
            </WorkEmptyState>
          ) : (
            <WorkEmptyState
              icon={Layers}
              title="No collections shared with you"
              description="When an Owner gives you access to a Collection, it shows here."
            />
          )}
        </div>
      )}
      {list !== null && list.collections.length > 0 && (
        <ul aria-label="Collections" className="flex flex-col rounded-xl border border-border p-1">
          {list.collections.map((collection) =>
            collection.canManage ? (
              <CollectionRow
                key={collection.id}
                view="owner"
                name={collection.name}
                meta={originOf(collection.items, dataSources)}
                access={accessText(collection.peopleWithAccess)}
                rooms={roomsText(collection.roomCount)}
                onOpen={() => onOpen(collection.id)}
                onEdit={() => onEdit(collection.id)}
                onRemove={() => setRemoving(collection)}
              />
            ) : (
              <CollectionRow
                key={collection.id}
                view="member"
                name={collection.name}
                meta={originOf(collection.items, null)}
                onOpen={() => onOpen(collection.id)}
              />
            ),
          )}
        </ul>
      )}
      <RemoveCollectionDialog
        name={removing?.name ?? null}
        onClose={() => setRemoving(null)}
        onRemove={() => (removing === null ? Promise.resolve({ kind: "removed" as const }) : remove(removing))}
      />
    </div>
  );
}
