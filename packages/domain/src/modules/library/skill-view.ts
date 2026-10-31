import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { findCollectionNames } from "./library.repo.ts";
import { listSkillUsers, type SkillRecord } from "./skills.repo.ts";
import { findActiveToolNames } from "./tools.repo.ts";

type Named = { id: string; name: string };

/** A Skill as Library → Skills shows it to an Owner. */
export type SkillView = {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
  version: number;
  archived: boolean;
  editedAt: Date;
  collections: Named[];
  /** The active Tools of its current version; one retired since is no longer shown, nor used. */
  tools: Named[];
  /** The agents whose current version uses it. */
  usedBy: Array<Named & { archived: boolean }>;
};

export async function skillViews(db: Db | Tx, auth: AuthContext, records: SkillRecord[]): Promise<SkillView[]> {
  const collectionNames = await findCollectionNames(db, auth, [
    ...new Set(records.flatMap((record) => record.current.collectionIds)),
  ]);
  const toolNames = await findActiveToolNames(db, auth, [
    ...new Set(records.flatMap((record) => record.current.toolIds)),
  ]);
  const users = await listSkillUsers(
    db,
    auth,
    records.map((record) => record.id),
  );
  const named = (ids: string[], names: Map<string, string>) =>
    ids.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [{ id, name }];
    });
  return records.map((record) => ({
    id: record.id,
    name: record.name,
    description: record.current.description,
    whenToUse: record.current.whenToUse,
    instructions: record.current.instructions,
    version: record.current.number,
    archived: record.status === "archived",
    editedAt: record.current.createdAt,
    collections: named(record.current.collectionIds, collectionNames),
    tools: named(record.current.toolIds, toolNames),
    usedBy: users.get(record.id) ?? [],
  }));
}

export async function skillView(db: Db | Tx, auth: AuthContext, record: SkillRecord): Promise<SkillView> {
  const [view] = await skillViews(db, auth, [record]);
  if (!view) throw new Error("skillViews returned fewer Skills than it received");
  return view;
}
