// #93: exports every variant of Room / Composer, Conversation / Mention list, Agents / Mention option and
// Conversation / Mention from agora.lib.pen, and draws each state of the composer and of the list as the Room shows
// them in composer.pen, with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and
// `$agora:` variables (docs/research/pen-dev.md). The column is as wide as the Room column of a 1280 px window.
// Usage: node design/93-composer/build.mjs [screens|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
const COMPONENTS = [
  "Room / Composer",
  "Conversation / Mention list",
  "Agents / Mention option",
  "Conversation / Mention",
];

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Helpers for the execute call; an override of a child of an instance needs the library alias in its id.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n);
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[A+k,v]));
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const screen=(name,y)=>Insert(document,{type:"frame",name,x:0,y,width:952,layout:"vertical",gap:S(2),padding:[S(4),0],fill:C("background")});
const P="composer-with-mention-button";
// The text field has the focus in the Room (autoFocus): the border and the ring of composer.tsx, two pixels in ring.
const focused={width:"fill_container",stroke:C("ring"),strokeWidth:2};
const empty=(p,placeholder)=>ref(p,"Composer",P,{[P+"-placeholder"]:{content:placeholder,fill:C("muted-foreground")}},focused);
const typed=(p,query)=>ref(p,"Composer",P,{[P+"-placeholder"]:{content:query,fill:C("foreground")}},focused);
const state=(p,id)=>ref(p,"Composer",id,{},{width:"fill_container"});
const list=(p,id)=>ref(p,"Mention list",id,{},{width:"fill_container"});
`;

// [screen name, what it holds]; the query typed is what the list follows, as in the captures of the app.
const SCREENS = [
  ["Room / Composer / Empty", "empty(s,'Message Launch plan…');"],
  ["Room / Composer / Drafting", "state(s,'composer-drafting');"],
  ["Room / Composer / Error empty", "state(s,'composer-error-empty');"],
  ["Room / Composer / Error too long", "state(s,'composer-error-too-long');"],
  ["Room / Composer / Near limit", "state(s,'composer-near-limit');"],
  // The API gave the message back (#111): its reason on the line above, the text back in the composer, red border.
  [
    "Room / Composer / Refused by the API",
    `ref(s,"Composer","composer-error-empty",{"composer-error-empty-note-text":{content:"Someone mentioned is no longer available in this Room. Remove the mention to send."},"composer-error-empty-placeholder":{content:"Ask @Nova for a summary",fill:C("foreground")}},{width:"fill_container"});`,
  ],
  ["Room / Mentions / Open", "list(s,'mention-list-default');typed(s,'@');"],
  ["Room / Mentions / Filtering", "list(s,'mention-list-filtering');typed(s,'@a');"],
  ["Room / Mentions / Keyboard", "list(s,'mention-list-keyboard');typed(s,'@');"],
  ["Room / Mentions / No matching agents", "list(s,'mention-list-no-matching-agents');typed(s,'@b');"],
  ["Room / Mentions / No results", "list(s,'mention-list-no-results');typed(s,'@zz');"],
  ["Room / Mentions / No agents in the Room", "list(s,'mention-list-no-agents');typed(s,'@');"],
];

function screens() {
  const pen = join(here, "composer.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const draw = SCREENS.map(([name, body], i) => `{const s=screen(${JSON.stringify(name)},${i * 480});${body}}`).join(
    "\n",
  );
  const exportDir = mkdtempSync(join(tmpdir(), "pen-composer-"));
  // Only the top-level frames: ids inside an instance carry the library alias.
  const finish = `const ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});Export(ids,"png",${JSON.stringify(exportDir)},{scale:2});ids.map(id=>id+"="+Get(id).name).join("\\n")`;
  const commands = [
    `execute(${JSON.stringify({ description: "Room / Composer and Room / Mentions", input: `${PRELUDE}\n${draw}` })})`,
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
  writeFileSync(join(here, "logs", "screens.txt"), stripVTControlCharacters(output));
  const pngs = readdirSync(exportDir);
  if (
    run.status !== 0 ||
    /Failure during operation execution|\[ERROR\]/.test(output) ||
    pngs.length !== SCREENS.length
  ) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error("screens: pen failed, see logs/screens.txt");
  }
  // The export names each PNG by node id; the saved file gives each id its frame name.
  const names = new Map(JSON.parse(readFileSync(pen, "utf8")).children.map((node) => [node.id, node.name]));
  const dir = join(here, "png");
  mkdirSync(dir, { recursive: true });
  for (const file of pngs)
    copyFileSync(join(exportDir, file), join(dir, `${slug(names.get(file.replace(/\.png$/, "")))}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`composer.pen: ${SCREENS.length} screens\n`);
}

// Each variant of the library components, at scale 2, named after the component and its variant.
function components() {
  const nodes = JSON.parse(readFileSync(lib, "utf8")).children.filter((n) =>
    COMPONENTS.includes(n.metadata?.component),
  );
  const dir = join(here, "png", "components");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exportDir = mkdtempSync(join(tmpdir(), "pen-composer-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:2})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  for (const node of nodes) copyFileSync(join(exportDir, `${node.id}.png`), join(dir, `${slug(node.name)}.png`));
  rmSync(exportDir, { recursive: true, force: true });
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["screens", "components"];
for (const target of targets) {
  if (target === "components") components();
  else screens();
}
