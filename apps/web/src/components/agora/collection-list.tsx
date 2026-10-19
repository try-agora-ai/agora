import type { CollectionGrantListResponse, CollectionResponse, DataSourceListResponse } from "@agora/contracts";
import { Layers, Plus } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  fetchCollections,
  fetchDataSources,
  fetchGrants,
  removeCollection,
} from "@/lib/api.ts";
import { originOf } from "@/lib/collections.ts";
import { CollectionRow } from "./collection-row.tsx";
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

type List = { collections: CollectionResponse[]; canCreate: boolean };

/** "4 people have access", or that only Owners do, who always have it (#241). */
export function accessText(grants: CollectionGrantListResponse["grants"]): string {
  if (grants.length === 0) return "Only Owners have access";
  return grants.length === 1 ? "1 person has access" : `${grants.length} people have access`;
}

/**
 * Library → Collections (#258), as `collections.pen` draws it (design/241-library-collections): an Owner sees every
 * Collection of the workspace, who has access and the row menu; a member sees only the ones given to them, without
 * actions. What shows is what the API answers for the person; it decides again on every change.
 */
export function CollectionList({ client, failureText, onSignedOut, onOpen, onNew, onEdit, banner }: Props) {
  const [list, setList] = useState<List | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataSources, setDataSources] = useState<DataSourceListResponse["dataSources"] | null>(null);
  const [access, setAccess] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<CollectionResponse | null>(null);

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
      // Only an Owner manages: the names of the Connections and who has access are theirs to read.
      if (!result.value.canCreate) return;
      void fetchDataSources(client).then((sources) => {
        if (current && sources.ok) setDataSources(sources.value.dataSources);
      });
      for (const collection of result.value.collections) {
        void fetchGrants(client, collection.id).then((grants) => {
          if (current && grants.ok)
            setAccess((known) => ({ ...known, [collection.id]: accessText(grants.value.grants) }));
        });
      }
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut]);

  async function remove(collection: CollectionResponse) {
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
      {loadError !== null && <p role="alert">{loadError}</p>}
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
                access={access[collection.id] ?? null}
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
