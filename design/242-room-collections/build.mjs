// #242: draws the Collections of a Room (the panel an admin and a member see, adding and removing a Collection and the
// line in the conversation) and the citations in an agent's answer (the number inline with the icon of the source,
// the card with the passage on hover or focus, the sources at the end and a document deleted at the source), with the
// pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval" (#2).
// Usage: node design/242-room-collections/build.mjs [collections|citations|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { citations } from "./citations.mjs";
import { collections } from "./collections.mjs";
import { build, components } from "./export.mjs";

// One module per .pen: the Collections of the Room (collections) and the citations of an answer (citations), both
// over the Room of room.mjs; export.mjs draws and exports them.
const FILES = { collections, citations };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
