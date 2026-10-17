// #89: exports Navigation / Item and Navigation / AppSidebar, new in agora.lib.pen, and lays every AppSidebar variant
// side by side in navigation.pen, with a member's sidebar, with the pen.dev headless editor (`pen interactive -o`),
// only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/89-navigation/build.mjs [screen|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
const COMPONENTS = ["Navigation / Item", "Navigation / AppSidebar"];
const libraryNodes = () =>
  JSON.parse(readFileSync(lib, "utf8")).children.filter((n) => COMPONENTS.includes(n.metadata?.component));

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Helpers for the execute call; an override of a child of an instance needs the library alias in each id of its path.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n);
const key=k=>k.split("/").map(s=>A+s).join("/");
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[key(k),v]));
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
`;

// Each variant as an Owner sees it, then Work for a member (Davi Rocha, of Globex), who has no Manage.
const SIDEBARS = [
  ["Area=Work, Rooms=Some", "app-sidebar-work-some", {}],
  ["Area=Work, Rooms=Empty", "app-sidebar-work-empty", {}],
  ["Area=Library, Rooms=Some", "app-sidebar-library-some", {}],
  ["Area=Library, Rooms=Empty", "app-sidebar-library-empty", {}],
  ["Area=Manage, Rooms=Some", "app-sidebar-manage-some", {}],
  [
    "Member · Area=Work, Rooms=Some",
    "app-sidebar-work-some",
    {
      "app-sidebar-work-some-area-manage": { enabled: false },
      "app-sidebar-work-some-workspace-initials": { content: "GL" },
      "app-sidebar-work-some-workspace-name": { content: "Globex" },
      "app-sidebar-work-some-profile/profile-button-default-avatar/avatar-person-initials": { content: "DR" },
      "app-sidebar-work-some-profile/profile-button-default-name": { content: "Davi Rocha" },
    },
  ],
];

function screen() {
  const pen = join(here, "navigation.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const draw = SIDEBARS.map(
    ([name, id, overrides]) => `ref(row,${JSON.stringify(name)},${JSON.stringify(id)},${JSON.stringify(overrides)});`,
  ).join("");
  const input = `${PRELUDE}
const row=Insert(document,{type:"frame",name:"Work / Sidebar / Every area",x:0,y:0,layout:"horizontal",gap:S(10),padding:S(10),fill:C("background")});
${draw}`;
  const exportDir = mkdtempSync(join(tmpdir(), "pen-nav-"));
  // Only the top-level frames: ids inside an instance carry the library alias.
  const finish = `const ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});Export(ids,"png",${JSON.stringify(exportDir)},{scale:1})`;
  const commands = [
    `execute(${JSON.stringify({ description: "Work / Sidebar / Every area", input })})`,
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
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output) || pngs.length !== 1) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error("screen: pen failed, see logs/screen.txt");
  }
  mkdirSync(join(here, "png"), { recursive: true });
  renameSync(join(exportDir, pngs[0]), join(here, "png", "work-sidebar-every-area.png"));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write("navigation.pen: 1 screen\n");
}

// Each variant of the two library components, at scale 1, the scale of the captures of the app they sit beside.
function components() {
  const nodes = libraryNodes();
  const dir = join(here, "png", "components");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exportDir = mkdtempSync(join(tmpdir(), "pen-nav-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:1})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  for (const node of nodes) renameSync(join(exportDir, `${node.id}.png`), join(dir, `${slug(node.name)}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["screen", "components"];
for (const target of targets) {
  if (target === "components") components();
  else screen();
}
