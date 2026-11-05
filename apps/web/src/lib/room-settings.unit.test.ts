import { expect, it } from "vitest";
import { settingsSectionOf } from "./room-settings.ts";

// fails if: old access and lifecycle addresses stop opening the settings destination
it.each([
  ["?panel=settings&section=access", "settings"],
  ["?panel=settings&section=leave", "settings"],
  ["?panel=settings&section=settings", "settings"],
  ["?panel=settings&section=collections", "collections"],
  ["?panel=settings&section=agents", "agents"],
  ["?panel=settings&section=tools", "tools"],
  ["?panel=settings", "people"],
  ["?panel=settings&section=unknown", "people"],
  ["?section=agents", null],
])("opens %s at %s", (search, expected) => {
  expect(settingsSectionOf(search)).toBe(expected);
});
