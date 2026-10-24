// #300: draws the gate's and the checker's decisions in Manage → Runs (the Gate and Checker columns, the decision
// filter, the filtered list, empty, and the run's detail) with the pen.dev headless editor (`pen interactive -o`),
// only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md). Every screen is a proposal:
// its name ends in "pending founder approval" (epic #3, P12). Never the text of a message or an answer (P11).
// Usage: node design/300-gate-audit/build.mjs [runs|detail|components]...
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
const PENDING = " · pending founder approval";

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

// Manage → Runs as design/22-runs draws it, with a fifth filter (the decision) and the Gate and Checker columns.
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
para(ht,"Description","Every run of an agent in Acme: who asked for it, what it cost and what the gate and the checker decided about its answer. Costs are estimates, from the tokens the model's provider reports and the model's prices.",14,"muted-foreground");
return main};
// The filters on the left; on the right, the total of every run that passes them, not of the page.
// cfg.tabs draws the alternative: the decision as tabs over the list instead of a fifth Select.
const toolbar=(main,cfg)=>{
const bar=fr(main,"Toolbar",{width:"fill_container",gap:S(4),alignItems:"end"});
const f=fr(bar,"Filters",{width:"fill_container",gap:S(2),alignItems:"center"});
const sel={};
const all=[["period",cfg.period||"Last 7 days"],["room",cfg.room||"All rooms"],["agent",cfg.agent||"All agents"],["state",cfg.state||"All states"]];
if(!cfg.tabs)all.push(["decision",cfg.decision||"All decisions"]);
for(const[k,label]of all){
const P="select-"+(cfg.open===k?"open":"default");sel[k]=ref(f,k[0].toUpperCase()+k.slice(1)+" filter",P,{[P+"-label"]:{content:label}},{width:k==="decision"?168:152})}
if(cfg.total){const t=fr(bar,"Total",{layout:"vertical",gap:S(0.5),alignItems:"end"});
tx(t,"Label","Estimated cost",12,"500","muted-foreground");
tx(t,"Amount",cfg.total[0],24,"600","foreground");
tx(t,"Count",cfg.total[1],12,"400","muted-foreground")}
if(cfg.tabs){const l=fr(main,"Decision tabs",{gap:S(1),padding:S(1),cornerRadius:R("lg"),fill:C("muted")});
for(const n of cfg.tabs){const P="tab-"+(n===cfg.tab?"active":"default");ref(l,n,P,{[P+"-label"]:{content:n}})}}
return sel};
const COLS=[["Agent","fill_container"],["Room",120],["Asked by",112],["Duration",64],["Steps",40],["Tokens",88],["Cost",64],["State",128],["Gate",88],["Checker",88]];
const BADGE={Done:"secondary",Working:"outline",Queued:"outline",Stopped:"outline",Failed:"destructive"};
// Gate: Released, Redone ×n, Held; Checker: Flagged, Not flagged, Error; "—" before a decision or with nothing posted.
const LOOK={Released:"secondary",Held:"destructive",Flagged:"destructive","Not flagged":"secondary",Error:"outline"};
const decision=(P,key,value)=>{const b="badge-"+(LOOK[value]||"outline");
return value==="—"?{[P+"-"+key+"-badge"]:{enabled:false},[P+"-"+key+"-none"]:{enabled:true}}
:{[P+"-"+key+"-badge"]:{type:"ref",ref:A+b,name:key==="gate"?"Gate":"Checker",descendants:{[A+b+"-label"]:{content:value}}}}};
const list=(main,runs,cfg)=>{
const t=fr(main,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
const hr=fr(t,"Columns",{width:"fill_container",gap:S(3),padding:[S(2),S(3)]});
for(const[c,w]of COLS)tx(hr,c,c,12,"500","muted-foreground",{textGrowth:"fixed-width",width:w});
if(!runs.length){const e=fr(t,"Empty",{width:"fill_container",height:200,layout:"vertical",gap:S(2),justifyContent:"center",alignItems:"center"});
ic(e,cfg.emptyIcon||"activity",20,"muted-foreground");tx(e,"Text",cfg.empty,14,"400","muted-foreground")}
const rows={};
for(const r of runs){const P="run-row-default",b="badge-"+BADGE[r.state];
rows[r.key]=ref(t,r.agent+" · "+r.room,P,{
[P+"-agent-name"]:{content:r.agent},[P+"-model"]:{content:r.model},[P+"-room-name"]:{content:r.room},
[P+"-requester-name"]:{content:r.by},[P+"-duration-text"]:{content:r.duration},[P+"-steps-text"]:{content:r.steps},
[P+"-tokens-text"]:{content:r.tokens},[P+"-cost-text"]:{content:r.cost},
[P+"-badge"]:{type:"ref",ref:A+b,name:"State",descendants:{[A+b+"-label"]:{content:r.state}}},
[P+"-reason"]:{enabled:!!r.reason,content:r.reason||""},
...decision(P,"gate",r.gate),...decision(P,"checker",r.checker)},
{width:"fill_container",...(r.key===cfg.active?{fill:C("muted")}:{})})}
if(cfg.more){const m=fr(main,"More",{width:"fill_container",justifyContent:"center"});btn(m,"outline","Load more")}
return rows};
// The open decision filter: a popover under the trigger, the chosen option checked (shadcn Select).
const options=(p,anchor,items,chosen)=>{const a=abs(p,anchor);
const m=fr(p,"Popover",{x:a.x,y:a.y+a.h+4,width:a.w,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){const P="menu-item-default-default";
ref(m,it,P,{[P+"-icon"]:{icon:"check",name:"Icon / Lucide / check",opacity:it===chosen?1:0},[P+"-label"]:{content:it,fontWeight:"400"}},{width:"fill_container"})}};
`;

// The run's detail: a Sheet from the right, 560 wide (docs/DESIGN.md: content beside the page that asks for reading
// room), over the list with the row chosen. Who, where, when and the cost; the gate's decisions in order; the
// checker's result. Ids, times, words and numbers only.
const DETAIL = `
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const rule=p=>fr(p,"Separator",{width:"fill_container",height:1,fill:C("border")});
const section=(p,title,body)=>{const s=fr(p,title,{width:"fill_container",layout:"vertical",gap:S(4)});
const h=fr(s,"Head",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(h,"Title",title,14,"600","foreground");para(h,"Description",body,13,"muted-foreground");return s};
const detail=(p,d)=>{
const sh=fr(p,"Run detail",{x:W-560,y:0,width:560,height:H,layout:"vertical",gap:S(6),padding:S(6),fill:C("background"),stroke:C("border"),strokeWidth:1});
const hd=fr(sh,"Header",{width:"fill_container",gap:S(3)});
const tt=fr(hd,"Texts",{width:"fill_container",layout:"vertical",gap:S(1)});
const tl=fr(tt,"Title",{gap:S(2),alignItems:"center"});
tx(tl,"Name",d.agent,18,"600","foreground");
const b="badge-"+d.badge;ref(tl,"State",b,{[b+"-label"]:{content:d.state}});
const rm=fr(tt,"Room",{gap:S(1),alignItems:"center"});ic(rm,"hash",16,"muted-foreground");tx(rm,"Name",d.room,14,"400","muted-foreground");
tx(tt,"Id",d.id,12,"400","muted-foreground");
ref(hd,"Close","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"x"}});
const facts=fr(sh,"Facts",{width:"fill_container",layout:"vertical",gap:S(3)});
for(const[l,v]of d.facts){const r=fr(facts,l,{width:"fill_container",gap:S(6)});
tx(r,"Label",l,14,"400","muted-foreground",{textGrowth:"fixed-width",width:120});tx(r,"Value",v,14,"400","foreground")}
rule(sh);
const g=section(sh,"Gate","Each answer is checked before it reaches the Room. When a check fails, the answer is written again, up to 2 times, and the Room keeps seeing \\""+d.agent+" is writing…\\".");
const steps=fr(g,"Decisions",{width:"fill_container",layout:"vertical",gap:S(4)});
for(const[k,time,reason]of d.steps){const P="gate-step-"+k.toLowerCase();
ref(steps,k+" · "+time,P,{[P+"-time"]:{content:time},[P+"-reason"]:{content:reason}},{width:"fill_container"})}
rule(sh);
const c=section(sh,"Checker","Reads the answer after it's posted and records what it finds. For now it only observes: it never holds or releases an answer.");
const[k,detailText,time]=d.checker;const P="checker-result-"+k.toLowerCase().replace(" ","-");
const cd=k==="None"?{[P+"-note"]:{content:detailText}}:{[P+"-detail"]:{content:detailText},[P+"-time"]:{content:time}};
ref(c,"Result",P,cd,{width:"fill_container"});
fr(sh,"Spacer",{width:"fill_container",height:"fill_container"});
para(sh,"Note","Only decisions, times and scores are kept here. The text of the answer is never shown.",12,"muted-foreground")};
`;

// Eight runs of the last seven days, newest first; Ana Souza is the Owner viewing. A run still working has no
// decision yet, and one that failed before writing an answer never reached the gate: both show "—".
const RUNS = [
  {
    key: "working",
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "launch-plan",
    by: "Ana Souza",
    duration: "—",
    steps: "2",
    tokens: "8.1k / 420",
    cost: "$0.0196",
    state: "Working",
    gate: "—",
    checker: "—",
  },
  {
    key: "redone-flagged",
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "launch-plan",
    by: "Bruno Lima",
    duration: "1m 12s",
    steps: "7",
    tokens: "31.0k / 2.4k",
    cost: "$0.0812",
    state: "Done",
    gate: "Redone ×2",
    checker: "Flagged",
  },
  {
    key: "released",
    agent: "Echo",
    model: "v1 · gpt-4.1-mini",
    room: "research",
    by: "Elisa Prado",
    duration: "18s",
    steps: "1",
    tokens: "3.2k / 410",
    cost: "$0.0019",
    state: "Done",
    gate: "Released",
    checker: "Not flagged",
  },
  {
    key: "held",
    agent: "Atlas",
    model: "v3 · gpt-4.1",
    room: "hiring",
    by: "Carla Dias",
    duration: "44s",
    steps: "6",
    tokens: "27.5k / 1.8k",
    cost: "$0.0694",
    state: "Failed",
    reason: "permissions changed",
    gate: "Held",
    checker: "—",
  },
  {
    key: "refused",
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
    gate: "—",
    checker: "—",
  },
  {
    key: "redone-error",
    agent: "Echo",
    model: "v1 · gpt-4.1-mini",
    room: "research",
    by: "Ana Souza",
    duration: "2m 40s",
    steps: "6",
    tokens: "34.1k / 2.9k",
    cost: "$0.0183",
    state: "Done",
    gate: "Redone ×1",
    checker: "Error",
  },
  {
    key: "scribe",
    agent: "Scribe",
    model: "v1 · gpt-4.1-nano",
    room: "design-review",
    by: "Bruno Lima",
    duration: "1m 3s",
    steps: "4",
    tokens: "9.6k / 700",
    cost: "$0.0012",
    state: "Done",
    gate: "Released",
    checker: "Not flagged",
  },
  {
    key: "scribe-flagged",
    agent: "Scribe",
    model: "v1 · gpt-4.1-nano",
    room: "general",
    by: "Carla Dias",
    duration: "12s",
    steps: "1",
    tokens: "4.0k / 300",
    cost: "$0.0005",
    state: "Done",
    gate: "Released",
    checker: "Flagged",
  },
];
const HELD_OR_REDONE = RUNS.filter((run) => run.gate === "Held" || run.gate.startsWith("Redone"));
const FLAGGED = RUNS.filter((run) => run.checker === "Flagged");
const DECISIONS = ["All decisions", "Held or redone", "Flagged"];
const WEEK = "Oct 10 – Oct 16";
const screen = (body) => `const main=page(screen);${body}`;
const toolbar = (cfg) => `const sel=toolbar(main,${JSON.stringify(cfg)});`;
const list = (runs, cfg = {}) => `const rows=list(main,${JSON.stringify(runs)},${JSON.stringify(cfg)});`;

const runsScreens = [
  [
    "Manage / Runs / Gate and checker",
    screen(`${toolbar({ total: ["$5.12", `38 runs · ${WEEK}`] })}${list(RUNS, { more: 1 })}`),
  ],
  [
    "Manage / Runs / Decision filter open",
    screen(
      `${toolbar({ decision: "All decisions", open: "decision", total: ["$5.12", `38 runs · ${WEEK}`] })}${list(RUNS, { more: 1 })}options(screen,sel.decision,${JSON.stringify(DECISIONS)},"All decisions")`,
    ),
  ],
  [
    "Manage / Runs / Held or redone",
    screen(`${toolbar({ decision: "Held or redone", total: ["$0.1689", `3 runs · ${WEEK}`] })}${list(HELD_OR_REDONE)}`),
  ],
  [
    "Manage / Runs / Flagged",
    screen(`${toolbar({ decision: "Flagged", total: ["$0.0817", `2 runs · ${WEEK}`] })}${list(FLAGGED)}`),
  ],
  [
    "Manage / Runs / Held or redone · Empty",
    screen(
      `${toolbar({ period: "Today", decision: "Held or redone", total: ["$0.00", "0 runs · Oct 16"] })}${list([], { empty: "No held or redone runs in this period.", emptyIcon: "shield-check" })}`,
    ),
  ],
  [
    "Manage / Runs / Flagged · Empty",
    screen(
      `${toolbar({ period: "Today", decision: "Flagged", total: ["$0.00", "0 runs · Oct 16"] })}${list([], { empty: "No flagged runs in this period.", emptyIcon: "shield-check" })}`,
    ),
  ],
  [
    "Manage / Runs / Alternative · Decision as tabs",
    screen(
      `${toolbar({ tabs: ["All runs", "Held or redone", "Flagged"], tab: "Held or redone", total: ["$0.1689", `3 runs · ${WEEK}`] })}${list(HELD_OR_REDONE)}`,
    ),
  ],
];

const detailScreen = (key, d) =>
  screen(
    `${toolbar({ total: ["$5.12", `38 runs · ${WEEK}`] })}${list(RUNS, { more: 1, active: key })}scrim(screen);detail(screen,${JSON.stringify(d)})`,
  );

const detailScreens = [
  [
    "Manage / Runs / Detail · Redone and flagged",
    detailScreen("redone-flagged", {
      agent: "Atlas",
      room: "launch-plan",
      id: "run_01JBX7Q2M8F4T6WZ",
      badge: "secondary",
      state: "Done",
      facts: [
        ["Asked by", "Bruno Lima"],
        ["Started", "Oct 16, 14:01:58"],
        ["Agent", "v3 · gpt-4.1"],
        ["Cost", "$0.0812"],
      ],
      steps: [
        ["Redone", "14:02:11", "permissions changed"],
        ["Redone", "14:02:19", "citation outside the Room"],
        ["Released", "14:02:26", "posted to the Room"],
      ],
      checker: ["Flagged", "Score 0.91", "14:02:28"],
    }),
  ],
  [
    "Manage / Runs / Detail · Held",
    detailScreen("held", {
      agent: "Atlas",
      room: "hiring",
      id: "run_01JBX52KD3R9N1QC",
      badge: "destructive",
      state: "Failed",
      facts: [
        ["Asked by", "Carla Dias"],
        ["Started", "Oct 16, 11:20:03"],
        ["Agent", "v3 · gpt-4.1"],
        ["Cost", "$0.0694"],
      ],
      steps: [
        ["Redone", "11:20:17", "permissions changed"],
        ["Redone", "11:20:31", "permissions changed"],
        ["Held", "11:20:47", "permissions changed · no redos left, nothing was posted"],
      ],
      checker: ["None", "The run posted nothing, so there was nothing to check."],
    }),
  ],
  [
    "Manage / Runs / Detail · Released, checker error",
    detailScreen("redone-error", {
      agent: "Echo",
      room: "research",
      id: "run_01JBWZ8H6V0E2S7M",
      badge: "secondary",
      state: "Done",
      facts: [
        ["Asked by", "Ana Souza"],
        ["Started", "Oct 15, 16:44:10"],
        ["Agent", "v1 · gpt-4.1-mini"],
        ["Cost", "$0.0183"],
      ],
      steps: [
        ["Redone", "16:45:32", "citation outside the Room"],
        ["Released", "16:46:50", "posted to the Room"],
      ],
      checker: ["Error", "timeout · no answer in 10 s", "16:47:00"],
    }),
  ],
];

const FILES = {
  runs: { prelude: MANAGE, screens: runsScreens },
  detail: { prelude: MANAGE + DETAIL, screens: detailScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screens: drawn } = FILES[file];
  const screens = drawn.map(([name, body]) => [`${name}${PENDING}`, body]);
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
  // A literal, not PENDING: emptying PENDING must fail here too. The founder's approval is pending (epic #3, P12).
  const unmarked = doc.children.map((n) => n.name).filter((name) => !name.endsWith(" · pending founder approval"));
  if (unmarked.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`${file}: screens without "pending founder approval": ${unmarked.join(", ")}`);
  }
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

// The library components this issue added or changed, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS = /^Agents \/ (Run row|Gate step|Checker result) \//;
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
