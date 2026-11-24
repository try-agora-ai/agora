import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cn } from "./utils.ts";

const css = readFileSync(`${import.meta.dirname}/../index.css`, "utf8");
// #1310: only the @theme blocks add steps; the interface role redefines some of them, and adds none.
const theme = [...css.matchAll(/@theme(?:\s+inline)?\s*{([^}]*)}/g)].map((m) => m[1] ?? "").join("\n");

// #225: the steps of the type scale that index.css adds to Tailwind's theme.
const steps = (group: "text" | "leading") =>
  [...theme.matchAll(new RegExp(`--${group}-([\\w-]+):`, "g"))]
    .map((m) => m[1] ?? "")
    .filter((step) => !step.includes("--"));

describe("cn with the type scale of index.css", () => {
  it("knows the steps the scale adds", () => {
    expect(steps("text")).toEqual(["11", "13", "26", "38", "40", "44", "56"]);
    expect(steps("leading")).toEqual(["display", "wordmark", "tagline"]);
  });

  // fails if: a size of the scale is taken for a color, so a text color drops it or another size stays beside it
  it.each(steps("text"))("merges text-%s as a font size", (step) => {
    expect(cn(`text-${step}`, "text-muted-foreground")).toBe(`text-${step} text-muted-foreground`);
    expect(cn("text-sm", `text-${step}`)).toBe(`text-${step}`);
  });

  // fails if: a line height of the scale stays beside another one, and the order of the CSS decides
  it.each(steps("leading"))("merges leading-%s as a line height", (step) => {
    expect(cn("leading-5", `leading-${step}`)).toBe(`leading-${step}`);
  });
});
