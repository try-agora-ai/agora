import { z } from "zod";
import {
  AgentId,
  CollectionId,
  MemoryDerivativeId,
  MemoryDerivativeVersionId,
  MemoryId,
  RoomId,
  UserId,
} from "./ids.ts";

export const MemoryPropagationBody = z.strictObject({
  roomId: RoomId,
  collectionId: CollectionId,
  viaCollectionId: CollectionId.optional(),
});
export const MemoryPropagationResponse = z.strictObject({ configured: z.boolean() });
export const DerivedMemoryParam = z.strictObject({
  collectionId: CollectionId,
  derivativeId: MemoryDerivativeId,
  versionId: MemoryDerivativeVersionId,
});
export const DerivedMemoryCollectionParam = z.strictObject({ collectionId: CollectionId });
export const DerivedMemoryQuery = z.strictObject({ query: z.string().max(500).optional() });
const DerivedMemorySource = z.discriminatedUnion("authorType", [
  z.strictObject({
    seq: z.number().int().positive(),
    at: z.iso.datetime(),
    authorType: z.literal("user"),
    authorId: UserId,
  }),
  z.strictObject({
    seq: z.number().int().positive(),
    at: z.iso.datetime(),
    authorType: z.literal("agent"),
    authorId: AgentId,
  }),
  z.strictObject({
    seq: z.number().int().positive(),
    at: z.iso.datetime(),
    authorType: z.literal("system"),
    authorId: z.null(),
  }),
]);
export const DerivedMemory = z.strictObject({
  derivativeId: MemoryDerivativeId,
  versionId: MemoryDerivativeVersionId,
  collectionId: CollectionId,
  roomId: RoomId,
  memoryId: MemoryId,
  memoryVersionId: MemoryId,
  statement: z.string(),
  rationale: z.string().nullable(),
  operationAuthor: z.literal("system"),
  sources: z.array(DerivedMemorySource).min(1),
});
export type DerivedMemory = z.infer<typeof DerivedMemory>;
export const DerivedMemoryResponse = z.strictObject({ items: z.array(DerivedMemory) });
