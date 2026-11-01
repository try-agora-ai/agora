import { readdirSync, readFileSync } from "node:fs";
import type { AgoraHelpPages } from "@agora/domain";

/**
 * #766, ADR-0083: Agora's usage guide, the pages of `help/` by name ("knowledge" for `knowledge.md`), read once from
 * disk, without the network. The image copies the folder next to `dist/` (Dockerfile), so the same path serves the
 * source and the build.
 */
export function readAgoraHelp(folder = new URL("../help/", import.meta.url)): AgoraHelpPages {
  return new Map(
    readdirSync(folder)
      .filter((file) => file.endsWith(".md"))
      .sort()
      .map((file) => [file.slice(0, -".md".length), readFileSync(new URL(file, folder), "utf8")]),
  );
}
