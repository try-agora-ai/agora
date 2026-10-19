import {
  type CollectionResponse,
  CreateCollectionBody,
  type DataSourceListResponse,
  type NodeListResponse,
} from "@agora/contracts";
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
  fetchDataSources,
  fetchNodes,
  renameCollection,
  setCollectionItems,
} from "@/lib/api.ts";
import { itemPath, kindLabel } from "@/lib/collections.ts";
import { cn } from "@/lib/utils.ts";
import { Notice } from "./notice.tsx";
import { itemIcon, SelectedItem } from "./selected-item.tsx";
import { SyncOption } from "./sync-option.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  client: ApiClient;
  /** `null` creates a Collection; an id edits it. */
  collectionId: string | null;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onCancel: () => void;
  onSaved: (collectionId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type DataSource = DataSourceListResponse["dataSources"][number];
type TreeNode = NodeListResponse["nodes"][number];

/**
 * What is picked. `ancestors` are the nodes above it, from the data source down, as the tree showed them; an item the
 * Collection already had comes without them (`null`), as the API keeps only the item.
 */
type Ancestors = Array<{ id: string; title: string }>;
type Picked = CollectionResponse["items"][number] & { ancestors: Ancestors | null };

/** The children of a node, or the roots of a data source, as far as they were read. */
type Level = { nodes: TreeNode[]; nextCursor: string | null } | { failed: string } | "loading";

const levelKey = (dataSourceId: string, parentId: string | null) => `${dataSourceId}/${parentId ?? ""}`;
const sameItem = (
  a: { dataSourceId: string; nodeId: string | null },
  b: { dataSourceId: string; nodeId: string | null },
) => a.dataSourceId === b.dataSourceId && a.nodeId === b.nodeId;
/** Whether `item` sits under `nodeId` of the data source (the whole data source when `nodeId` is `null`). */
const under = (item: Picked, dataSourceId: string, nodeId: string | null) =>
  item.dataSourceId === dataSourceId &&
  item.nodeId !== null &&
  (nodeId === null || (item.ancestors?.some((ancestor) => ancestor.id === nodeId) ?? false));

const bodyOf = (items: Picked[]) =>
  items.map((item) =>
    item.nodeId === null
      ? { dataSourceId: item.dataSourceId }
      : { dataSourceId: item.dataSourceId, nodeId: item.nodeId },
  );

/**
 * New collection and Edit, as `editor.pen` draws them (design/241-library-collections): a page, not a dialog, with the
 * name, the tree of the workspace's Connections and what is picked. The tree reads the children of a node only when it
 * opens; picking a node picks everything under it, also what is added there later (#2).
 */
export function CollectionEditor({ client, collectionId, failureText, onSignedOut, onCancel, onSaved, banner }: Props) {
  const [dataSources, setDataSources] = useState<DataSource[] | null>(null);
  const [original, setOriginal] = useState<CollectionResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [levels, setLevels] = useState<Record<string, Level>>({});
  const [open, setOpen] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  const messageOf = useCallback(
    (failure: ApiFailure) => {
      if (failure !== "unauthenticated") return failureText(failure);
      onSignedOut();
      return null;
    },
    [failureText, onSignedOut],
  );

  useEffect(() => {
    let current = true;
    void fetchDataSources(client).then((result) => {
      if (!current) return;
      if (result.ok) setDataSources(result.value.dataSources);
      else setLoadError(messageOf(result.failure));
    });
    if (collectionId !== null) {
      void fetchCollection(client, collectionId).then((result) => {
        if (!current) return;
        if (!result.ok) {
          setLoadError(
            result.failure === "not_found" ? "This Collection no longer exists." : messageOf(result.failure),
          );
          return;
        }
        setOriginal(result.value);
        setName(result.value.name);
        setPicked(result.value.items.map((item) => ({ ...item, ancestors: null })));
      });
    }
    return () => {
      current = false;
    };
  }, [client, collectionId, messageOf]);

  /** Reads a level of the tree; `path` is the nodes above it, which the items picked in it are under. */
  async function load(dataSourceId: string, parentId: string | null, path: Ancestors, cursor?: string) {
    const key = levelKey(dataSourceId, parentId);
    if (cursor === undefined) setLevels((known) => ({ ...known, [key]: "loading" }));
    const result = await fetchNodes(client, dataSourceId, parentId ?? undefined, cursor);
    if (result.ok) {
      // An item the Collection had comes without its place in the tree: now the tree shows it.
      const ids = new Set(result.value.nodes.map((node) => node.id));
      setPicked((current) =>
        current.map((item) =>
          item.ancestors === null && item.dataSourceId === dataSourceId && item.nodeId !== null && ids.has(item.nodeId)
            ? { ...item, ancestors: path }
            : item,
        ),
      );
    }
    setLevels((known) => {
      if (!result.ok) return { ...known, [key]: { failed: messageOf(result.failure) ?? "" } };
      const before = known[key];
      const shown = cursor !== undefined && typeof before === "object" && "nodes" in before ? before.nodes : [];
      return { ...known, [key]: { nodes: [...shown, ...result.value.nodes], nextCursor: result.value.nextCursor } };
    });
  }

  function toggleOpen(dataSourceId: string, parentId: string | null, path: Ancestors) {
    const key = levelKey(dataSourceId, parentId);
    if (open.includes(key)) {
      setOpen((keys) => keys.filter((other) => other !== key));
      return;
    }
    setOpen((keys) => [...keys, key]);
    if (levels[key] === undefined) void load(dataSourceId, parentId, path);
  }

  function toggle(item: Picked) {
    setPicked((current) => {
      if (current.some((other) => sameItem(other, item))) return current.filter((other) => !sameItem(other, item));
      // The parent holds what is under it: what was picked there leaves the list.
      return [...current.filter((other) => !under(other, item.dataSourceId, item.nodeId)), item];
    });
  }

  /** The state of a box: picked, held by a parent picked, with something under it picked, or none. */
  function stateOf(dataSourceId: string, nodeId: string | null, ancestors: string[]) {
    const self = picked.some((other) => sameItem(other, { dataSourceId, nodeId }));
    const included =
      nodeId !== null &&
      picked.some(
        (other) =>
          other.dataSourceId === dataSourceId &&
          (other.nodeId === null || (other.nodeId !== null && ancestors.includes(other.nodeId))),
      );
    if (self || included) return { state: "checked" as const, included };
    const mixed = picked.some((other) => under(other, dataSourceId, nodeId));
    return { state: mixed ? ("mixed" as const) : ("unchecked" as const), included: false };
  }

  function branch(
    source: DataSource,
    parent: { id: string; title: string } | null,
    path: Array<{ id: string; title: string }>,
    depth: number,
  ): ReactNode {
    const level = levels[levelKey(source.id, parent?.id ?? null)];
    if (!open.includes(levelKey(source.id, parent?.id ?? null)) || level === undefined) return null;
    if (level === "loading") return <Skeleton className="my-1 h-7" style={{ marginLeft: `${8 + depth * 16}px` }} />;
    if ("failed" in level) {
      return (
        <p role="alert" className="py-1 text-13 text-destructive" style={{ paddingLeft: `${8 + depth * 16}px` }}>
          {level.failed}
        </p>
      );
    }
    return (
      <ul>
        {level.nodes.map((node) => {
          const ancestors = [...path, { id: node.id, title: node.title }];
          const box = stateOf(
            source.id,
            node.id,
            path.map((ancestor) => ancestor.id),
          );
          return (
            <SyncOption
              key={node.id}
              name={node.title}
              kind={kindLabel(node.kind)}
              icon={itemIcon(node.kind, source.kind)}
              state={box.state}
              included={box.included}
              onToggle={() =>
                toggle({
                  dataSourceId: source.id,
                  nodeId: node.id,
                  title: node.title,
                  nodeKind: node.kind,
                  ancestors: path,
                })
              }
              depth={depth}
              expanded={node.hasChildren ? open.includes(levelKey(source.id, node.id)) : null}
              onExpand={() => toggleOpen(source.id, node.id, ancestors)}
            >
              {node.hasChildren && branch(source, node, ancestors, depth + 1)}
            </SyncOption>
          );
        })}
        {level.nextCursor !== null && (
          <li style={{ paddingLeft: `${8 + depth * 16}px` }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void load(source.id, parent?.id ?? null, path, level.nextCursor ?? undefined)}
            >
              Show more
            </Button>
          </li>
        )}
      </ul>
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const parsed = CreateCollectionBody.safeParse({ name, items: bodyOf(picked) });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "name") setNameError(issue.message);
      else setSaveError(issue?.message ?? null);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const failure = await send(parsed.data);
    setSaving(false);
    if (failure === null) return;
    if (failure.field === "name") setNameError(failure.message);
    else setSaveError(failure.message);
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
    if (result.failure === "refused") return { field: result.field, message: result.message };
    const message = messageOf(result.failure);
    return message === null ? null : { field: null, message };
  }

  const editing = collectionId !== null;
  const ready = dataSources !== null && (!editing || original !== null);
  return (
    <form onSubmit={save} noValidate className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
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
      {loadError !== null && <p role="alert">{loadError}</p>}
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
                  <ul aria-label="Content">
                    {dataSources.map((source) => {
                      const box = stateOf(source.id, null, []);
                      return (
                        <SyncOption
                          key={source.id}
                          root
                          name={source.name}
                          kind="Whole Connection"
                          icon={itemIcon(null, source.kind)}
                          state={box.state}
                          included={false}
                          onToggle={() =>
                            toggle({
                              dataSourceId: source.id,
                              nodeId: null,
                              title: source.name,
                              nodeKind: null,
                              ancestors: [],
                            })
                          }
                          depth={0}
                          expanded={open.includes(levelKey(source.id, null))}
                          onExpand={() => toggleOpen(source.id, null, [])}
                        >
                          {branch(source, null, [], 1)}
                        </SyncOption>
                      );
                    })}
                  </ul>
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
                      onRemove={() => toggle(item)}
                    />
                  ))}
                </ul>
              </div>
            </section>
          </div>
          {saveError !== null && <Notice>{saveError}</Notice>}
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
