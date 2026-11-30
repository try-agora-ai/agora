import type { CollectionResponse, DataSourceListResponse, GroupListResponse, MembersResponse } from "@agora/contracts";
import { ChevronLeft, ListChecks, Plug } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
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
  fetchGroups,
  fetchMembers,
  renameCollection,
  setCollectionItems,
} from "@/lib/api.ts";
import { collectionFromConnection, itemPath, readConnectionChoice } from "@/lib/collections.ts";
import { PROVIDER_NAMES } from "@/lib/connections.ts";
import { cn } from "@/lib/utils.ts";
import {
  CollectionForm,
  collectionChanges,
  collectionItemKey,
  collectionItemSource,
  collectionItems,
} from "./collection-editor-model.ts";
import { editorAudience } from "./collection-presentation.ts";
import { CollectionTree, type Picked, togglePicked } from "./collection-tree.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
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
  /**
   * #1409: who creates the Collection, whose groups are suggested when it is restricted; given, a new Collection offers
   * the workspace's groups to read it from its creation.
   */
  creatorId?: string;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type DataSource = DataSourceListResponse["dataSources"][number];

/** A failure to show, and whether trying again can fix it (#652). */
type Failure = { message: string; retry: boolean };

/**
 * New collection and Edit, as `editor.pen` draws them (design/241-library-collections): a page, not a dialog, with the
 * name, the tree of the workspace's Connections (`CollectionTree`) and what is picked. Picking a node picks everything
 * under it, also what is added there later (#2).
 */
export function CollectionEditor(props: Props) {
  return <CollectionEditorForm key={props.collectionId ?? props.fromConnectionId} {...props} />;
}

function CollectionEditorForm({
  client,
  collectionId,
  fromConnectionId = null,
  failureText,
  onSignedOut,
  onCancel,
  onSaved,
  creatorId,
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
  /** #1409: the workspace's groups, to restrict a new Collection to; `null` when not offered or not read. */
  const [groups, setGroups] = useState<GroupListResponse["groups"] | null>(null);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  /** The people who can be given it, Owners left out since they always read it; `null` when not read. */
  const [people, setPeople] = useState<MembersResponse["members"] | null>(null);
  const [userIds, setUserIds] = useState<string[]>([]);
  /** Whether the creator's groups were already suggested, once, so unticking them stays. */
  const [suggested, setSuggested] = useState(false);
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
        if (result.value.canManageContent !== false)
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

  // #1409: only to whoever may manage groups (an Owner creates Collections); groups that cannot be read offer none.
  useEffect(() => {
    if (collectionId !== null || creatorId === undefined) return;
    const controller = new AbortController();
    void fetchGroups(client, controller.signal).then((result) => {
      if (result.ok) setGroups(result.value.groups);
    });
    void fetchMembers(client, controller.signal).then((result) => {
      if (result.ok) setPeople(result.value.members.filter((person) => person.role !== "owner"));
    });
    return () => controller.abort();
  }, [client, collectionId, creatorId]);

  // The creator's groups come ticked the first time the Collection is restricted.
  useEffect(() => {
    if (suggested || audience !== "restricted" || groups === null) return;
    setSuggested(true);
    setGroupIds(groups.filter((group) => group.members.some((person) => person.id === creatorId)).map(({ id }) => id));
  }, [suggested, audience, groups, creatorId]);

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
    const parsed = CollectionForm.safeParse({
      name,
      description,
      audience,
      items: collectionItems(picked),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "name") setNameError(issue.message);
        else
          setSaveError({
            message: issue.path[0] === "audience" ? "Choose who can read this Collection." : issue.message,
            retry: false,
          });
      }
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
    items: ReturnType<typeof collectionItems>;
  }) {
    if (original === null) {
      const restricted = body.audience === "restricted";
      const chosenGroups = restricted && groups !== null ? groupIds : [];
      const chosenPeople = restricted && people !== null ? userIds : [];
      const created = await createCollection(client, {
        ...body,
        ...(chosenGroups.length > 0 && { groupIds: chosenGroups }),
        ...(chosenPeople.length > 0 && { userIds: chosenPeople }),
      });
      if (created.ok) {
        onSaved(created.value.id);
        return null;
      }
      return refusalOf(created);
    }
    const changes = collectionChanges(original, body);
    if (changes.rename !== null) {
      const renamed = await renameCollection(client, original.id, changes.rename.name, changes.rename.description);
      if (!renamed.ok) return refusalOf(renamed);
      // A successful rename stays stored if the later content update fails.
      setOriginal({ ...original, name: body.name, description: body.description });
    }
    if (changes.items !== null) {
      const changed = await setCollectionItems(client, original.id, changes.items);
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
  const ready = original?.canManageContent === false || dataSources !== null;
  // #946: the Company keeps its name; the server refuses another one.
  const company = original?.isCompany === true;
  if (editing && original !== null && !original.canManage) {
    return <LibraryNotFound destination="Collections" onBack={onCancel} />;
  }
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
              readOnly={saving || company}
              autoComplete="off"
              // Figma: the error is the red border alone, without the focus-like ring.
              className="h-10 px-3 py-2 text-sm leading-normal aria-invalid:ring-0 md:text-sm"
            />
            <FieldDescription
              id="collection-name-hint"
              role={nameError === null ? undefined : "alert"}
              className={cn("text-xs leading-normal", nameError !== null && "text-destructive")}
            >
              {nameError ??
                (company ? "The Company keeps its name." : "Shown in Library and in the Rooms it is linked to.")}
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
              onChange={(event) => {
                setAudience(event.target.value === "open" ? "open" : "restricted");
                setSaveError(null);
              }}
              disabled={editing || saving}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="" disabled>
                Choose who can read
              </option>
              <option value="open">Open to everyone</option>
              <option value="restricted">Restricted</option>
            </select>
            <FieldDescription>{editorAudience(audience, editing)}</FieldDescription>
          </Field>
          {!editing && audience === "restricted" && groups !== null && groups.length > 0 && (
            <fieldset className="flex max-w-120 flex-col gap-2">
              <legend className="mb-2 text-sm leading-normal font-medium">Groups who can read</legend>
              {groups.map((group) => {
                const yours = group.members.some((person) => person.id === creatorId);
                return (
                  <label key={group.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={groupIds.includes(group.id)}
                      disabled={saving}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setGroupIds((now) =>
                          checked ? [...now, group.id] : now.filter((groupId) => groupId !== group.id),
                        );
                      }}
                    />
                    {group.name}
                    {/* The space keeps the badge apart in the checkbox's name: "Sales Your group". */}
                    {yours && " "}
                    {yours && <Badge variant="secondary">Your group</Badge>}
                  </label>
                );
              })}
              <p className="text-sm text-muted-foreground">Everyone in the groups chosen reads it.</p>
            </fieldset>
          )}
          {!editing && audience === "restricted" && people !== null && people.length > 0 && (
            <fieldset className="flex max-w-120 flex-col gap-2">
              <legend className="mb-2 text-sm leading-normal font-medium">People who can read</legend>
              {people.map((person) => (
                <label key={person.userId} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={userIds.includes(person.userId)}
                    disabled={saving}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setUserIds((now) =>
                        checked ? [...now, person.userId] : now.filter((userId) => userId !== person.userId),
                      );
                    }}
                  />
                  {person.name}
                </label>
              ))}
              <p className="text-sm text-muted-foreground">Owners always read it. You can add more people later.</p>
            </fieldset>
          )}
          {original?.canManageContent === false ? (
            <p className="text-sm text-muted-foreground">
              An Owner chooses the connected content. You can edit this Collection and manage its access.
            </p>
          ) : null}
          {dataSources !== null && (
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
                {picked.length === 0 ? (
                  <div className="min-h-80 flex-1 overflow-y-auto rounded-xl border border-border p-1">
                    <div className="flex h-full items-center justify-center p-6">
                      <WorkEmptyState
                        icon={ListChecks}
                        title="Nothing selected"
                        description="Pick a whole Connection, or pages, folders and files in it."
                      />
                    </div>
                  </div>
                ) : (
                  <ul aria-label="Selected" className="overflow-y-auto rounded-xl border border-border p-1">
                    {picked.map((item) => (
                      <SelectedItem
                        key={collectionItemKey(item)}
                        icon={itemIcon(item.nodeKind, collectionItemSource(dataSources, item.dataSourceId))}
                        name={item.title}
                        path={itemPath(
                          item,
                          dataSources,
                          (item.ancestors ?? []).map((ancestor) => ancestor.title),
                        )}
                        // #955: a file of the Collection's own folder is removed from its page, not by a save.
                        onRemove={
                          item.inCollectionFolder === true
                            ? undefined
                            : () => setPicked((current) => togglePicked(current, item))
                        }
                      />
                    ))}
                  </ul>
                )}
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
