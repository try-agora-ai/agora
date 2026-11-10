import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { getCollection } from "../library/index.ts";
import type { PropagationDeps } from "./propagate-memory.ts";
import { readCollectionMemory } from "./read-derived-memory.ts";

/** ADR-0116: the normal Collection view serves editorial content and currently authorized derived references. */
export async function getCollectionWithMemory(deps: PropagationDeps, auth: AuthContext, collectionId: string) {
  const collection = await getCollection(deps, auth, collectionId);
  if (!collection.ok) return collection;
  const memory = await readCollectionMemory(deps, auth, { collectionId });
  if (!memory.ok) return err({ code: "collection_not_found" } as const);
  return ok({ ...collection.value, memory: memory.value });
}
