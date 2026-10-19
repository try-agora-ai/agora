import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canManageLibrary } from "../policy/index.ts";
import type { CollectionItemRecord, CollectionRecord } from "./library.repo.ts";

/** A Collection as the person asking sees it. */
export type CollectionView = {
  id: string;
  name: string;
  items: CollectionItemRecord[];
  createdAt: Date;
  /** Whether the person may rename it, change its items, grant access to it and remove it. */
  canManage: boolean;
};

export const toCollectionView = (
  record: CollectionRecord,
  items: CollectionItemRecord[],
  role: WorkspaceRole,
): CollectionView => ({
  id: record.id,
  name: record.name,
  items,
  createdAt: record.createdAt,
  canManage: canManageLibrary({ role }),
});
