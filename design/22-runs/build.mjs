// #22: draws Manage → Runs, the workspace's runs for its Owners, with the pen.dev headless editor
// (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/22-runs/build.mjs [runs|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { movePngs } from "../move-pngs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WIDTH = 1440;
const HEIGHT = 900;

// Helpers shared by every execute call; each call has its own scope, so they are sent every time.
const PRELUDE = `
const A="agora:";
const V=k=>"$"+A+k, C=n=>V("color/"+n), S=n=>V("spacing/"+n), R=n=>V("radius/"+n);
const key=k=>k.split("/").map(s=>A+s).join("/");
const desc=d=>Object.fromEntries(Object.entries(d||{}).map(([k,v])=>[key(k),v]));
const fr=(p,name,o)=>Insert(p,{type:"frame",name,...o});
const tx=(p,name,content,size,weight,color,o)=>Insert(p,{type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const para=(p,name,content,size,color,o)=>tx(p,name,content,size,"400",color,{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5,...o});
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...(icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{})},rest)};
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
const W=${WIDTH}, H=${HEIGHT};
`;

// Manage → Runs: the Manage sidebar of design/21-owner-rooms with a third item, a total of the period, the filters
// and the list of runs, newest first, a page at a time.
const MANAGE = `
const sidebar=p=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const nav=fr(s,"Areas",{gap:S(1)});
for(const[n,i,on]of[["Work","panels-top-left",0],["Library","library",0],["Manage","settings-2",1]]){
const b=fr(nav,n,on?{height:40,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("lg"),fill:C("secondary")}:{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("lg")});
ic(b,i,20,on?"foreground":"sidebar-foreground");if(on)tx(b,"Label",n,13,"500","foreground")}
const ws=fr(s,"Workspace",{width:"fill_container",height:44,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-accent"),stroke:C("sidebar-border"),strokeWidth:1});
const m=fr(ws,"Mark",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("secondary")});
tx(m,"Initials","AC",11,"500","foreground");tx(ws,"Name","Acme",13,"500","sidebar-foreground");
const g=fr(s,"Manage",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Manage",12,"400","sidebar-foreground",{opacity:0.64});
for(const[n,i,on]of[["Members","users",0],["All rooms","messages-square",0],["Runs","activity",1]]){
const it=fr(g,"Item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-primary")}:{})});
const c=on?"sidebar-primary-foreground":"sidebar-foreground";ic(it,i,20,c);tx(it,"Name",n,13,on?"500":"400",c)}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const page=p=>{
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg);
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(6),padding:[S(10),S(12)]});
const ht=fr(main,"Header",{width:"fill_container",layout:"vertical",gap:S(1.5)});
tx(ht,"Title","Runs",24,"600","foreground");
para(ht,"Description","Every run of an agent in Acme: who asked for it, how long it took and what it cost. Costs are estimates, from the tokens the model's provider reports and the model's prices.",14,"muted-foreground");
return main};
// The filters on the left; on the right, the total of every run that passes them, not of the page.
const toolbar=(main,cfg)=>{
const bar=fr(main,"Toolbar",{width:"fill_container",gap:S(4),alignItems:"end"});
const f=fr(bar,"Filters",{width:"fill_container",gap:S(2),alignItems:"center"});
const sel={};
for(const[k,label]of[["period",cfg.period||"Last 7 days"],["room",cfg.room||"All rooms"],["agent",cfg.agent||"All agents"],["state",cfg.state||"All states"]]){
const P="select-"+(cfg.open===k?"open":"default");sel[k]=ref(f,k[0].toUpperCase()+k.slice(1)+" filter",P,{[P+"-label"]:{content:label}},{width:160})}
if(cfg.total){const t=fr(bar,"Total",{layout:"vertical",gap:S(0.5),alignItems:"end"});
tx(t,"Label","Estimated cost",12,"500","muted-foreground");
tx(t,"Amount",cfg.total[0],24,"600","foreground");
tx(t,"Count",cfg.total[1],12,"400","muted-foreground")}
return sel};
const COLS=[["Agent","fill_container"],["Room",144],["Asked by",128],["Duration",72],["Steps",48],["Tokens",104],["Cost",72],["State",176]];
const BADGE={Done:"secondary",Working:"outline",Queued:"outline",Stopped:"outline",Failed:"destructive"};
const list=(main,runs,cfg)=>{
const t=fr(main,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
const hr=fr(t,"Columns",{width:"fill_container",gap:S(4),padding:[S(2),S(3)]});
for(const[c,w]of COLS)tx(hr,c,c,12,"500","muted-foreground",{textGrowth:"fixed-width",width:w});
if(!runs.length){const e=fr(t,"Empty",{width:"fill_container",height:200,layout:"vertical",gap:S(2),justifyContent:"center",alignItems:"center"});
ic(e,"activity",20,"muted-foreground");tx(e,"Text",cfg.empty,14,"400","muted-foreground")}
for(const r of runs){const P="run-row-default",b="badge-"+BADGE[r.state];
ref(t,r.agent+" · "+r.room,P,{
[P+"-agent-name"]:{content:r.agent},[P+"-model"]:{content:r.model},[P+"-room-name"]:{content:r.room},
[P+"-requester-name"]:{content:r.by},[P+"-duration-text"]:{content:r.duration},[P+"-steps-text"]:{content:r.steps},
[P+"-tokens-text"]:{content:r.tokens},[P+"-cost-text"]:{content:r.cost},
[P+"-badge"]:{type:"ref",ref:A+b,name:"State",descendants:{[A+b+"-label"]:{content:r.state}}},
[P+"-reason"]:{enabled:!!r.reason,content:r.reason||""}},{width:"fill_container"})}
if(cfg.more){const m=fr(main,"More",{width:"fill_container",justifyContent:"center"});btn(m,"outline","Load more")}};
// The open State filter: a popover under the trigger, the chosen state checked (shadcn Select).
const options=(p,anchor,items,chosen)=>{const a=abs(p,anchor);
const m=fr(p,"Popover",{x:a.x,y:a.y+a.h+4,width:a.w,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){const P="menu-item-default-default";
ref(m,it,P,{[P+"-icon"]:{icon:"check",name:"Icon / Lucide / check",opacity:it===chosen?1:0},[P+"-label"]:{content:it,fontWeight:"400"}},{width:"fill_container"})}};
const errorNotice=(main,text)=>ref(main,"Load failed","notice-error",{"notice-error-text":{content:text}},{width:"fill_container"});
`;

// Eight runs of the last seven days, newest first; Ana Souza is the Owner viewing. A run still working has no
// duration yet; one that stopped or failed says why, in the words of its code.
const RUNS = [
  {
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "launch-plan",
    by: "Ana Souza",
    duration: "—",
    steps: "2",
    tokens: "8.1k / 420",
    cost: "$0.0196",
    state: "Working",
  },
  {
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "launch-plan",
    by: "Bruno Lima",
    duration: "1m 12s",
    steps: "3",
    tokens: "12.4k / 860",
    cost: "$0.0318",
    state: "Done",
  },
  {
    agent: "Echo",
    model: "v1 · gpt-4.1-mini",
    room: "research",
    by: "Elisa Prado",
    duration: "18s",
    steps: "1",
    tokens: "3.2k / 410",
    cost: "$0.0019",
    state: "Done",
  },
  {
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "hiring",
    by: "Carla Dias",
    duration: "31m 4s",
    steps: "64",
    tokens: "1.2M / 38.0k",
    cost: "$2.7040",
    state: "Stopped",
    reason: "step limit",
  },
  {
    agent: "Atlas",
    model: "v2 · gpt-4.1",
    room: "general",
    by: "Diego Rocha",
    duration: "6s",
    steps: "1",
    tokens: "2.1k / 0",
    cost: "$0.0042",
    state: "Failed",
    reason: "model refused",
  },
  {
    agent: "Echo",
    model: "v1 · gpt-4.1-mini",
    room: "research",
    by: "Ana Souza",
    duration: "2m 40s",
    steps: "4",
    tokens: "22.8k / 1.9k",
    cost: "$0.0121",
    state: "Done",
  },
  {
    agent: "Scribe",
    model: "v1 · gpt-4.1-nano",
    room: "design-review",
    by: "Bruno Lima",
    duration: "1m 3s",
    steps: "4",
    tokens: "0 / 0",
    cost: "$0.0000",
    state: "Failed",
    reason: "model unavailable",
  },
  {
    agent: "Scribe",
    model: "v1 · gpt-4.1-nano",
    room: "general",
    by: "Carla Dias",
    duration: "12s",
    steps: "1",
    tokens: "4.0k / 300",
    cost: "$0.0005",
    state: "Done",
  },
];
const FAILED = RUNS.filter((run) => run.state === "Failed");
const STATES = ["All states", "Done", "Working", "Queued", "Stopped", "Failed"];
const screen = (body) => `const main=page(screen);${body}`;

const runsScreens = [
  [
    "Manage / Runs / Default",
    screen(
      `toolbar(main,${JSON.stringify({ total: ["$5.06", "38 runs · Oct 10 – Oct 16"] })});list(main,${JSON.stringify(RUNS)},{more:1})`,
    ),
  ],
  [
    "Manage / Runs / State filter open",
    screen(
      `const sel=toolbar(main,${JSON.stringify({ state: "Failed", open: "state", total: ["$0.0042", "2 runs · Oct 10 – Oct 16"] })});list(main,${JSON.stringify(FAILED)},{});options(screen,sel.state,${JSON.stringify(STATES)},"Failed")`,
    ),
  ],
  [
    "Manage / Runs / Filtered by state",
    screen(
      `toolbar(main,${JSON.stringify({ state: "Failed", total: ["$0.0042", "2 runs · Oct 10 – Oct 16"] })});list(main,${JSON.stringify(FAILED)},{})`,
    ),
  ],
  [
    "Manage / Runs / Empty",
    screen(
      `toolbar(main,${JSON.stringify({ period: "Today", total: ["$0.00", "0 runs · Oct 16"] })});list(main,[],{empty:"No runs in this period."})`,
    ),
  ],
  ["Manage / Runs / Load failed", screen(`toolbar(main,{});errorNotice(main,"Couldn't load the runs. Try again.")`)],
];

const FILES = { runs: { prelude: MANAGE, screens: runsScreens } };

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screens } = FILES[file];
  const pen = join(here, `${file}.pen`);
  mkdirSync(join(here, "png"), { recursive: true });
  mkdirSync(join(here, "logs"), { recursive: true });
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), `pen-${file}-`));
  const gap = 160;
  const commands = screens.map(([name, body], i) => {
    const position = { x: (i % 4) * (WIDTH + gap), y: Math.floor(i / 4) * (HEIGHT + gap) };
    const frame = { type: "frame", name, ...position, width: WIDTH, height: HEIGHT, layout: "none", clip: true };
    const input = `${PRELUDE}${prelude}screen=Insert(document,${JSON.stringify({ ...frame, fill: "$agora:color/background" })});\n${body}`;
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
  writeFileSync(join(here, "logs", `${file}.txt`), stripVTControlCharacters(output));
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output)) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`${file}: pen failed, see logs/${file}.txt`);
  }
  const doc = JSON.parse(readFileSync(pen, "utf8"));
  // The screens drawn, not the PNGs in exportDir: pen.dev can exit 0 with some of them missing (#224).
  const ids = new Map(doc.children.map((n) => [n.name, n.id]));
  movePngs(
    exportDir,
    join(here, "png"),
    screens.map(([name]) => [`${ids.get(name)}.png`, `${slug(name)}.png`]),
  );
  const problems = output.split("\n").filter((l) => l.includes("problem "));
  process.stdout.write(`${file}.pen: ${screens.length} screens${problems.length ? `\n${problems.join("\n")}` : ""}\n`);
}

// The library component this issue added, one PNG, so it can be reviewed on its own.
const NEW_COMPONENTS = /^Agents \/ Run row \//;
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => NEW_COMPONENTS.test(n.name))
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

const targets = process.argv.length > 2 ? process.argv.slice(2) : [...Object.keys(FILES), "components"];
for (const target of targets) {
  if (target === "components") components();
  else build(target);
}
