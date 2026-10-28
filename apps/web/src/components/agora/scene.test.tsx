import { readFileSync, statSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Scene } from "./scene.tsx";

// fails if: the scene loses the wordmark as the page heading, or the brand line of the Branding file
it("shows the Agora wordmark as the page heading and the brand line", () => {
  render(<Scene />);

  expect(screen.getByRole("heading", { level: 1, name: "Agora" })).toBeVisible();
  expect(screen.getByText("Great work. Shared intelligence.")).toBeVisible();
  expect(screen.getByText("People and agents, working together.")).toBeVisible();
});

// fails if: the painting comes from another origin, which the CSP of the image refuses (img-src 'self')
it("takes the painting from a file of the app, on the page's own origin", () => {
  const { container } = render(<Scene />);

  const painting = container.querySelector("img");
  expect(painting).toHaveAttribute("alt", "");
  expect(painting?.getAttribute("src")).toMatch(/^\/.*agora-landscape\.webp$/);
});

// fails if: the scene downloads the original on mobile or undersizes the painting covering the tall desktop panel
it("the scene offers responsive WebP widths sized for the painting's cover area", () => {
  const { container } = render(<Scene />);
  const image = container.querySelector("img");

  expect(image).toHaveAttribute(
    "srcset",
    "/src/assets/brand/agora-landscape-640.webp 640w, /src/assets/brand/agora-landscape-1200.webp 1200w, /src/assets/brand/agora-landscape.webp 1774w",
  );
  expect(image).toHaveAttribute("sizes", "(min-width: 768px) max(50vw, 200vh), max(100vw, 368px)");
  expect(image).toHaveAttribute("src", "/src/assets/brand/agora-landscape.webp");
});

// fails if: the LCP image competes at normal priority, blocks decoding or is deferred until scrolling
it("the scene requests its above-the-fold painting eagerly at high priority with asynchronous decoding", () => {
  const { container } = render(<Scene />);
  const image = container.querySelector("img");

  expect(image).toHaveAttribute("fetchpriority", "high");
  expect(image).toHaveAttribute("decoding", "async");
  expect(image).toHaveAttribute("loading", "eager");
});

// fails if: the HTML stops discovering the same responsive image before React and downloads a second candidate
it("the HTML preloads the scene's exact candidates and cover sizes at high priority", () => {
  const html = new DOMParser().parseFromString(
    readFileSync(`${import.meta.dirname}/../../../index.html`, "utf8"),
    "text/html",
  );
  const preloads = html.querySelectorAll('link[rel="preload"][as="image"]');
  const { container } = render(<Scene />);
  const image = container.querySelector("img");

  expect(preloads).toHaveLength(1);
  expect(preloads[0]?.getAttribute("href")).toBe(image?.getAttribute("src"));
  expect(preloads[0]?.getAttribute("imagesrcset")).toBe(image?.getAttribute("srcset"));
  expect(preloads[0]?.getAttribute("imagesizes")).toBe(image?.getAttribute("sizes"));
  expect(preloads[0]?.getAttribute("fetchpriority")).toBe("high");
  expect(preloads[0]?.getAttribute("type")).toBe("image/webp");
});

// fails if: the small candidate is replaced by an image larger than the mobile transfer budget
it("the mobile painting stays within 40 KB", () => {
  expect(statSync(`${import.meta.dirname}/../../assets/brand/agora-landscape-640.webp`).size).toBeLessThanOrEqual(
    40_000,
  );
});
