import { expect, it } from "vitest";
import { withoutEntryImage } from "./app-html.ts";

const built = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link
      rel="preload"
      as="image"
      type="image/webp"
      href="/assets/agora-landscape-D1.webp"
      imagesrcset="/assets/agora-landscape-640-D2.webp 640w, /assets/agora-landscape-D1.webp 1774w"
      imagesizes="(min-width: 768px) max(50vw, 200vh), max(100vw, 368px)"
      fetchpriority="high"
    />
    <title>Agora</title>
    <script type="module" crossorigin src="/assets/index-D3.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-D4.js">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

// fails if: the document of every address but the sign-in page keeps the entry's image, which a Room's link then
// downloads with high priority beside the entry's JS (#679), or loses anything else of the page
it("the app document is the built page without the entry image's preload, and with everything else", () => {
  const app = withoutEntryImage(built);

  expect(app).not.toContain("agora-landscape");
  expect(app).not.toContain('as="image"');
  expect(app.replace(/\s+/g, " ")).toBe(
    built.replace(/<link\s+rel="preload"\s+as="image"[^>]*>\s*/, "").replace(/\s+/g, " "),
  );
  expect(app).toContain('<script type="module" crossorigin src="/assets/index-D3.js"></script>');
  expect(app).toContain('<link rel="modulepreload" crossorigin href="/assets/vendor-D4.js">');
});

// fails if: a page whose preload changed shape builds an app document that still downloads the image, silently
it("a page without exactly one image preload stops the build", () => {
  expect(() => withoutEntryImage("<html><head></head></html>")).toThrow("one image preload");
  expect(() => withoutEntryImage(`${built}${built}`)).toThrow("one image preload");
});
