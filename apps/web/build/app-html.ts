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
 * #706: the sign-in page's document also preloads the chunk of the screens outside Work, and the chunks it imports, so
 * they download beside the entry instead of after it ran: the entry keeps them out of its bytes without the sign-in
 * page waiting for them. Before `</head>`, after Vite's own preloads.
 */
export function withOutsidePreload(html: string, files: readonly string[]): string {
  if (!html.includes("</head>")) throw new Error("index.html has no </head>");
  const links = files.map((file) => `<link rel="modulepreload" crossorigin href="/${file}">`).join("\n    ");
  return html.replace("</head>", `  ${links}\n  </head>`);
}

type Chunk = { type: "chunk"; fileName: string; facadeModuleId: string | null; imports: string[]; isEntry: boolean };

/**
 * #706: the chunk of `src/screens/outside.tsx` and every chunk it imports, as the build named them, but the entry and
 * what it imports, which Vite's own tags already download.
 */
export function outsideFiles(bundle: Record<string, { type: string }>): string[] {
  const chunks = Object.values(bundle).filter((output): output is Chunk => output.type === "chunk");
  const outside = chunks.find((chunk) => chunk.facadeModuleId?.endsWith("/src/screens/outside.tsx"));
  if (!outside) throw new Error("The build has no chunk of the screens outside Work");
  const reached = (from: string[]) => {
    const files = new Set<string>();
    const visit = (fileName: string) => {
      if (files.has(fileName)) return;
      files.add(fileName);
      for (const imported of chunks.find((chunk) => chunk.fileName === fileName)?.imports ?? []) visit(imported);
    };
    for (const fileName of from) visit(fileName);
    return files;
  };
  const entry = reached(chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName));
  return [...reached([outside.fileName])].filter((fileName) => !entry.has(fileName));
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
      // #706: only the sign-in page's document; a Room's link opens Work, which needs none of them.
      index.source = withOutsidePreload(index.source, outsideFiles(bundle));
    },
  };
}
