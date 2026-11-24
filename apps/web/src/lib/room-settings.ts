/**
 * The sections of Room settings (#420), in their order; Tools since #422. #1294: Calls, only where the Room shows its
 * calls.
 */
export const SETTINGS_SECTIONS = ["people", "agents", "collections", "tools", "calls", "settings"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
/**
 * The sections whose Add opens a step in their place (#421). #758 (ADR-0082): Knowledge has none, the agents bring
 * the Room's Collections.
 */
export type SettingsStep = Extract<SettingsSection, "people" | "agents">;

/** The section `?panel=settings&section=<section>` opens, People when it names none; `null` without the panel. */
export function settingsSectionOf(search: string): SettingsSection | null {
  const query = new URLSearchParams(search);
  if (query.get("panel") !== "settings") return null;
  const section = query.get("section");
  if (section === "access" || section === "leave") return "settings";
  return SETTINGS_SECTIONS.find((known) => known === section) ?? "people";
}

/** Puts the open section in the address, or takes the panel out of it, without a new entry in the history. */
export function showSettingsSection(section: SettingsSection | null) {
  const query = new URLSearchParams(window.location.search);
  query.delete("panel");
  query.delete("section");
  if (section !== null) {
    query.set("panel", "settings");
    query.set("section", section);
  }
  const search = query.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
  );
}
