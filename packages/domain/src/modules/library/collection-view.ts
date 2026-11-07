import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canMaintainCollection, canManageLibrary } from "../policy/index.ts";
import type { CollectionItemRecord, CollectionRecord } from "./library.repo.ts";

/** A Collection as the person asking sees it. */
export type CollectionView = {
  id: string;
  name: string;
  description: string;
  audience: string;
  items: CollectionItemRecord[];
  createdAt: Date;
  /** Whether the person may edit its name/description and manage access (ADR-0101). */
  canManage: boolean;
  canManageContent: boolean;
  /** #946: the workspace's Company: it cannot be restricted, renamed or removed. */
  isCompany: boolean;
  maintainers: Array<{ id: string; name: string }>;
};

export const toCollectionView = (
  record: CollectionRecord,
  items: CollectionItemRecord[],
  role: WorkspaceRole,
  isMaintainer = false,
  maintainers: Array<{ id: string; name: string }> = [],
): CollectionView => ({
  id: record.id,
  name: record.name,
  description: record.description,
  audience: record.audience,
  items,
  createdAt: record.createdAt,
  canManage: canMaintainCollection({ role }, { isMaintainer }),
  canManageContent: canManageLibrary({ role }),
  isCompany: record.isCompany,
  maintainers,
});
