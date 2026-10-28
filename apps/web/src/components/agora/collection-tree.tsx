import type { CollectionResponse, DataSourceListResponse, NodeListResponse } from "@agora/contracts";
import { type Dispatch, type SetStateAction, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import { type ApiClient, type ApiFailure, fetchNodes } from "@/lib/api.ts";
import { kindLabel } from "@/lib/collections.ts";
import { itemIcon } from "./selected-item.tsx";
import { SyncOption } from "./sync-option.tsx";

type Props = {
  client: ApiClient;
  dataSources: DataSource[];
  picked: Picked[];
  setPicked: Dispatch<SetStateAction<Picked[]>>;
  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  messageOf: (failure: ApiFailure) => string | null;
};

type DataSource = DataSourceListResponse["dataSources"][number];
type TreeNode = NodeListResponse["nodes"][number];

/**
 * What is picked. `ancestors` are the nodes above it, from the data source down, as the tree showed them; an item the
 * Collection already had comes without them (`null`), as the API keeps only the item.
 */
type Ancestors = Array<{ id: string; title: string }>;
export type Picked = CollectionResponse["items"][number] & { ancestors: Ancestors | null };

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

/** Picks `item`, or leaves it when it was picked. The parent holds what is under it: what was picked there leaves. */
export function togglePicked(current: Picked[], item: Picked): Picked[] {
  if (current.some((other) => sameItem(other, item))) return current.filter((other) => !sameItem(other, item));
  return [...current.filter((other) => !under(other, item.dataSourceId, item.nodeId)), item];
}

/**
 * The tree of the workspace's Connections in the editor (`editor.pen`, design/241-library-collections). It reads the
 * children of a node only when it opens, a page at a time; the boxes show what `picked` holds.
 */
export function CollectionTree({ client, dataSources, picked, setPicked, messageOf }: Props) {
  const readSignal = useReadSignal(client, dataSources);
  const [levels, setLevels] = useState<Record<string, Level>>({});
  const [open, setOpen] = useState<string[]>([]);

  /** Reads a level of the tree; `path` is the nodes above it, which the items picked in it are under. */
  async function load(dataSourceId: string, parentId: string | null, path: Ancestors, cursor?: string) {
    const key = levelKey(dataSourceId, parentId);
    if (cursor === undefined) setLevels((known) => ({ ...known, [key]: "loading" }));
    const result = await fetchNodes(client, dataSourceId, parentId ?? undefined, cursor, readSignal());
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

  const toggle = (item: Picked) => setPicked((current) => togglePicked(current, item));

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

  function branch(source: DataSource, parent: { id: string; title: string } | null, path: Ancestors, depth: number) {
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

  return (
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
              toggle({ dataSourceId: source.id, nodeId: null, title: source.name, nodeKind: null, ancestors: [] })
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
  );
}
