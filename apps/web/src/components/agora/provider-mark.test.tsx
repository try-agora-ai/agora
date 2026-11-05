import { existsSync } from "node:fs";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { applyAppStyles } from "@/testing/styles.ts";
import { AddConnectionDialog } from "./add-connection-dialog.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { SourceIcon } from "./source-icon.tsx";

const LOGOS = [
  ["notion", "/assets/providers/notion.svg"],
  ["google_drive", "/assets/providers/google-drive.png"],
] as const;

// fails if: a provider of Connections goes back to a drawn mark, or points at a logo the web does not serve
it.each(LOGOS)("the mark of %s is its real logo, decorative", (provider, logo) => {
  const { container } = render(<ProviderMark provider={provider} />);

  const image = container.querySelector(`[data-provider="${provider}"] img`);
  expect(image?.getAttribute("src")).toBe(logo);
  expect(image?.getAttribute("alt")).toBe("");
  expect(container.textContent).toBe("");
  expect(existsSync(`public${logo}`)).toBe(true);
});

// fails if: Files, which is ours, takes a logo of the folder of providers
it("the mark of Files keeps its own icon", () => {
  const { container } = render(<ProviderMark provider="files" />);

  expect(container.querySelector('[data-provider="files"] svg')).not.toBeNull();
  expect(container.querySelector("img")).toBeNull();
});

// fails if: a citation of Notion or Google Drive keeps the letter or the triangle instead of the logo of the provider
it.each(LOGOS)("the source icon of %s is the logo of the provider", (source, logo) => {
  const { container } = render(<SourceIcon source={source} />);

  expect(container.querySelector(`[data-source="${source}"] img`)?.getAttribute("src")).toBe(logo);
  expect(container.querySelector("svg")).toBeNull();
  expect(container.textContent).toBe("");
});

// fails if: a file cited takes a provider's logo
it("the source icon of a file keeps its own icon", () => {
  const { container } = render(<SourceIcon source="file" />);

  expect(container.querySelector('[data-source="file"] svg')).not.toBeNull();
  expect(container.querySelector("img")).toBeNull();
});

// fails if: a card of Add connections measures other than the 24 px of Add tools' catalog, or differs from another
it("every card of Add connections shows its mark at the 24 px of Add tools", () => {
  applyAppStyles();
  const { baseElement } = render(
    <AddConnectionDialog
      choices={[
        { kind: "notion", connection: undefined, ready: false },
        { kind: "google_drive", connection: undefined, ready: false },
      ]}
      onClose={vi.fn()}
      onAuthorize={vi.fn()}
      onOpenConnection={vi.fn()}
      onOpenFiles={vi.fn()}
    />,
  );

  const marks = Array.from(baseElement.querySelectorAll("[data-provider]"));
  expect(marks.map((mark) => mark.getAttribute("data-provider"))).toEqual(["notion", "google_drive", "files"]);
  expect(marks.map((mark) => getComputedStyle(mark).width)).toEqual([
    "calc(var(--spacing) * 6)",
    "calc(var(--spacing) * 6)",
    "calc(var(--spacing) * 6)",
  ]);
});
