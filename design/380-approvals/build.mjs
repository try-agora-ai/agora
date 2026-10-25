// #380: draws the approval request in the conversation, in each of its states (pending, for a member and for the
// Owner who only reads; a long argument, folded and whole; approved, running, done, failed, interrupted, not allowed,
// declined, expired, not needed, and the approval that came too late) and the "Approval needed" mark in the Work list,
// with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval" (epic #4, P14).
// Usage: node design/380-approvals/build.mjs [conversation|work|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { conversation } from "./conversation.mjs";
import { build, components } from "./export.mjs";
import { work } from "./work.mjs";

// One module per .pen, all over the Room of room.mjs; export.mjs draws and exports them.
const FILES = { conversation, work };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
