import { expect, it } from "vitest";
import { outsideFiles, withOutsidePreload, withoutEntryImage } from "./app-html.ts";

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

// fails if: the sign-in page's document does not preload the chunks of the screens outside Work, so they wait for the
// entry to run, or loses anything of the page (#706)
it("the sign-in page's document preloads the screens outside Work and what they import, before </head>", () => {
  const page = withOutsidePreload(built, ["assets/outside-D5.js", "assets/button-D6.js"]);

  expect(page).toContain('<link rel="modulepreload" crossorigin href="/assets/outside-D5.js">');
  expect(page).toContain('<link rel="modulepreload" crossorigin href="/assets/button-D6.js">');
  expect(page.indexOf("button-D6.js")).toBeLessThan(page.indexOf("</head>"));
  expect(
    page
      .replace(/\s*<link rel="modulepreload" crossorigin href="\/assets\/(outside|button)-D\d\.js">/g, "")
      .replace(/\s+/g, " "),
  ).toBe(built.replace(/\s+/g, " "));
  expect(() => withOutsidePreload("<html></html>", [])).toThrow("no </head>");
});

// fails if: the chunks preloaded miss one the screens outside Work import, take one they do not, or take again the
// entry or what it imports, which the page already downloads (#706)
it("the chunks of the screens outside Work are theirs and every chunk they import, once, but the entry's", () => {
  const chunk = (fileName: string, facadeModuleId: string | null, imports: string[], isEntry = false) => ({
    type: "chunk",
    fileName,
    facadeModuleId,
    imports,
    isEntry,
  });
  const bundle = {
    "index.html": { type: "asset" },
    entry: chunk("assets/index.js", "/app/src/main.tsx", ["assets/react.js"], true),
    outside: chunk("assets/outside.js", "/app/src/screens/outside.tsx", [
      "assets/button.js",
      "assets/react.js",
      "assets/index.js",
    ]),
    button: chunk("assets/button.js", null, ["assets/cn.js", "assets/react.js"]),
    cn: chunk("assets/cn.js", null, []),
    react: chunk("assets/react.js", null, []),
    work: chunk("assets/Work.js", "/app/src/screens/Work.tsx", ["assets/button.js"]),
  };

  expect(outsideFiles(bundle)).toEqual(["assets/outside.js", "assets/button.js", "assets/cn.js"]);
  expect(() => outsideFiles({ entry: bundle.entry })).toThrow("no chunk of the screens outside Work");
});
