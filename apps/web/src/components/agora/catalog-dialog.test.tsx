import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it } from "vitest";
import { CatalogDialog } from "./catalog-dialog.tsx";

// #717: the catalog dialog of the Library's "Add …"; #740: with filters under the search and a footer under the list,
// both optional, so Add tools stays as it was.

function Catalog(props: Partial<ComponentProps<typeof CatalogDialog>>) {
  return (
    <CatalogDialog
      title="Add capabilities"
      description="Skills and Tools of the workspace"
      searchLabel="Search capabilities"
      searchPlaceholder="Search capabilities…"
      query=""
      onQueryChange={() => undefined}
      onClose={() => undefined}
      {...props}
    >
      <p>The catalog</p>
    </CatalogDialog>
  );
}

const footer = () => document.querySelector('[data-slot="catalog-footer"]');

// fails if: the search does not hand what is typed to its owner, or the X does not close the dialog
it("hands the search to its owner and closes from its X", () => {
  const typed: string[] = [];
  let closed = 0;
  render(<Catalog onQueryChange={(query) => typed.push(query)} onClose={() => closed++} />);

  const dialog = screen.getByRole("dialog", { name: "Add capabilities" });
  fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search capabilities" }), {
    target: { value: "notes" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

  expect(typed).toEqual(["notes"]);
  expect(closed).toBe(1);
});

// fails if: a catalog without filters nor a footer, as Add tools, gains an empty row or an empty footer
it("without filters nor a footer, shows neither", () => {
  render(<Catalog />);

  expect(screen.getByText("The catalog")).toBeVisible();
  expect(screen.queryByRole("group", { name: "Filters" })).toBeNull();
  expect(footer()).toBeNull();
});

// fails if: the filters do not show as a named group under the search, or the footer does not hold what it is given
it("shows the filters as a group and the footer under the list", () => {
  render(
    <Catalog
      filters={
        <button type="button" aria-pressed>
          All
        </button>
      }
      footer={<button type="button">Add capabilities (2)</button>}
    />,
  );

  const filters = screen.getByRole("group", { name: "Filters" });
  expect(within(filters).getByRole("button", { name: "All" })).toBeVisible();
  const foot = footer();
  if (!(foot instanceof HTMLElement)) throw new Error("The dialog has no footer");
  expect(within(foot).getByRole("button", { name: "Add capabilities (2)" })).toBeVisible();
});
