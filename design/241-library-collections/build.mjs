// #241: draws Library → Collections (the list an Owner and a member see, creating and editing a Collection with the
// tree of the Connections, giving and removing access person by person, and removing a Collection) with the pen.dev
// headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval" (#2).
// Usage: node design/241-library-collections/build.mjs [collections|editor|access|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { access } from "./access.mjs";
import { collections } from "./collections.mjs";
import { editor } from "./editor.mjs";
import { build, components } from "./export.mjs";

// One module per .pen: the list and removing (collections), creating and editing (editor), a Collection's page and
// its access (access); export.mjs draws and exports them.
const FILES = { collections, editor, access };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
