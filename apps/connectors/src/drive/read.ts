// Derived from the Dust connectors: connectors/src/connectors/google_drive/temporal/utils.ts (getInternalId: the node
// id `gdrive-<id>`) and temporal/file/handle_google_drive_export.ts (a Doc or Slides exported as text, the export too
// large skipped), commit 8320e01b96ba8533f2771360004e50733a2682db. Copyright (c) 2022 Stanislas Polu. MIT License:
// see LICENSE-DUST next to package.json.

import type { Deps } from "../deps.ts";
import type { CoreUpsertRequest } from "../ports/core-client.ts";
import { type DriveApi, DriveApiError, type DriveFile, type DriveList } from "../ports/drive-api.ts";
import { type FileKind, fileText } from "../text/file-text.ts";
import { sectionsOf } from "../text/sections.ts";
import { type DriveFileKind, driveItemOf, type SkipReason } from "./file-types.ts";
import { sheetText } from "./sheets.ts";

// #253: what the sync reads of Google Drive. A shared drive or a folder gives its document, a node of the tree
// without text, and what it holds: the folders to go into, the files to read and the files to skip, with the reason.
// A file gives its document, with its text read by its type.

/** A document as the Core takes it, without where it goes (the workspace and the data source are the connector's). */
export type DriveDocument = Omit<CoreUpsertRequest, "workspace_id" | "data_source_id">;

/** A node found in a folder: a folder or a file, not read yet, or a file to skip with the reason. */
export type FoundNode = {
  nodeId: string;
  kind: "folder" | "file";
  skipReason?: SkipReason | undefined;
  /** #298: the name of a file to skip, which the Connection's page lists. */
  skippedName?: string | undefined;
};

const NODE_PREFIX = "gdrive-";

/** The node of a file, a folder or a shared drive in the Core's tree, as in Dust. */
export const driveNodeId = (driveId: string): string => `${NODE_PREFIX}${driveId}`;

/** The id in Drive of a node of the tree. */
export const driveIdOf = (nodeId: string): string => nodeId.slice(NODE_PREFIX.length);

/** Every item of a list of Drive, page after page, to its last one. */
async function all<T>(next: (pageToken: string | undefined) => Promise<DriveList<T>>): Promise<T[]> {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await next(pageToken);
    items.push(...page.items);
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return items;
}

// The Core takes a title of at most 1,024 characters; Drive allows longer names.
const MAX_TITLE_LENGTH = 1_024;

/** The name as the document's title, cut to what the Core takes, without splitting a character in two. */
const titleOf = (name: string): string =>
  name.length <= MAX_TITLE_LENGTH ? name : name.slice(0, MAX_TITLE_LENGTH).replace(/[\uD800-\uDBFF]$/, "");

const updatedAt = (time: string | undefined): number => {
  const ms = Date.parse(time ?? "");
  return Number.isNaN(ms) ? 0 : ms;
};

/** #254: Drive's version of a file, its `modifiedTime`; null when Drive gives none. */
export const versionOf = (time: string | undefined): Date | null => {
  const ms = updatedAt(time);
  return ms === 0 ? null : new Date(ms);
};

/**
 * The roots the account sees, by title (Library → Connections): the folders at the top of its My Drive, the folders
 * shared with it, and its shared drives. A folder found twice shows once.
 */
export async function listDriveRoots(
  api: DriveApi,
): Promise<{ nodeId: string; kind: "folder" | "shared_drive"; title: string }[]> {
  const folders = [
    ...(await all((token) => api.myDriveFolders(token))),
    ...(await all((token) => api.sharedFolders(token))),
  ];
  const drives = await all((token) => api.sharedDrives(token));
  const roots = new Map<string, { nodeId: string; kind: "folder" | "shared_drive"; title: string }>();
  for (const folder of folders)
    roots.set(folder.id, { nodeId: driveNodeId(folder.id), kind: "folder", title: folder.name });
  for (const drive of drives)
    roots.set(drive.id, { nodeId: driveNodeId(drive.id), kind: "shared_drive", title: drive.name });
  return [...roots.values()].sort((a, b) => a.title.localeCompare(b.title) || a.nodeId.localeCompare(b.nodeId));
}

/**
 * #298: the folders a shared drive or a folder holds, by title: what the choice of what to sync shows under it, as the
 * account sees it now. A folder is listed in its own drive, which Drive gives with the folder.
 */
export async function listFolderChildren(
  api: DriveApi,
  node: { nodeId: string; kind: "folder" | "shared_drive" },
): Promise<{ nodeId: string; kind: "folder"; title: string }[]> {
  const id = driveIdOf(node.nodeId);
  const driveId = node.kind === "shared_drive" ? id : (await api.file(id)).driveId;
  const items = await all((token) => api.children(id, driveId, token));
  return items
    .filter((item) => {
      const kind = driveItemOf(item);
      return "kind" in kind && kind.kind === "folder";
    })
    .map((folder) => ({ nodeId: driveNodeId(folder.id), kind: "folder" as const, title: folder.name }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.nodeId.localeCompare(b.nodeId));
}

/** What a folder holds, each item as the sync takes it. */
function foundIn(children: DriveFile[]): FoundNode[] {
  return children.map((child) => {
    const item = driveItemOf(child);
    const nodeId = driveNodeId(child.id);
    if ("skip" in item) return { nodeId, kind: "file", skipReason: item.skip, skippedName: titleOf(child.name) };
    return { nodeId, kind: item.kind === "folder" ? "folder" : "file" };
  });
}

/**
 * A shared drive or a folder: its document, a node of the tree without text, and what it holds. A folder in the trash
 * is not found.
 */
export async function readFolder(
  api: DriveApi,
  node: { nodeId: string; kind: "shared_drive" | "folder"; parents: string[] },
): Promise<{ document: DriveDocument; found: FoundNode[]; modifiedTime: Date | null }> {
  const id = driveIdOf(node.nodeId);
  const folder =
    node.kind === "shared_drive"
      ? {
          ...(await api.sharedDrive(id)),
          webViewLink: `https://drive.google.com/drive/folders/${id}`,
          // A shared drive's id is also the id of its top folder: what it holds is listed in it.
          driveId: id,
          trashed: false,
        }
      : await api.file(id);
  if (folder.trashed) throw new DriveApiError("not_found", "The folder is in the trash");
  return {
    document: {
      document_id: node.nodeId,
      kind: node.kind,
      title: titleOf(folder.name),
      parents: node.parents,
      sections: [],
      source_url: folder.webViewLink ?? null,
      updated_at_ms: "modifiedTime" in folder ? updatedAt(folder.modifiedTime) : 0,
    },
    found: foundIn(await all((token) => api.children(id, folder.driveId, token))),
    modifiedTime: "modifiedTime" in folder ? versionOf(folder.modifiedTime) : null,
  };
}

/**
 * A file's text: its sections and whether they were cut, at Drive's version `modifiedTime`; the reason to skip it; why
 * there is none; or, #254, that Drive still has the version the sync took to the Core last, whose text is not read
 * again.
 */
export type FileRead =
  | { ok: true; document: DriveDocument; cut: boolean; modifiedTime: Date | null }
  | { ok: true; unchanged: true; modifiedTime: Date }
  | { ok: false; skip: SkipReason; name: string; modifiedTime: Date | null }
  | { ok: false; failure: "no_extractable_text" | "file_unreadable" | "not_text" | "core_unavailable" };

const DOWNLOADED: Record<Exclude<DriveFileKind, "google_doc" | "google_slides" | "google_sheet">, FileKind> = {
  pdf: "pdf",
  docx: "docx",
  pptx: "pptx",
  csv: "csv",
  md: "md",
  txt: "txt",
};

/** The text of a file by its type: a Doc exported as Markdown, Slides as text, a Sheet tab by tab, the rest downloaded. */
async function textOf(
  deps: Pick<Deps, "core" | "logger">,
  api: DriveApi,
  workspaceId: string,
  file: DriveFile,
  kind: DriveFileKind,
) {
  switch (kind) {
    case "google_doc":
      return {
        ok: true as const,
        sections: sectionsOf("md", await api.exportText(file.id, "text/markdown")),
        cut: false,
      };
    case "google_slides":
      return {
        ok: true as const,
        sections: sectionsOf("txt", await api.exportText(file.id, "text/plain")),
        cut: false,
      };
    case "google_sheet":
      return sheetText(deps, api, file.id);
    default:
      return fileText(deps, { workspaceId, kind: DOWNLOADED[kind], bytes: await api.download(file.id) });
  }
}

/**
 * A file: its document, with the text of its type. Its metadata is read again, so a file that changed since its folder
 * was listed is taken as it is now: one in the trash is not found, one now of a type or a size the sync does not read
 * is skipped. A Doc or Slides past what Google exports is skipped as too large. #254: a file still at the version
 * `version`, the one the sync took to the Core last, is not read again (moved, or shared, it kept its text).
 */
export async function readFile(
  deps: Pick<Deps, "core" | "logger">,
  api: DriveApi,
  node: { workspaceId: string; nodeId: string; parents: string[]; version?: Date | null | undefined },
): Promise<FileRead> {
  const file = await api.file(driveIdOf(node.nodeId));
  if (file.trashed) throw new DriveApiError("not_found", "The file is in the trash");
  const modifiedTime = versionOf(file.modifiedTime);
  const item = driveItemOf(file);
  const name = titleOf(file.name);
  if ("skip" in item) return { ok: false, skip: item.skip, name, modifiedTime };
  // A file that became a folder (a shortcut replaced, say) is not one the sync reads as a file.
  if (item.kind === "folder") return { ok: false, skip: "unsupported_type", name, modifiedTime };
  if (modifiedTime !== null && modifiedTime.getTime() === node.version?.getTime()) {
    return { ok: true, unchanged: true, modifiedTime };
  }
  let text: Awaited<ReturnType<typeof textOf>>;
  try {
    text = await textOf(deps, api, node.workspaceId, file, item.kind);
  } catch (error) {
    if (error instanceof DriveApiError && error.code === "too_large") {
      return { ok: false, skip: "too_large", name, modifiedTime };
    }
    throw error;
  }
  if (!text.ok) return { ok: false, failure: text.code };
  return {
    ok: true,
    modifiedTime,
    cut: text.cut,
    document: {
      document_id: node.nodeId,
      kind: "file",
      title: titleOf(file.name),
      parents: node.parents,
      sections: text.sections,
      source_url: file.webViewLink ?? null,
      updated_at_ms: updatedAt(file.modifiedTime),
    },
  };
}
