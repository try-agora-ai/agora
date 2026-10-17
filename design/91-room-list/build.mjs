// #91: exports Navigation / Room list and every Navigation / Item, and draws room-list.pen with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md):
// the four states of the list as the app has them, and the list with the signals of a Room.
// Usage: node design/91-room-list/build.mjs [screen|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
const COMPONENTS = ["Navigation / Item", "Navigation / Room list"];
const libraryNodes = () =>
  JSON.parse(readFileSync(lib, "utf8")).children.filter((n) => COMPONENTS.includes(n.metadata?.component));

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// The temporary folder can be on another filesystem than the repository, where a rename fails (EXDEV): copy instead.
const move = (from, to) => {
  copyFileSync(from, to);
  rmSync(from);
};

// Helpers for the execute call; an override of a child of an instance needs the library alias in each id of its path.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n);
const key=k=>k.split("/").map(s=>A+s).join("/");
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[key(k),v]));
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const surface=(name,y)=>Insert(document,{type:"frame",name,x:0,y,layout:"horizontal",gap:S(10),padding:S(4),fill:C("sidebar")});
`;

// Each Room of the signals list: the Item variant, its name and what it shows.
const SIGNALS = [
  ["nav-item-default-mentioned", "Weekly sync"],
  ["nav-item-active-working", "Launch plan"],
  ["nav-item-default-mentioned-working", "General"],
];

function screen() {
  const pen = join(here, "room-list.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const states = ["some", "empty", "loading", "error"]
    .map((state) => `ref(states,"Room list / State=${state[0].toUpperCase()}${state.slice(1)}","room-list-${state}");`)
    .join("");
  const signals = SIGNALS.map(
    ([id, name], i) =>
      `Replace(list+"/agora:room-list-some-room-${i + 1}",{type:"ref",name:${JSON.stringify(`Item / ${name}`)},ref:A+${JSON.stringify(id)},width:"fill_container",descendants:desc({${JSON.stringify(`${id}-label`)}:{content:${JSON.stringify(name)}}})});`,
  ).join("");
  const input = `${PRELUDE}
const states=surface("Work / Room list / Every state",0);
${states}
const withSignals=surface("Work / Room list / Signals",320);
const list=ref(withSignals,"Room list / Signals","room-list-some");
${signals}`;
  const exportDir = mkdtempSync(join(tmpdir(), "pen-room-list-"));
  // Only the top-level frames: ids inside an instance carry the library alias.
  const finish = `const ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});Export(ids,"png",${JSON.stringify(exportDir)},{scale:1})`;
  const commands = [
    `execute(${JSON.stringify({ description: "Work / Room list", input })})`,
    `execute(${JSON.stringify({ description: "Export", input: finish })})`,
    "save()",
    "exit()",
  ];
  const run = spawnSync("pen", ["interactive", "-i", pen, "-o", pen], {
    input: `${commands.join("\n")}\n`,
    encoding: "utf8",
  });
  const output = `${run.stdout}${run.stderr}`;
  mkdirSync(join(here, "logs"), { recursive: true });
  writeFileSync(join(here, "logs", "screen.txt"), stripVTControlCharacters(output));
  const pngs = readdirSync(exportDir);
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output) || pngs.length !== 2) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error("screen: pen failed, see logs/screen.txt");
  }
  const names = JSON.parse(readFileSync(pen, "utf8")).children.map((n) => [n.id, n.name]);
  mkdirSync(join(here, "png"), { recursive: true });
  for (const [id, name] of names) move(join(exportDir, `${id}.png`), join(here, "png", `${slug(name)}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`room-list.pen: ${names.length} screens\n`);
}

// Each variant of the two library components, at scale 1, the scale of the captures of the app they sit beside.
function components() {
  const nodes = libraryNodes();
  const dir = join(here, "png", "components");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exportDir = mkdtempSync(join(tmpdir(), "pen-room-list-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:1})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  for (const node of nodes) move(join(exportDir, `${node.id}.png`), join(dir, `${slug(node.name)}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["screen", "components"];
for (const target of targets) {
  if (target === "components") components();
  else screen();
}
