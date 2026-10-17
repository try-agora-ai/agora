// #90: exports Work / Header, new in agora.lib.pen, and lays one instance of each variant in header.pen, with the
// pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances (docs/research/pen-dev.md).
// The instances are as wide as the Room column of a 1280 px window, so the PNGs sit beside the app's captures.
// Usage: node design/90-header/build.mjs [header|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
const headers = () =>
  JSON.parse(readFileSync(lib, "utf8")).children.filter((n) => n.metadata?.component === "Work / Header");

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function header() {
  const pen = join(here, "header.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const commands = headers().map((component, i) => {
    const variant = Object.entries(component.metadata.variant)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const frame = {
      type: "frame",
      name: `Work / Header / ${variant}`,
      x: 0,
      y: i * 120,
      width: 952,
      height: 52,
      layout: "vertical",
      fill: "$agora:color/background",
    };
    const instance = { type: "ref", name: "Work / Header", ref: `agora:${component.id}`, width: "fill_container" };
    const input = `const f=Insert(document,${JSON.stringify(frame)});Insert(f,${JSON.stringify(instance)})`;
    return `execute(${JSON.stringify({ description: variant, input })})`;
  });
  commands.push("save()", "exit()");
  const run = spawnSync("pen", ["interactive", "-i", pen, "-o", pen], {
    input: `${commands.join("\n")}\n`,
    encoding: "utf8",
  });
  const output = `${run.stdout}${run.stderr}`;
  mkdirSync(join(here, "logs"), { recursive: true });
  writeFileSync(join(here, "logs", "header.txt"), stripVTControlCharacters(output));
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output)) {
    throw new Error("header: pen failed, see logs/header.txt");
  }
  process.stdout.write(`header.pen: ${commands.length - 2} instances\n`);
}

// Each variant of the library component, at scale 2, named after its variant.
function components() {
  const nodes = headers();
  const dir = join(here, "png");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exportDir = mkdtempSync(join(tmpdir(), "pen-header-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:2})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length)
    throw new Error(`components: export failed\n${run.stdout}`);
  for (const node of nodes) renameSync(join(exportDir, `${node.id}.png`), join(dir, `${slug(node.name)}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["header", "components"];
for (const target of targets) {
  if (target === "components") components();
  else header();
}
