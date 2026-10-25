// #381: draws several agents in a Room (the state of each run beside its @agent, Stop and Remove from queue, the lines
// of a stop and of the queue, the working line with several agents, the answer after the conversation moved on, and
// the composer's refusals), with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances
// and `$agora:` variables (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder
// approval" (epic #4, P14).
// Usage: node design/381-several-agents/build.mjs [labels|lines|composer|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { composer } from "./composer.mjs";
import { build, components } from "./export.mjs";
import { labels } from "./labels.mjs";
import { lines } from "./lines.mjs";

// One module per .pen, all over the Room of room.mjs; export.mjs draws and exports them.
const FILES = { labels, lines, composer };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
