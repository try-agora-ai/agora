import { type CollectionDigestResponse, toPublicId } from "@agora/contracts";
import type { CollectionDigestView } from "@agora/domain";
import { toDerivedMemoryDto } from "./memory-propagation.dto.ts";

export function toCollectionDigestDto(digest: CollectionDigestView): CollectionDigestResponse["digests"][number] {
  return {
    weekStart: digest.weekStart,
    entries: digest.entries.map((entry) => {
      const versionId = toPublicId("memoryDerivativeVersion", entry.versionId);
      if (entry.kind === "withdrawn") return { kind: entry.kind, versionId, memory: null };
      if (!entry.memory) throw new Error("A current digest entry requires an authorized source");
      return { kind: entry.kind, versionId, memory: toDerivedMemoryDto(entry.memory) };
    }),
  };
}
