import { existsSync } from "node:fs";
import { render } from "@testing-library/react";
import { Files, Server } from "lucide-react";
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

const markOf = (container: HTMLElement) => {
  const mark = container.querySelector("[data-provider]");
  if (!mark) throw new Error("No mark");
  return mark;
};

// fails if: a provider shows another's logo, icon or letter, or two of them at once
it.each([
  ["notion", "/assets/providers/notion.svg", "", 0],
  ["google_drive", "/assets/providers/google-drive.png", "", 0],
  ["files", undefined, "", 1],
  ["linear", undefined, "L", 0],
  ["mcp_server", undefined, "", 1],
] as const)("the mark of %s shows only what is its own", (provider, logo, letter, icons) => {
  const { container } = render(<ProviderMark provider={provider} />);

  expect(markOf(container).querySelector("img")?.getAttribute("src")).toBe(logo);
  expect(markOf(container).textContent).toBe(letter);
  expect(markOf(container).querySelectorAll("svg")).toHaveLength(icons);
});

// fails if: Files and an MCP server swap icons, or one takes the other's
it.each([
  ["files", <Files key="files" />],
  ["mcp_server", <Server key="server" />],
] as const)("the icon of %s is its own drawing", (provider, drawing) => {
  const { container } = render(<ProviderMark provider={provider} />);
  const { container: expected } = render(drawing);

  expect(markOf(container).querySelector("svg")?.innerHTML).toBe(expected.querySelector("svg")?.innerHTML);
});

// fails if: a size stops measuring what it declares, or leaving it out stops being the 40 px of the lists
it.each([
  [undefined, "calc(var(--spacing) * 10)"],
  ["default", "calc(var(--spacing) * 10)"],
  ["small", "calc(var(--spacing) * 8)"],
  ["catalog", "calc(var(--spacing) * 6)"],
] as const)("a mark of size %s measures %s", (size, width) => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider="notion" size={size} />);

  expect(getComputedStyle(markOf(container)).width).toBe(width);
  expect(getComputedStyle(markOf(container)).height).toBe(width);
});

// fails if: the icon inside a tile stops following its size: 16 px in the 24 px of the catalog, 20 px in the others
it.each([
  ["files", "catalog", "calc(var(--spacing) * 4)"],
  ["mcp_server", "catalog", "calc(var(--spacing) * 4)"],
  ["files", "small", "calc(var(--spacing) * 5)"],
  ["mcp_server", "small", "calc(var(--spacing) * 5)"],
  ["files", "default", "calc(var(--spacing) * 5)"],
  ["mcp_server", "default", "calc(var(--spacing) * 5)"],
] as const)("the icon of %s at size %s measures %s", (provider, size, width) => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider={provider} size={size} />);

  const icon = markOf(container).querySelector("svg");
  if (!icon) throw new Error("No icon");
  expect(getComputedStyle(icon).width).toBe(width);
});

// fails if: a logo gets a tile of ours, which would change it (README of the folder), or a tile of ours loses its color
it.each([
  ["notion", "rgba(0, 0, 0, 0)"],
  ["google_drive", "rgba(0, 0, 0, 0)"],
  ["files", "var(--muted)"],
  ["mcp_server", "var(--muted)"],
  ["linear", "var(--primary)"],
] as const)("the mark of %s has the background %s", (provider, background) => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider={provider} />);

  expect(getComputedStyle(markOf(container)).backgroundColor).toBe(background);
});

// fails if: a logo stops filling its mark, so that it no longer measures the size declared
it.each(LOGOS)("the logo of %s fills its mark", (provider) => {
  applyAppStyles();
  const { container } = render(<ProviderMark provider={provider} size="catalog" />);

  const image = markOf(container).querySelector("img");
  if (!image) throw new Error("No logo");
  expect(getComputedStyle(image).width).toBe("100%");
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
