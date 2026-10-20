import { toPublicId } from "@agora/contracts";
import type { Deps } from "../deps.ts";
import type { CoreUpsertRequest } from "../ports/core-client.ts";
import { MAX_TEXT_BYTES, utf8Boundary } from "./ceiling.ts";
import { sectionsOf } from "./sections.ts";

// The text of a file of a type the Library takes: a file sent to it (#246, #249) or one of Google Drive (#253).

/** The types of file whose text the Library reads. */
export type FileKind = "md" | "txt" | "pdf" | "docx" | "pptx" | "csv";

type Section = CoreUpsertRequest["sections"][number];

/** The text of a file, cut at the ceiling, or why there is none: the file's own reason, or the Core's failure. */
export type FileText =
  | { ok: true; sections: Section[]; cut: boolean }
  | { ok: false; code: "not_text" | "core_unavailable" }
  | { ok: false; code: "no_extractable_text" | "file_unreadable" };

/**
 * MD and TXT are read here, and must be UTF-8; the Core extracts the rest (#249), already cut at its ceilings of text
 * and of rows, the same 2 MB as here (ADR-0042).
 */
export async function fileText(
  deps: Pick<Deps, "core" | "logger">,
  input: { workspaceId: string; kind: FileKind; bytes: Uint8Array },
): Promise<FileText> {
  if (input.kind !== "md" && input.kind !== "txt") {
    const extracted = await deps.core.extractText(input.kind, input.bytes);
    if (extracted.ok) return { ok: true, sections: extracted.value.sections, cut: extracted.value.truncated };
    const { code } = extracted.error;
    if (code === "no_extractable_text" || code === "file_unreadable") return { ok: false, code };
    // ADR-0014: the code only; the Core's answer never carries the file, but the name stays out too.
    deps.logger.warn("file extraction failed", { workspaceId: toPublicId("workspace", input.workspaceId), code });
    return { ok: false, code: "core_unavailable" };
  }
  const whole = decodeText(input.bytes);
  if (whole === undefined) return { ok: false, code: "not_text" };
  const cut = input.bytes.byteLength > MAX_TEXT_BYTES;
  const text = cut ? decodeText(input.bytes.subarray(0, utf8Boundary(input.bytes, MAX_TEXT_BYTES))) : whole;
  if (text === undefined) throw new Error("A cut at a character's boundary is not UTF-8");
  return { ok: true, sections: sectionsOf(input.kind, text), cut };
}

function decodeText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
