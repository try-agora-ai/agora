import { StoredMemoryCitation } from "@agora/contracts";
import type { RetrievedSource } from "@agora/domain";
import { z } from "zod";

type LibrarySource = Exclude<RetrievedSource, { sourceKind: "room_memory" }>;
const MemorySource = StoredMemoryCitation.omit({ number: true }).extend({ ref: z.string() });

const SOURCE_KINDS: unknown[] = ["notion", "google_drive", "file"] satisfies LibrarySource["sourceKind"][];

const isText = (value: unknown) => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";
// #307: absent in the sources of a reply generated before G2 labelled them.
const isTextsOrAbsent = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(isText));

/** Sources as `postReply` takes them: every field of `RetrievedSource`, so the type says only what was checked. */
export function isRetrievedSources(value: unknown): value is RetrievedSource[] {
  return (
    Array.isArray(value) &&
    value.every((source: unknown) => {
      if (typeof source !== "object" || source === null) return false;
      if (Reflect.get(source, "sourceKind") === "room_memory") return MemorySource.safeParse(source).success;
      const field = (name: keyof LibrarySource) => Reflect.get(source, name);
      return (
        isText(field("ref")) &&
        SOURCE_KINDS.includes(field("sourceKind")) &&
        isText(field("title")) &&
        isTextOrNull(field("sourceUrl")) &&
        isTextOrNull(field("fileId")) &&
        isText(field("snippet")) &&
        isText(field("documentId")) &&
        isText(field("dataSourceId")) &&
        isTextsOrAbsent(field("collectionIds")) &&
        isTextsOrAbsent(field("parents"))
      );
    })
  );
}
