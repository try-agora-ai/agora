// #379: draws Library → Tools (the list, adding a Tool by Linear or another remote MCP server with a shared account,
// its audience and its operations, replacing a refused token, removing a Tool) and the Tools section of the agent
// editor, with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:`
// variables (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval"
// (epic #4, P14). No screen shows a token once it is saved.
// Usage: node design/379-tools/build.mjs [tools|add|page|agent|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { add } from "./add.mjs";
import { agent } from "./agent.mjs";
import { build, components } from "./export.mjs";
import { page } from "./page.mjs";
import { tools } from "./tools.mjs";

// One module per .pen: the list (tools), adding a Tool (add), a Tool's page with its operations, the token and
// removing it (page), and the agent editor (agent); export.mjs draws and exports them.
const FILES = { tools, add, page, agent };

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target, FILES[target]);
}
