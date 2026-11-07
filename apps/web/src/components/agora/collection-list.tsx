import type { CollectionListResponse, DataSourceListResponse } from "@agora/contracts";
import { Plus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchCollections, fetchDataSources, removeCollection } from "@/lib/api.ts";
import { listMemory, useRemembered } from "@/lib/list-memory.ts";
import { COLLECTION_COLUMNS, CollectionCatalogItem } from "./collection-catalog-item.tsx";
import { collectionSections } from "./collection-presentation.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { collectionOutcomeOf, RemoveDialog } from "./remove-dialog.tsx";

type Listed = CollectionListResponse["collections"][number];

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpen: (collectionId: string) => void;
  onNew: () => void;
  onEdit: (collectionId: string) => void;
  /** #739: Library → Connections, where what a Collection gathers comes from; only an Owner is led there. */
  onOpenConnections: () => void;
  /** What the list holds each time it changes, for the tree of Library (#425). */
  onListed?: (collections: Listed[]) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type List = { collections: Listed[]; canCreate: boolean };

const matches = (collection: Listed, query: string) =>
  collection.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

// #476: the list of Collections as it showed last, at once on the next visit, while it is read again.
const remembered = listMemory<List>();

/**
 * Library → Collections (#258), as the Library list of agora-design-system#8 draws it (#423, #425): an Owner sees every
 * Collection of the workspace, who has access, the Rooms that use it and the row menu; a member sees only the ones
 * given to them, without actions. What shows is what the API answers for the person; it decides again on every change.
 * #944: open Collections and restricted ones are in two sections, as in the tree of Library.
 */
export function CollectionList({
  client,
  failureText,
  onSignedOut,
  onOpen,
  onNew,
  onEdit,
  onOpenConnections,
  onListed,
  banner,
}: Props) {
  const [list, setList] = useRemembered(remembered);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataSources, setDataSources] = useState<DataSourceListResponse["dataSources"] | null>(null);
  const [removing, setRemoving] = useState<Listed | null>(null);
  const [query, setQuery] = useState("");
  const id = useId();

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollections(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setList(result.value);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(failureText(result.failure));
    },
  );
  useEffect(() => {
    if (list !== null) onListed?.(list.collections);
  }, [list, onListed]);
  const owner = list?.canCreate ?? false;
  useEffect(() => {
    const controller = new AbortController();
    if (!owner) return;
    let current = true;
    void fetchDataSources(client, controller.signal).then((sources) => {
      if (current && sources.ok) setDataSources(sources.value.dataSources);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, owner]);

  async function remove(collection: Listed) {
    const outcome = collectionOutcomeOf(await removeCollection(client, collection.id), failureText);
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

  const listed = (list?.collections ?? []).filter((collection) => matches(collection, query));
  const managed = listed.some((collection) => collection.canManage);

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Collections"
          description="Knowledge organized for your teams and agents."
          action={
            owner && (
              <Button onClick={onNew}>
                <Plus aria-hidden />
                Create Collection
              </Button>
            )
          }
        />
        {banner}
        <LibraryFilters
          query={query}
          onQuery={setQuery}
          placeholder="Search Collections…"
          searchLabel="Search Collections"
        />
        {list === null || loadError !== null ? (
          <LibraryListContent noun="Collections" error={loadError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <div className="flex flex-col">
            {listed.length > 0 ? (
              <>
                <div
                  aria-hidden
                  className="flex h-9 items-center gap-3 border-t border-border pr-3 pl-4 text-xs text-muted-foreground"
                >
                  <span className="flex-1">Collection</span>
                  <span className={COLLECTION_COLUMNS}>
                    <span>Sources</span>
                    <span>Access</span>
                    <span>Used by</span>
                  </span>
                  {/* The chevron, and the row menu when there is one. */}
                  <span className={managed ? "w-15" : "w-8"} />
                </div>
                {collectionSections(listed).map((section) => (
                  <section key={section.key} aria-labelledby={`${id}-${section.key}`} className="flex flex-col">
                    <h2
                      id={`${id}-${section.key}`}
                      className="border-t border-border px-4 pt-5 pb-2 text-13 leading-5 font-medium text-muted-foreground"
                    >
                      {section.label}
                    </h2>
                    <ul aria-labelledby={`${id}-${section.key}`} className="flex flex-col border-t border-border">
                      {section.collections.map((collection) => (
                        <CollectionCatalogItem
                          key={collection.id}
                          collection={collection}
                          dataSources={collection.canManage ? dataSources : null}
                          onOpen={() => onOpen(collection.id)}
                          onEdit={() => onEdit(collection.id)}
                          onRemove={() => setRemoving(collection)}
                        />
                      ))}
                    </ul>
                  </section>
                ))}
              </>
            ) : list.collections.length === 0 ? (
              owner ? (
                <LibraryEmpty
                  title="No Collections yet"
                  description="A Collection gathers pages, folders and files that Connections sync, for agents to search."
                >
                  <Button variant="outline" onClick={onOpenConnections}>
                    Go to Connections
                  </Button>
                </LibraryEmpty>
              ) : (
                // Connections are the Owners' (#390): anyone else would land on Page not found.
                <LibraryEmpty
                  title="No Collections yet"
                  description="Collections gather what the workspace's Connections sync. An Owner gives you access to them."
                />
              )
            ) : (
              <LibraryEmpty title="No Collections found" description="Try a different name or area of work.">
                <Button variant="outline" onClick={() => setQuery("")}>
                  Clear search
                </Button>
              </LibraryEmpty>
            )}
            <p role="status" className="mt-4.5 text-right text-xs leading-4.5 text-muted-foreground">
              {listed.length} {listed.length === 1 ? "Collection" : "Collections"}
            </p>
          </div>
        )}
      </div>
      <RemoveDialog
        target="collection"
        name={removing?.name ?? null}
        onClose={() => setRemoving(null)}
        onRemove={() => (removing === null ? Promise.resolve({ kind: "removed" as const }) : remove(removing))}
      />
    </div>
  );
}
