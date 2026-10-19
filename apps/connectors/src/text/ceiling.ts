import type { CoreUpsertRequest } from "../ports/core-client.ts";

type Section = CoreUpsertRequest["sections"][number];

/**
 * The ceiling of a document's text, in UTF-8 bytes: about 2 MB of extracted text per document (D2 of epic #2), the
 * Core's own default (ADR-0042). It is also what keeps an upsert under the Core's 64 MiB body: JSON escapes a byte of
 * text into at most six (`\u0001`), so 12 MB at worst (ADR-0046).
 */
export const MAX_TEXT_BYTES = 2_000_000;

/** The end of the longest prefix of at most `max` bytes that does not split a character. */
export function utf8Boundary(bytes: Uint8Array, max: number): number {
  if (max >= bytes.byteLength) return bytes.byteLength;
  let end = max;
  // A continuation byte (10xxxxxx) belongs to the character that started before it.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return end;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** `text` cut to at most `max` UTF-8 bytes, at a character's boundary. */
function cutText(text: string, max: number): string {
  const bytes = encoder.encode(text);
  return decoder.decode(bytes.subarray(0, utf8Boundary(bytes, max)));
}

/**
 * The sections up to the ceiling, counted as the Core counts them: the prefix and the text of each, in reading order.
 * The section that crosses it is cut at a character's boundary, and the ones after it are left out.
 */
export function cutSections(sections: Section[], maxBytes: number): { sections: Section[]; cut: boolean } {
  const kept: Section[] = [];
  let left = maxBytes;
  for (const section of sections) {
    const prefix = section.prefix ?? "";
    const content = section.content ?? "";
    const size = encoder.encode(prefix).byteLength + encoder.encode(content).byteLength;
    if (size <= left) {
      kept.push(section);
      left -= size;
      continue;
    }
    const cutPrefix = cutText(prefix, left);
    const cutContent = cutText(content, left - encoder.encode(cutPrefix).byteLength);
    kept.push({ ...section, ...(section.prefix == null ? {} : { prefix: cutPrefix }), content: cutContent });
    return { sections: kept, cut: true };
  }
  return { sections: kept, cut: false };
}
