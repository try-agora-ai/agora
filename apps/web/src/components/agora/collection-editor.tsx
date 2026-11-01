import { type CollectionResponse, CreateCollectionBody, type DataSourceListResponse } from "@agora/contracts";
import { ChevronLeft, ListChecks, Plug } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  type ApiClient,
  type ApiFailure,
  type CollectionRefusal,
  createCollection,
  fetchCollection,
  fetchConnectionRoots,
  fetchConnections,
  fetchDataSources,
  renameCollection,
  setCollectionItems,
} from "@/lib/api.ts";
import { collectionFromConnection, itemPath } from "@/lib/collections.ts";
import { PROVIDER_NAMES } from "@/lib/connections.ts";
import { cn } from "@/lib/utils.ts";
import { CollectionTree, type Picked, togglePicked } from "./collection-tree.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { itemIcon, SelectedItem } from "./selected-item.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  client: ApiClient;
  /** `null` creates a Collection; an id edits it. */
  collectionId: string | null;
  /** #739: a new Collection starts from what this Connection syncs, after choosing it. */
  fromConnectionId?: string | null;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onCancel: () => void;
  onSaved: (collectionId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type DataSource = DataSourceListResponse["dataSources"][number];

/** A failure to show, and whether trying again can fix it (#652). */
type Failure = { message: string; retry: boolean };

const bodyOf = (items: Picked[]) =>
  items.map((item) =>
    item.nodeId === null
      ? { dataSourceId: item.dataSourceId }
      : { dataSourceId: item.dataSourceId, nodeId: item.nodeId },
  );

/**
 * New collection and Edit, as `editor.pen` draws them (design/241-library-collections): a page, not a dialog, with the
 * name, the tree of the workspace's Connections (`CollectionTree`) and what is picked. Picking a node picks everything
 * under it, also what is added there later (#2).
 */
export function CollectionEditor({
  client,
  collectionId,
  fromConnectionId = null,
  failureText,
  onSignedOut,
  onCancel,
  onSaved,
  banner,
}: Props) {
  const startsFrom = collectionId === null ? fromConnectionId : null;
  const [dataSources, setDataSources] = useState<DataSource[] | null>(null);
  // #739: the provider of the Connection the Collection starts from, once what it syncs is picked; until then the
  // form waits, so nothing typed is replaced.
  const [startedFrom, setStartedFrom] = useState<{ provider: string } | null | "starting">(
    startsFrom === null ? null : "starting",
  );
  const [original, setOriginal] = useState<CollectionResponse | null>(null);
  const [loadError, setLoadError] = useState<Failure | null>(null);
  // #652: Try again reads the page again.
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Failure | null>(null);

  /**
   * The failure to show, or `null` when the session ended and the page goes. #652: the Library down offers Try again,
   * since it is the one failure that waiting fixes on its own.
   */
  const failureOf = useCallback(
    (failure: ApiFailure): Failure | null => {
      if (failure !== "unauthenticated") {
        return { message: failureText(failure), retry: failure === "library_unavailable" };
      }
      onSignedOut();
      return null;
    },
    [failureText, onSignedOut],
  );

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    const sources = fetchDataSources(client, controller.signal);
    void sources.then((result) => {
      if (!current) return;
      if (result.ok) setDataSources(result.value.dataSources);
      else setLoadError(failureOf(result.failure));
    });
    if (startsFrom !== null) {
      void Promise.all([
        sources,
        fetchConnections(client, controller.signal),
        fetchConnectionRoots(client, startsFrom, controller.signal),
      ]).then(([sourced, listed, rooted]) => {
        if (!current) return;
        if ([sourced, listed, rooted].some((result) => !result.ok && result.failure === "unauthenticated")) {
          onSignedOut();
          return;
        }
        const connection = listed.ok ? listed.value.connections.find((one) => one.id === startsFrom) : undefined;
        // Without the Connection or what it syncs, New collection opens empty, as from Create Collection.
        if (!sourced.ok || !rooted.ok || connection === undefined) {
          setStartedFrom(null);
          return;
        }
        const start = collectionFromConnection(connection, rooted.value.roots, sourced.value.dataSources);
        setName(start.name);
        setPicked(start.items.map((item) => ({ ...item, ancestors: null })));
        setStartedFrom({ provider: PROVIDER_NAMES[connection.kind] });
      });
    }
    if (collectionId !== null) {
      void fetchCollection(client, collectionId, controller.signal).then((result) => {
        if (!current) return;
        if (!result.ok) {
          setLoadError(
            result.failure === "not_found"
              ? { message: "This Collection no longer exists.", retry: false }
              : failureOf(result.failure),
          );
          return;
        }
        setOriginal(result.value);
        setName(result.value.name);
        setPicked(result.value.items.map((item) => ({ ...item, ancestors: null })));
      });
    }
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, collectionId, startsFrom, failureOf, onSignedOut, attempt]);

  function readAgain() {
    setLoadError(null);
    setAttempt((count) => count + 1);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    await submit();
  }

  async function submit() {
    if (saving) return;
    const parsed = CreateCollectionBody.safeParse({ name, items: bodyOf(picked) });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "name") setNameError(issue.message);
      else setSaveError(issue ? { message: issue.message, retry: false } : null);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const failure = await send(parsed.data);
    setSaving(false);
    if (failure === null) return;
    if (failure.field === "name") setNameError(failure.message);
    else setSaveError({ message: failure.message, retry: failure.retry });
  }

  /** Sends the change; `null` when it went through (and the page left), or what to show. */
  async function send(body: { name: string; items: ReturnType<typeof bodyOf> }) {
    if (original === null) {
      const created = await createCollection(client, body);
      if (created.ok) {
        onSaved(created.value.id);
        return null;
      }
      return refusalOf(created);
    }
    if (body.name !== original.name) {
      const renamed = await renameCollection(client, original.id, body.name);
      if (!renamed.ok) return refusalOf(renamed);
      // The name is stored even if the items fail below: the next save compares with what the server has.
      setOriginal({ ...original, name: body.name });
    }
    const before = bodyOf(original.items.map((item) => ({ ...item, ancestors: null })));
    if (JSON.stringify(before) !== JSON.stringify(body.items)) {
      const changed = await setCollectionItems(client, original.id, body.items);
      if (!changed.ok) return refusalOf(changed);
    }
    onSaved(original.id);
    return null;
  }

  function refusalOf(result: CollectionRefusal | { ok: false; failure: ApiFailure }) {
    if (result.failure === "refused") {
      // #739: right after the sync starts, what it syncs reaches the Library with its first documents.
      if (result.code === "node_not_found" && typeof startedFrom === "object" && startedFrom !== null) {
        const message = `${startedFrom.provider} is still syncing what you chose. Try again once its first documents show on the Connection.`;
        return { field: null, message, retry: true };
      }
      return { field: result.field, message: result.message, retry: false };
    }
    const failure = failureOf(result.failure);
    return failure === null ? null : { field: null, ...failure };
  }

  const editing = collectionId !== null;
  const ready = dataSources !== null && (!editing || original !== null) && startedFrom !== "starting";
  return (
    // #475: an editor, whose first field takes the focus when a move opens it.
    <form data-editor onSubmit={save} noValidate className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-fit gap-1 px-1 text-13 text-muted-foreground"
        onClick={onCancel}
      >
        <ChevronLeft aria-hidden />
        Collections
      </Button>
      <div className="flex flex-col gap-1">
        <h1 className="text-lg leading-normal font-semibold">
          {editing ? `Edit ${original?.name ?? ""}` : "New collection"}
        </h1>
        <p className="text-sm leading-normal text-muted-foreground">
          Agora searches what you pick and everything under it, also what is added there later.
        </p>
      </div>
      {banner}
      {loadError !== null &&
        (loadError.retry ? (
          <LoadError message={loadError.message} onRetry={readAgain} />
        ) : (
          <p role="alert">{loadError.message}</p>
        ))}
      {!ready && loadError === null && <Skeleton className="h-13" />}
      {ready && (
        <>
          <Field className="max-w-120 gap-2">
            <FieldLabel htmlFor="collection-name" className="text-13 leading-5 font-medium">
              Name
            </FieldLabel>
            <Input
              id="collection-name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(null);
              }}
              placeholder="Product docs"
              aria-invalid={nameError !== null}
              aria-describedby="collection-name-hint"
              readOnly={saving}
              autoComplete="off"
              // Figma: the error is the red border alone, without the focus-like ring.
              className="h-10 px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
            />
            <FieldDescription
              id="collection-name-hint"
              role={nameError === null ? undefined : "alert"}
              className={cn("text-xs leading-normal", nameError !== null && "text-destructive")}
            >
              {nameError ?? "Shown in Library and in the Rooms it is linked to."}
            </FieldDescription>
          </Field>
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_400px] gap-5">
            <section aria-labelledby="content-label" className="flex min-h-0 flex-col gap-2">
              <h2 id="content-label" className="text-sm leading-normal font-medium">
                Content
              </h2>
              <div className="min-h-80 flex-1 overflow-y-auto rounded-xl border border-border p-1">
                {dataSources.length === 0 ? (
                  <div className="flex h-full items-center justify-center p-6">
                    <WorkEmptyState
                      icon={Plug}
                      title="No connections yet"
                      description="Connect Notion or Google Drive, or upload files, in Connections. Then pick here what this Collection includes."
                    />
                  </div>
                ) : (
                  <CollectionTree
                    client={client}
                    dataSources={dataSources}
                    picked={picked}
                    setPicked={setPicked}
                    messageOf={(failure) => failureOf(failure)?.message ?? null}
                  />
                )}
              </div>
            </section>
            <section aria-labelledby="selected-label" className="flex min-h-0 flex-col gap-2">
              <h2 id="selected-label" className="text-sm leading-normal font-medium">
                {`Selected · ${picked.length}`}
              </h2>
              <div
                className={cn(
                  "overflow-y-auto rounded-xl border border-border p-1",
                  picked.length === 0 && "min-h-80 flex-1",
                )}
              >
                {picked.length === 0 ? (
                  <div className="flex h-full items-center justify-center p-6">
                    <WorkEmptyState
                      icon={ListChecks}
                      title="Nothing selected"
                      description="Pick a whole Connection, or pages, folders and files in it."
                    />
                  </div>
                ) : null}
                <ul aria-label="Selected" className={cn(picked.length === 0 && "hidden")}>
                  {picked.map((item) => (
                    <SelectedItem
                      key={`${item.dataSourceId}/${item.nodeId ?? ""}`}
                      icon={itemIcon(
                        item.nodeKind,
                        dataSources.find((source) => source.id === item.dataSourceId)?.kind,
                      )}
                      name={item.title}
                      path={itemPath(
                        item,
                        dataSources,
                        (item.ancestors ?? []).map((ancestor) => ancestor.title),
                      )}
                      onRemove={() => setPicked((current) => togglePicked(current, item))}
                    />
                  ))}
                </ul>
              </div>
            </section>
          </div>
          {saveError !== null && (
            <Notice
              action={
                saveError.retry ? { label: "Try again", onClick: () => void submit(), disabled: saving } : undefined
              }
            >
              {saveError.message}
            </Notice>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Spinner aria-hidden="true" />}
              {editing ? "Save changes" : "Create collection"}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
