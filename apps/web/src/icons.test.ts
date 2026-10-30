import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const web = `${import.meta.dirname}/..`;
const html = new DOMParser().parseFromString(readFileSync(`${web}/index.html`, "utf8"), "text/html");
const icons = [...html.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')].map((link) => ({
  rel: link.getAttribute("rel"),
  href: link.getAttribute("href") ?? "",
  sizes: link.getAttribute("sizes"),
}));
// Vite copies public/ into dist/ as it is, so a file there is what the production image serves under the same path.
const publicFile = (href: string) => readFileSync(`${web}/public${href}`);

// fails if: the page keeps Vite's favicon, or loses one of the Agora icons the issue asks for (#614)
it("the page declares the Agora icons and nothing else", () => {
  expect(icons).toEqual([
    { rel: "icon", href: "/favicon.ico", sizes: "16x16 32x32 48x48" },
    { rel: "icon", href: "/favicon-32.png", sizes: "32x32" },
    { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
  ]);
});

// fails if: a declared icon is missing from public/, and the browser gets a 404 instead of the icon
it.each(icons)("$href exists in the web's public folder", ({ href }) => {
  expect(existsSync(`${web}/public${href}`)).toBe(true);
});

// fails if: a PNG is not the size its link declares, and the browser scales it blurry
it.each([
  ["/favicon-32.png", 32],
  ["/apple-touch-icon.png", 180],
])("%s is a %i px square PNG", (href, size) => {
  const png = publicFile(href);
  // The IHDR chunk, the first after the 8-byte signature, holds the width and height at bytes 16 and 20.
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
});

// fails if: the .ico lacks one of the sizes browsers and tools pick from
it("favicon.ico holds the 16, 32 and 48 px images", () => {
  const ico = publicFile("/favicon.ico");
  // ICONDIR: reserved 0, type 1 (icon), count; then a 16-byte entry per image, starting with width and height.
  expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
  const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => [ico[6 + i * 16], ico[7 + i * 16]]);
  expect(sizes).toEqual([
    [16, 16],
    [32, 32],
    [48, 48],
  ]);
});
