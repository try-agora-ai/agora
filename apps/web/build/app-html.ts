import type { Plugin } from "vite";

// #679: the image of the entry, preloaded with high priority, is the sign-in page's alone. A <link> of index.html, so
// Vite gives it the built asset's hashed address; Vite runs no script there, and the CSP allows none inline.
const IMAGE_PRELOAD = /<link\b[^>]*\bas="image"[^>]*>\s*/g;

/** The built page without the preload of the entry's image: what every address but the sign-in page serves. */
export function withoutEntryImage(html: string): string {
  const found = html.match(IMAGE_PRELOAD)?.length ?? 0;
  // A page whose preload changed shape would otherwise give a Room's link the image again, without a word.
  if (found !== 1) throw new Error(`index.html must have one image preload, the entry's; it has ${found}`);
  return html.replace(IMAGE_PRELOAD, "");
}

/**
 * Writes app.html beside index.html: the same page without the entry's image. nginx, the measurement server and the
 * image's smoke test serve index.html at / and /sign-in, and app.html at every other address of the app (#679).
 */
export function appHtml(): Plugin {
  return {
    name: "agora-app-html",
    apply: "build",
    // After Vite's own HTML plugin, which writes index.html into the bundle in this same hook.
    enforce: "post",
    generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (index?.type !== "asset" || typeof index.source !== "string") throw new Error("The build has no index.html");
      this.emitFile({ type: "asset", fileName: "app.html", source: withoutEntryImage(index.source) });
    },
  };
}
