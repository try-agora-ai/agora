// Derived from the Dust connectors: connectors/src/connectors/notion/lib/notion_api.ts (getPageOrBlockParent) and
// connectors/src/connectors/notion/lib/parents.ts, commit 8320e01b96ba8533f2771360004e50733a2682db.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to package.json.

import type { NotionParent } from "../ports/notion-api.ts";

// #251: where a page or a database of Notion sits in the Core's tree. The node ids are Dust's (`notion-<page>`,
// `notion-database-<database>`), and the parents go from the node up to its root, the node first (ADR-0042). Unlike
// Dust, which walks every node's parents up through Notion and caches them, the sync reaches each node from a root
// the Owner selected, so a node's parents are its own id before the parents of the node it was found under.

/** Where an object of Notion sits: a page, a database, a block of a page, the workspace's top, or somewhere else. */
export type ParentRef =
  | { kind: "workspace" }
  | { kind: "page"; nodeId: string }
  | { kind: "database"; nodeId: string }
  | { kind: "block"; blockId: string }
  | { kind: "unknown" };

/** The Core's limit of parents of a document (`UpsertDocumentRequest.parents`). */
const MAX_PARENTS = 64;

/** Notion's ids with their dashes and in small letters: Notion takes and gives both forms of the same id. */
function canonical(id: string): string {
  const hex = id.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return id.toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const pageNodeId = (id: string): string => `notion-${canonical(id)}`;
export const databaseNodeId = (id: string): string => `notion-database-${canonical(id)}`;

/** Notion's id of a node of the Core: the part after `notion-` or `notion-database-`. */
export const notionIdOf = (nodeId: string): string => nodeId.replace(/^notion-(?:database-)?/, "");

/** A row's parent is its database (through the table it is in, Notion's data source). */
export function parentOf(parent: NotionParent): ParentRef {
  switch (parent.type) {
    case "workspace":
      return { kind: "workspace" };
    case "page_id":
      return { kind: "page", nodeId: pageNodeId(parent.page_id) };
    case "database_id":
    case "data_source_id":
      return { kind: "database", nodeId: databaseNodeId(parent.database_id) };
    case "block_id":
      return { kind: "block", blockId: parent.block_id };
    default:
      return { kind: "unknown" };
  }
}

/**
 * The parents of `child` found under the node of `parents`: the child first. `undefined` past the Core's limit, or for
 * a child already among them (Notion's structure can loop), where the sync stops going down.
 */
export function childParents(child: string, parents: string[]): string[] | undefined {
  return parents.length + 1 > MAX_PARENTS || parents.includes(child) ? undefined : [child, ...parents];
}

type Candidate = {
  nodeId: string;
  kind: "page" | "database";
  title: string;
  /** Where it sits, a block already resolved to the page or database that holds it. */
  parent: Exclude<ParentRef, { kind: "block" }>;
};

/**
 * The roots among what the integration sees, by title: the objects at the top of the workspace, and those under
 * something the integration does not see (a page shared alone, as Dust's "unknown" parent). What sits under another
 * object it sees is reached from that one.
 */
export function rootsAmong(objects: Candidate[]): Omit<Candidate, "parent">[] {
  const seen = new Set(objects.map((each) => each.nodeId));
  return objects
    .filter(
      (each) => each.parent.kind === "workspace" || each.parent.kind === "unknown" || !seen.has(each.parent.nodeId),
    )
    .map(({ nodeId, kind, title }) => ({ nodeId, kind, title }))
    .sort(byTitle);
}

/** The order roots are listed in: by title, and by node id between two of the same title. */
export const byTitle = (a: { nodeId: string; title: string }, b: { nodeId: string; title: string }): number =>
  a.title.localeCompare(b.title) || a.nodeId.localeCompare(b.nodeId);
