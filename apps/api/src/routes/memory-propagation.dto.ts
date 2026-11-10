import { type DerivedMemory, toPublicId } from "@agora/contracts";
import type { DerivedMemoryView } from "@agora/domain";

export function toDerivedMemoryDto(item: DerivedMemoryView): DerivedMemory {
  return {
    derivativeId: toPublicId("memoryDerivative", item.derivativeId),
    versionId: toPublicId("memoryDerivativeVersion", item.versionId),
    roomId: toPublicId("room", item.roomId),
    collectionId: toPublicId("collection", item.collectionId),
    memoryId: toPublicId("memory", item.memoryId),
    memoryVersionId: toPublicId("memory", item.memoryVersionId),
    statement: item.statement,
    rationale: item.rationale,
    operationAuthor: item.operationAuthor,
    sources: item.sources.map((source) => {
      const base = { seq: source.seq, at: source.at };
      if (source.authorType === "system") return { ...base, authorType: "system", authorId: null };
      if (!source.authorId) throw new Error("A primary author id is missing");
      if (source.authorType === "user")
        return { ...base, authorType: "user", authorId: toPublicId("user", source.authorId) };
      return { ...base, authorType: "agent", authorId: toPublicId("agent", source.authorId) };
    }),
  };
}
