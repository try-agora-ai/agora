// Derived from the Dust connectors: connectors/src/connectors/google_drive/temporal/spreadsheets.ts (the tabs read one by
// one through the Sheets API, the cap of 50,000 rows), commit 8320e01b96ba8533f2771360004e50733a2682db.
// Copyright (c) 2022 Stanislas Polu. MIT License: see LICENSE-DUST next to package.json.

import type { Deps } from "../deps.ts";
import type { CoreUpsertRequest } from "../ports/core-client.ts";
import type { DriveApi } from "../ports/drive-api.ts";

// #253: a Google Sheet becomes text. Each tab is read by the Sheets API (which the `drive.readonly` scope allows), sent
// to the Core as a CSV and linearized there as any table (#249, ADR-0042): "Column: value" under a section with the
// header. Unlike Dust, which makes each tab a structured table and skips a sheet past 50,000 rows, the rows past
// 50,000 in the whole file are left out and the document is marked cut (D2 of epic #2: queries over tables wait for
// v2).

type Section = CoreUpsertRequest["sections"][number];

/** The most rows of a spreadsheet, across its tabs, that the sync reads (D2 of epic #2). */
const MAX_SHEET_ROWS = 50_000;

// The Core keeps a table's prefix to this many bytes (`MAX_PREFIX_BYTES` of rust/crates/core/src/extract/table.rs), so
// the splitter repeats it in each chunk without passing half of one.
const MAX_PREFIX_BYTES = 96;
const ELLIPSIS = "…";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The rows as CSV, separated by commas. A value with a comma, a semicolon, a tab, a quote or a line break is quoted:
 * the Core takes as the separator whichever of those the header has most of, outside quotes.
 */
export function csvOf(rows: string[][]): string {
  const field = (value: string) => (/[,;\t"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  return rows.map((row) => `${row.map(field).join(",")}\n`).join("");
}

/** `text` cut to at most `max` UTF-8 bytes with an ellipsis, on a character's boundary, as the Core cuts a prefix. */
function cutPrefix(text: string, max: number): string {
  const bytes = encoder.encode(text);
  if (bytes.byteLength <= max) return text;
  let end = max - encoder.encode(ELLIPSIS).byteLength;
  // A continuation byte (10xxxxxx) belongs to the character that started before it.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return `${decoder.decode(bytes.subarray(0, end))}${ELLIPSIS}`;
}

/**
 * A tab's sections from the Core, with the tab's name before the header of its first one, "Tab: a | b", as the Core
 * writes a sheet's prefix: a value found in the second tab says which tab it is in.
 */
export function underTab(tab: string, sections: Section[]): Section[] {
  const [header, ...rows] = sections;
  if (header === undefined) return [];
  const prefix = header.prefix == null ? tab : `${tab}: ${header.prefix}`;
  return [{ ...header, prefix: cutPrefix(prefix, MAX_PREFIX_BYTES) }, ...rows];
}

/** A spreadsheet's text, tab after tab, or why there is none: no tab with text, or the Core's failure. */
export type SheetText =
  | { ok: true; sections: Section[]; cut: boolean }
  | { ok: false; code: "no_extractable_text" | "core_unavailable" };

/**
 * Every tab of the spreadsheet, in order, up to 50,000 rows in all: each tab asks for one row more than is left, so a
 * row past the cap marks the document cut. A tab with no rows under its header adds nothing.
 */
export async function sheetText(deps: Pick<Deps, "core">, api: DriveApi, spreadsheetId: string): Promise<SheetText> {
  const sections: Section[] = [];
  let cut = false;
  let rowsLeft = MAX_SHEET_ROWS;
  for (const tab of await api.sheetTabs(spreadsheetId)) {
    // The header, the rows left, and one more to know whether the tab goes past them.
    const rows = await api.sheetRows(spreadsheetId, tab.title, rowsLeft + 2);
    if (rows.length <= 1) continue;
    if (rowsLeft === 0 || rows.length > rowsLeft + 1) cut = true;
    if (rowsLeft === 0) break;
    const kept = rows.slice(0, rowsLeft + 1);
    rowsLeft -= kept.length - 1;
    const extracted = await deps.core.extractText("csv", encoder.encode(csvOf(kept)));
    if (!extracted.ok) {
      // A tab the Core reads no text of, or cannot read, adds nothing; the others are still read.
      if (extracted.error.code === "no_extractable_text" || extracted.error.code === "file_unreadable") continue;
      return { ok: false, code: "core_unavailable" };
    }
    cut ||= extracted.value.truncated;
    sections.push(...underTab(tab.title, extracted.value.sections));
  }
  return sections.length === 0 ? { ok: false, code: "no_extractable_text" } : { ok: true, sections, cut };
}
