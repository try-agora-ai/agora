// #179: draws "Skip to conversation" with the focus, over a Room, with the pen.dev headless editor
// (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// The Room layout is the one of design/121-reconnect/build.mjs, without the banner and the Members panel.
// Usage: node design/179-skip-link/build.mjs [room|components]... Each run draws the file from scratch.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { movePngs } from "../move-pngs.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Helpers shared by every execute call; each call has its own scope, so they are sent every time.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n), R=n=>V("radius/"+n);
const key=k=>k.split("/").map(s=>A+s).join("/");
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[key(k),v]));
const fr=(p,name,o)=>Insert(p,{type:"frame",name,...o});
const tx=(p,name,content,size,weight,color,o)=>Insert(p,{type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const word=(p,size,color)=>tx(p,"Wordmark","Agora",size,"400",color,{fontFamily:"Instrument Serif"});
`;

// The Work layout of apps/web (Work.tsx, work-sidebar.tsx, room-view.tsx): the sidebar, then the Room column.
const ROOM = `
const ROOMS=["general","launch-plan","design-review"];
const sidebar=(p,room)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
word(s,38,"sidebar-foreground");
const nav=fr(s,"Areas",{gap:S(1)});
for(const[n,i]of[["Work","panels-top-left"],["Library","library"],["Manage","settings-2"]]){const on=n==="Work";
const b=fr(nav,n,on?{height:40,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("lg"),fill:C("secondary")}:{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("lg")});
ic(b,i,20,on?"foreground":"sidebar-foreground");if(on)tx(b,"Label",n,13,"500","foreground")}
const ws=fr(s,"Workspace",{width:"fill_container",height:44,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-accent"),stroke:C("sidebar-border"),strokeWidth:1});
const m=fr(ws,"Mark",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("secondary")});
tx(m,"Initials","AC",11,"500","foreground");tx(ws,"Name","Acme",13,"500","sidebar-foreground");
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of ROOMS){const on=n===room;
const it=fr(g,"Item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-primary")}:{})});
ic(it,"hash",20,on?"sidebar-primary-foreground":"sidebar-foreground");tx(it,"Name",n,13,"500",on?"sidebar-primary-foreground":"sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const msg=(p,[kind,who,ini,content])=>{
if(kind==="start")return ref(p,who,"message-start-default",{"message-start-default-author":{content:who},"message-start-default-text":{content},"message-start-default-avatar-initials":{content:ini}});
return ref(p,"Ana Souza","message-end-default",{"message-end-default-text":{content},"message-end-default-avatar-initials":{content:"AS"}},{width:"fill_container"})};
const room=(cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:1280,height:900,fill:C("background")});
sidebar(pg,"launch-plan");
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Work / Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","launch-plan",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users"}});
const c=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end",clip:true});
for(const m of cfg.messages)msg(c,m);
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"});
// apps/web skip-link.tsx: fixed, 12 px from the top and the left, over the sidebar; only drawn with the focus.
if(cfg.skipLink)ref(screen,"Skip link","skip-link-focused",{},{x:12,y:12})};
`;

const MESSAGES = [
  ["start", "Maya Costa", "MC", "The landing page copy is in the doc. Can someone check the pricing section?"],
  ["end", "Ana Souza", "AS", "On it. I'll leave comments there before lunch."],
  ["start", "Bruno Lima", "BL", "I moved the launch to Thursday so design has one more day."],
];
const screens = [
  // The first Tab from the top of the page, or Shift+Tab back from the composer (#108 focuses it when a Room opens).
  ["Work / Room / Skip link focused", `room(${JSON.stringify({ skipLink: true, messages: MESSAGES })})`],
];

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function room() {
  const pen = join(here, "room.pen");
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), "pen-room-"));
  const commands = screens.map(([name, body], i) => {
    const frame = {
      type: "frame",
      name,
      x: i * 1440,
      y: 0,
      width: 1280,
      height: 900,
      layout: "none",
      clip: true,
      fill: "$agora:color/background",
    };
    const input = `${PRELUDE}${ROOM}screen=Insert(document,${JSON.stringify(frame)});\n${body}`;
    return `execute(${JSON.stringify({ description: name, input })})`;
  });
  // Lists what sticks out of its parent, leaving out nodes the components turn off (they report as clipped).
  const finish = `ids=Get((n,c)=>{c.skipChildren();return n.id.includes(":")?undefined:n.id});ids.forEach(i=>Get(i,(n,c)=>c.problems&&n.enabled!==false&&c.parentCtx&&Print("problem",n.name,"|",c.parentCtx.node.name,"|",c.problems)));Export(ids,"png",${JSON.stringify(exportDir)},{scale:1})`;
  commands.push(`execute(${JSON.stringify({ description: "Export", input: finish })})`, "save()", "exit()");
  const run = spawnSync("pen", ["interactive", "-i", pen, "-o", pen], {
    input: `${commands.join("\n")}\n`,
    encoding: "utf8",
  });
  const output = `${run.stdout}${run.stderr}`;
  mkdirSync(join(here, "logs"), { recursive: true });
  writeFileSync(join(here, "logs", "room.txt"), stripVTControlCharacters(output));
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output)) {
    throw new Error("room: pen failed, see logs/room.txt");
  }
  const doc = JSON.parse(readFileSync(pen, "utf8"));
  // The screens drawn, not the PNGs in exportDir: pen.dev can exit 0 with some of them missing (#224).
  const ids = new Map(doc.children.map((n) => [n.name, n.id]));
  mkdirSync(join(here, "png"), { recursive: true });
  movePngs(
    exportDir,
    join(here, "png"),
    screens.map(([name]) => [`${ids.get(name)}.png`, `${slug(name)}.png`]),
  );
  const problems = output.split("\n").filter((l) => l.includes("problem "));
  process.stdout.write(`room.pen: ${screens.length} screens${problems.length ? `\n${problems.join("\n")}` : ""}\n`);
}

// The new library component, at scale 2, so it can be reviewed on its own.
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => n.name.startsWith("Navigation / Skip link /"))
    .map((n) => n.id);
  const exportDir = mkdtempSync(join(tmpdir(), "pen-components-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:2})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  // pen.dev names each PNG after its node id, as the versioned ones are named.
  movePngs(
    exportDir,
    join(here, "png/components"),
    ids.map((id) => [`${id}.png`, `${id}.png`]),
    { replace: true },
  );
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["room", "components"];
for (const target of targets) {
  if (target === "components") components();
  else room();
}
