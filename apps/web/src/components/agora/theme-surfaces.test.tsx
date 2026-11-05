import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import { applyAppStyles } from "@/testing/styles.ts";
import { DialogSurface } from "./dialog-surface.tsx";
import { SheetSurface } from "./sheet-surface.tsx";

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

// fails if: a dark dialog or sheet uses the light text color to wash out the page behind it.
it.each([
  ["light dialog", false, DialogSurface],
  ["dark dialog", true, DialogSurface],
  ["light sheet", false, SheetSurface],
  ["dark sheet", true, SheetSurface],
] as const)("%s shades the page independently from its text color", (_, dark, Surface) => {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  applyAppStyles();
  render(
    <Dialog open>
      <Surface aria-describedby={undefined}>
        <DialogTitle>Details</DialogTitle>
      </Surface>
    </Dialog>,
  );
  expect(screen.getByRole("dialog", { name: "Details" })).toBeVisible();
  const overlay = document.querySelector('[data-slot="dialog-overlay"]');
  if (!overlay) throw new Error("Missing dialog backdrop");
  expect(getComputedStyle(overlay).backgroundColor).toContain("var(--scrim)");
  expect(getComputedStyle(document.documentElement).getPropertyValue("--scrim").trim()).toBe("#000000");
});
