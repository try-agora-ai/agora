import { toPublicId } from "@agora/contracts";

export const toMissingKnowledgeAccessDto = (missing: {
  userId: string;
  name: string;
  collections: Array<{ id: string; name: string }>;
  hiddenCollectionCount: number;
}) => ({
  userId: toPublicId("user", missing.userId),
  name: missing.name,
  collections: missing.collections.map((collection) => ({
    id: toPublicId("collection", collection.id),
    name: collection.name,
  })),
  hiddenCollectionCount: missing.hiddenCollectionCount,
});
