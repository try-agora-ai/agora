// #92: exports Conversation / Day separator, new in agora.lib.pen, and draws a Room conversation over three days in
// day-separator.pen, with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and
// `$agora:` variables (docs/research/pen-dev.md). The column is as wide as the Room column of a 1280 px window.
// Usage: node design/92-day-separator/build.mjs [screen|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { movePngs } from "../move-pngs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
const separators = () =>
  JSON.parse(readFileSync(lib, "utf8")).children.filter(
    (n) => n.metadata?.component === "Conversation / Day separator",
  );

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
const fr=(p,name,o)=>Insert(p,{type:"frame",name,...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],maya:["Maya Chen","MC"]};
const message=(p,who,text)=>{const own=who==="maya",v=own?"message-end-default":"message-start-default";
const d={[v+"-text"]:{content:text},[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
return ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"})};
const day=(p,variant,label)=>ref(p,"Day separator / "+label,"day-separator-"+variant,{["day-separator-"+variant+"-label"]:{content:label}},{width:"fill_container"});
`;

// Maya Chen reads the Room on Saturday, October 17, 2026: Wednesday is two days before yesterday.
const LOG = [
  ["day", "date", "Wednesday, October 14"],
  ["ana", "The launch brief is ready for review."],
  ["maya", "Thanks, I'll read it tonight."],
  ["day", "yesterday", "Yesterday"],
  ["bruno", "Legal asked for the final pricing table by Thursday."],
  ["maya", "Noted. I will send it after the review."],
  ["day", "today", "Today"],
  ["ana", "Pricing page copy goes to legal this morning."],
  ["maya", "Great, I'll keep the brief in sync with it."],
];

function screen() {
  const pen = join(here, "day-separator.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const draw = LOG.map(([kind, ...rest]) =>
    kind === "day"
      ? `day(log,${JSON.stringify(rest[0])},${JSON.stringify(rest[1])});`
      : `message(log,${JSON.stringify(kind)},${JSON.stringify(rest[0])});`,
  ).join("");
  const input = `${PRELUDE}
const col=Insert(document,{type:"frame",name:"Room / Conversation / Day separators",x:0,y:0,width:952,layout:"vertical",gap:S(5),padding:[S(4),0,S(5),0],fill:C("background")});
ref(col,"Work / Header","work-header-room-rename-no-online-no",{"work-header-room-rename-no-online-no-title":{content:"launch-plan"}},{width:"fill_container"});
const log=fr(col,"Conversation",{width:"fill_container",layout:"vertical",gap:S(5)});
${draw}
ref(col,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message launch-plan…"}},{width:"fill_container"});`;
  const exportDir = mkdtempSync(join(tmpdir(), "pen-day-"));
  // Only the top-level frames: ids inside an instance carry the library alias.
  const finish = `const ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});Export(ids,"png",${JSON.stringify(exportDir)},{scale:2})`;
  const commands = [
    `execute(${JSON.stringify({ description: "Room / Conversation / Day separators", input })})`,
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
  // The screen drawn, not the PNG in exportDir: pen.dev can exit 0 with it missing (#224).
  const id = JSON.parse(readFileSync(pen, "utf8")).children.find(
    (node) => node.name === "Room / Conversation / Day separators",
  )?.id;
  movePngs(exportDir, join(here, "png"), [[`${id}.png`, "room-conversation-day-separators.png"]]);
  process.stdout.write("day-separator.pen: 1 screen\n");
}

// Each variant of the library component, at scale 2, named after its variant.
function components() {
  const nodes = separators();
  const dir = join(here, "png", "components");
  const exportDir = mkdtempSync(join(tmpdir(), "pen-day-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:2})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  movePngs(
    exportDir,
    dir,
    nodes.map((node) => [`${node.id}.png`, `${slug(node.name)}.png`]),
    { replace: true },
  );
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["screen", "components"];
for (const target of targets) {
  if (target === "components") components();
  else screen();
}
