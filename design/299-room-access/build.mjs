// #299: draws who can't join a Room and why (Add people with the Collections a person lacks and Request access, a
// Collection the Room can't take, the Collections panel without the accepted leak) and the suspension (the member
// marked in Members, the lines in the conversation, and what the suspended person sees), with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Every screen is a proposal: its name ends in "pending founder approval" (#3, P12).
// Usage: node design/299-room-access/build.mjs [access|collections|suspension|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { access } from "./access.mjs";
import { collections } from "./collections.mjs";
import { build, components } from "./export.mjs";
import { suspension } from "./suspension.mjs";

// One module per .pen, all over the Room of room.mjs; export.mjs draws and exports them.
const FILES = { access, collections, suspension };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
