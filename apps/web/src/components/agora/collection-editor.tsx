import { type CollectionResponse, CreateCollectionBody, type DataSourceListResponse } from "@agora/contracts";
import { ChevronLeft, ListChecks, Plug } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  type ApiFailure,
  type CollectionRefusal,
  createCollection,
  fetchCollection,
  fetchDataSources,
  renameCollection,
  setCollectionItems,
} from "@/lib/api.ts";
import { collectionFromConnection, itemPath, readConnectionChoice } from "@/lib/collections.ts";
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
  /** #739: a new Collection starts from what this Connection syncs, after choosing it; only with `collectionId` null. */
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
  const [dataSources, setDataSources] = useState<DataSource[] | null>(null);
  // #739: the provider of the Connection the Collection started from, whose first sync may not have reached the Library.
  const [startedFrom, setStartedFrom] = useState<string | null>(null);
  const [original, setOriginal] = useState<CollectionResponse | null>(null);
  const [loadError, setLoadError] = useState<Failure | null>(null);
  // #652: Try again reads the page again.
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [audience, setAudience] = useState<"open" | "restricted" | "">("");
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
    // #739: the form shows once what the Connection syncs is picked too, so nothing typed is replaced. Without the
    // Connection or its roots, New collection opens empty, as from Create Collection.
    const choice = fromConnectionId === null ? null : readConnectionChoice(client, fromConnectionId, controller.signal);
    if (collectionId === null)
      void Promise.all([fetchDataSources(client, controller.signal), choice]).then(([result, chosen]) => {
        if (!current) return;
        if (chosen === "signed-out") {
          onSignedOut();
          return;
        }
        if (result.ok && chosen !== null) {
          const start = collectionFromConnection(chosen.connection, chosen.roots, result.value.dataSources);
          setName(start.name);
          setPicked(start.items.map((item) => ({ ...item, ancestors: null })));
          setStartedFrom(PROVIDER_NAMES[chosen.connection.kind]);
        }
        if (result.ok) setDataSources(result.value.dataSources);
        else setLoadError(failureOf(result.failure));
      });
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
        setDescription(result.value.description ?? "");
        setAudience(result.value.audience ?? "restricted");
        if (result.value.canManageContent === false) setDataSources([]);
        else
          void fetchDataSources(client, controller.signal).then((sources) => {
            if (!current) return;
            if (sources.ok) setDataSources(sources.value.dataSources);
            else setLoadError(failureOf(sources.failure));
          });
        setName(result.value.name);
        setPicked(result.value.items.map((item) => ({ ...item, ancestors: null })));
      });
    }
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, collectionId, fromConnectionId, failureOf, onSignedOut, attempt]);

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
    const parsed = CreateCollectionBody.safeParse({
      name,
      description,
      ...(audience === "" ? {} : { audience }),
      items: bodyOf(picked),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "name") setNameError(issue.message);
      else setSaveError(issue ? { message: issue.message, retry: false } : null);
      return;
    }
    if (original === null && audience === "") {
      setSaveError({ message: "Choose who can read this Collection.", retry: false });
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
  async function send(body: {
    name: string;
    description: string;
    audience: "open" | "restricted";
    items: ReturnType<typeof bodyOf>;
  }) {
    if (original === null) {
      const created = await createCollection(client, body);
      if (created.ok) {
        onSaved(created.value.id);
        return null;
      }
      return refusalOf(created);
    }
    if (body.name !== original.name || body.description !== (original.description ?? "")) {
      const renamed = await renameCollection(
        client,
        original.id,
        body.name,
        body.description === (original.description ?? "") ? undefined : body.description,
      );
      if (!renamed.ok) return refusalOf(renamed);
      // The name is stored even if the items fail below: the next save compares with what the server has.
      setOriginal({ ...original, name: body.name, description: body.description });
    }
    const before = bodyOf(original.items.map((item) => ({ ...item, ancestors: null })));
    if (original.canManageContent !== false && JSON.stringify(before) !== JSON.stringify(body.items)) {
      const changed = await setCollectionItems(client, original.id, body.items);
      if (!changed.ok) return refusalOf(changed);
    }
    onSaved(original.id);
    return null;
  }

  function refusalOf(result: CollectionRefusal | { ok: false; failure: ApiFailure }) {
    if (result.failure === "refused") {
      // #739: right after the sync starts, what it syncs reaches the Library with its first documents.
      if (result.code === "node_not_found" && startedFrom !== null) {
        const message = `${startedFrom} is still syncing what you chose. Try again once its first documents show on the Connection.`;
        return { field: null, message, retry: true };
      }
      return { field: result.field, message: result.message, retry: false };
    }
    const failure = failureOf(result.failure);
    return failure === null ? null : { field: null, ...failure };
  }

  const editing = collectionId !== null;
  const ready = dataSources !== null && (!editing || original !== null);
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
          <Field className="max-w-120 gap-2">
            <FieldLabel htmlFor="collection-description">Description</FieldLabel>
            <Textarea
              id="collection-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={2000}
              readOnly={saving}
              placeholder="What should people know about this Collection?"
            />
          </Field>
          <Field className="max-w-120 gap-2">
            <FieldLabel htmlFor="collection-audience">Audience</FieldLabel>
            <select
              id="collection-audience"
              value={audience}
              onChange={(event) => setAudience(event.target.value === "open" ? "open" : "restricted")}
              disabled={editing || saving}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="" disabled>
                Choose who can read
              </option>
              <option value="open">Open to everyone</option>
              <option value="restricted">Restricted</option>
            </select>
            <FieldDescription>
              {audience === "open"
                ? "Everyone in this workspace, including people who join later, can read this Collection."
                : "Only Owners and people given access can read this Collection."}{" "}
              {editing
                ? "The audience is set when the Collection is created."
                : "You can assign maintainers in Access after creating it."}
            </FieldDescription>
          </Field>
          {original?.canManageContent === false ? (
            <p className="text-sm text-muted-foreground">
              An Owner chooses the connected content. You can edit this Collection and manage its access.
            </p>
          ) : (
            <div className="grid shrink-0 grid-cols-1 gap-5 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_--spacing(100)]">
              <section aria-labelledby="content-label" className="flex min-h-0 min-w-0 flex-col gap-2">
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
              <section aria-labelledby="selected-label" className="flex min-h-0 min-w-0 flex-col gap-2">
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
          )}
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
