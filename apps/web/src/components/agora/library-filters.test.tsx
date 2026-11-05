import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { CatalogDialog } from "./catalog-dialog.tsx";
import { LibraryFilters } from "./library-filters.tsx";

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

const TRANSPARENT = "rgba(0, 0, 0, 0)";
const noop = () => undefined;

// #888: the outline around the icon is the field. A background on the inner input paints a second field inside it, and
// the shadcn Input brings one in the dark theme only.
const searches = {
  "the search of a Library list": () => (
    <LibraryFilters query="" onQuery={noop} placeholder="Search tools…" searchLabel="Search" />
  ),
  "the search of a catalog dialog": () => (
    <CatalogDialog
      title="Add tools"
      description="The tools of the workspace"
      searchLabel="Search"
      searchPlaceholder="Search tools…"
      query=""
      onQueryChange={noop}
      onClose={noop}
    >
      <p>The catalog</p>
    </CatalogDialog>
  ),
};

// fails if: the inner input of the search draws its own background inside the outline, in either theme
it.each(
  Object.entries(searches).flatMap(([name, search]) => [
    { name, search, theme: "dark" },
    { name, search, theme: "light" },
  ]),
)("$name has no background of its own in the $theme theme", ({ search, theme }) => {
  applyAppStyles();
  document.documentElement.dataset.theme = theme;
  render(search());

  expect(getComputedStyle(screen.getByRole("searchbox", { name: "Search" })).backgroundColor).toBe(TRANSPARENT);
});
