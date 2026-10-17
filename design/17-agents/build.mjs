// #17: draws the agents of a Room in the Members panel, the Add agent dialog, the mention list over the composer,
// the mentions in the composer and in the conversation, and the "@" of a Room in the sidebar, with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/17-agents/build.mjs [members-agents|add-agent|mentions|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const lead=(v,icon)=>icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{};
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...lead(v,icon)},rest)};
const OT=(name,content,size,weight,color,o)=>({type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const OF=(name,o,children)=>({type:"frame",name,...o,children});
const OR=(name,id,d,o)=>({type:"ref",name,ref:A+id,descendants:desc(d),...o});
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
const W=${WIDTH}, H=${HEIGHT};
`;

// The Room as the app lays it out (apps/web/src/components/agora/room-view.tsx), as in design/members-panel: the
// Work sidebar, the Room with its header, conversation and composer, and the Members panel beside it when it is open.
const ROOM = `
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],carla:["Carla Dias","CD"],diego:["Diego Rocha","DR"],atlas:["Atlas","AT"],nova:["Nova","NO"],scout:["Scout","SC"]};
const face=(p,who,o)=>{const[n,ini]=PEOPLE[who];return ref(p,n,"avatar-person-online",{"avatar-person-online-initials":{content:ini}},o)};
const ROOMS=[["general"],["launch-plan"],["research"],["budget-review"]];
const sidebar=(p,me,open,mentioned)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const[n]of ROOMS){const P="room-item-"+(n===open?"selected":"default")+"-"+(mentioned.includes(n)?"mentioned":"plain");
ref(g,"Room item / "+n,P,{[P+"-name"]:{content:n}},{width:"fill_container"})}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,PEOPLE[me][0],"avatar-person",{"avatar-person-initials":{content:PEOPLE[me][1]}});
tx(f,"Name",PEOPLE[me][0],13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
// A piece of a message or of the draft: text, or a mention of an agent or a person.
const piece=(place,part,weight)=>typeof part==="string"?OT("Text",part,14,weight,"foreground",{lineHeight:1.5}):OR("Mention","mention-"+part[0]+"-"+place,{["mention-"+part[0]+"-"+place+"-name"]:{content:"@"+PEOPLE[part[1]][0]}});
const message=(p,who,me,parts,mentionsYou)=>{const own=who===me,v=own?"message-end-default":mentionsYou?"message-start-mentions-you":"message-start-default";
const plain=parts.every(x=>typeof x==="string");
const d={[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(plain)d[v+"-text"]={content:parts.join("")};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
const m=ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"});
if(!plain)Replace(m+"/"+A+v+"-text",OF("Text",{width:"fill_container",layout:"horizontal",gap:S(1),alignItems:"center"},parts.map(x=>piece("message",x,"400"))));
return m};
const line=(p,event,text)=>ref(p,"System line / "+event,"system-line-"+event,{["system-line-"+event+"-text"]:{content:text}},{width:"fill_container"});
// The Members panel: the people, then the agents under a heading of their own; only an admin adds and removes them.
const panel=(p,cfg)=>{
const pn=fr(p,"Members panel",{width:344,height:"fill_container",layout:"vertical",gap:S(4),padding:S(4)});
ref(pn,"Side panel header","side-panel-header-members");
if(cfg.admin)btn(pn,"outline","Add people",{icon:"user-plus"});
if(cfg.error)ref(pn,"Error","notice-error",{"notice-error-text":{content:cfg.error}},{width:"fill_container"});
const list=fr(pn,"Members",{width:"fill_container",layout:"vertical",gap:S(1)});
for(const m of cfg.members){const P="member-row-default";const[n,ini]=PEOPLE[m.key];
ref(list,n,P,{[P+"-name"]:{content:n+(m.key===cfg.me?" (you)":"")},[P+"-role"]:{content:m.role},[P+"-menu"]:{enabled:!!cfg.admin||m.key===cfg.me},[P+"-avatar/avatar-person-initials"]:{content:ini}},{width:"fill_container"})}
const sec=fr(pn,"Agents",{width:"fill_container",layout:"vertical",gap:S(2)});
const h=fr(sec,"Heading",{width:"fill_container",gap:S(2),alignItems:"center"});
tx(h,"Title","Agents",12,"500","muted-foreground",{textGrowth:"fixed-width",width:"fill_container"});
if(cfg.admin)btn(h,"outline","Add agent",{icon:"bot"});
const rows={};
if(cfg.agents.length===0){const e=fr(sec,"Empty",{width:"fill_container",padding:[0,S(3)]});
tx(e,"Text","No agents yet. Add one to make it available to mention.",12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})}
else{const al=fr(sec,"Agent list",{width:"fill_container",layout:"vertical",gap:S(1)});
for(const a of cfg.agents){const P="agent-row-"+(a.key===cfg.active?"active":"default");const[n,ini]=PEOPLE[a.key];
rows[a.key]=ref(al,n,P,{[P+"-name"]:{content:n},[P+"-avatar/avatar-person-initials"]:{content:ini},[P+"-archived"]:{enabled:!!a.archived},[P+"-menu"]:{enabled:!!cfg.admin}},{width:"fill_container"})}}
return rows};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me,"launch-plan",cfg.mentioned||[]);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","launch-plan",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
const on=fr(h,"Online",{gap:S(1),alignItems:"center"});face(on,"bruno");
ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users",fill:C("foreground")}},cfg.panel?{fill:C("secondary")}:{});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end"});
for(const item of cfg.log)item[0]==="line"?line(log,item[1],item[2]):message(log,item[1],cfg.me,item[2],item[3]);
// What to fix in the message, on the line above the composer, which turns red (composer.tsx).
if(cfg.refusal)tx(main,"Note",cfg.refusal,12,"500","destructive");
const P="composer-with-mention-button";
const comp=ref(main,"Composer",P,{[P+"-placeholder"]:{content:"Message launch-plan…"}},{width:"fill_container",...(cfg.refusal?{stroke:C("destructive")}:{})});
if(cfg.draft)Replace(comp+"/"+A+P+"-placeholder",OF("Draft",{layout:"horizontal",alignItems:"center"},cfg.draft.map(x=>piece("composer",x,"400"))));
const rows=cfg.panel?(fr(pg,"Separator",{width:1,height:"fill_container",fill:C("border")}),panel(pg,{...cfg.panel,me:cfg.me})):{};
return {rows,comp}};
// The list opens over the composer, as wide as it, 8 above it (mention-list.tsx).
const mentionList=(screen,comp,state,d)=>{const L="mention-list-"+state;const a=abs(screen,comp);
const l=ref(screen,"Mention list",L,d||{},{x:a.x,y:0,width:a.w});const b=abs(screen,l);Update(l,{y:a.y-8-b.h});return l};
const menu=(p,anchor,items)=>{const a=abs(p,anchor);
const m=fr(p,"Menu",{x:a.x+a.w-12-280,y:a.y+a.h-8,width:280,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){const P="menu-item-"+(it.danger?"destructive":"default")+"-default";
ref(m,it.label,P,{[P+"-icon"]:{icon:it.icon,name:"Icon / Lucide / "+it.icon},[P+"-label"]:{content:it.label}},{width:"fill_container"})}
return m};
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d)=>ref(p,"Dialog",id,d,{x:(W-560)/2,y:150});
`;

const LOG = [
  ["line", "agent-added", "Ana Souza added Atlas"],
  ["message", "bruno", ["The draft of the launch plan is in the doc. Can someone check the dates before Friday?"]],
  ["message", "ana", [["agent", "atlas"], "can you sum up the open questions?"]],
];
// Ana is an admin of launch-plan; Diego is a member.
const MEMBERS = [
  { key: "ana", role: "Admin" },
  { key: "bruno", role: "Admin" },
  { key: "carla", role: "Member" },
  { key: "diego", role: "Member" },
];
const AGENTS = [{ key: "atlas" }, { key: "nova", archived: 1 }];
const asAdmin = (panel = {}, room = {}) =>
  JSON.stringify({ me: "ana", log: LOG, panel: { admin: 1, members: MEMBERS, agents: AGENTS, ...panel }, ...room });

// Removing an agent is destructive: an Alert names it and says what follows (docs/DESIGN.md, "Ação destrutiva").
const alert = (state, primary, note) => {
  const P = `dialog-alert-small-${state}`;
  const label = `${P}-primary/button-destructive${state === "submitting" ? "-loading" : ""}-label`;
  return `scrim(screen);ref(screen,"Dialog",${JSON.stringify(P)},${JSON.stringify({
    [`${P}-title`]: { content: "Remove Atlas from launch-plan?" },
    [`${P}-description`]: {
      content: "Atlas stops being available to mention in launch-plan. An admin can add it again later.",
    },
    [label]: { content: primary },
    ...(note && { [`${P}-note`]: { content: note } }),
  })},{x:(W-440)/2,y:300})`;
};

const membersScreens = [
  ["Room / Members / Agents, admin view", `room(screen,${asAdmin()})`],
  [
    "Room / Members / Agents, member view",
    `room(screen,${JSON.stringify({ me: "diego", log: LOG, panel: { members: MEMBERS, agents: AGENTS } })})`,
  ],
  ["Room / Members / No agents yet", `room(screen,${asAdmin({ agents: [] }, { log: LOG.slice(1, 2) })})`],
  [
    "Room / Members / Menu of an agent",
    `const r=room(screen,${asAdmin({ active: "atlas" })});menu(screen,r.rows.atlas,[{label:"Remove from Room",icon:"user-minus",danger:1}])`,
  ],
  ["Room / Members / Remove an agent", `room(screen,${asAdmin()});${alert("default", "Remove")}`],
  [
    "Room / Members / Removing an agent",
    `room(screen,${asAdmin()});${alert("submitting", "Removing…", "Removing Atlas…")}`,
  ],
  [
    "Room / Members / Removing an agent failed",
    `room(screen,${asAdmin()});${alert("submit-error", "Remove", "Could not reach the API.")}`,
  ],
  [
    "Room / Members / Agent removed",
    `room(screen,${asAdmin({ agents: [{ key: "nova", archived: 1 }] }, { log: [...LOG, ["line", "agent-removed", "Ana Souza removed Atlas"]] })})`,
  ],
];

// Add agent: Overlay / Dialog, Kind=Form, Size=Medium, with the search and the catalog's agents in the body slot.
const ADD = `
const AGENT_DETAIL={atlas:"Summarizes long threads and drafts replies.",nova:"Answers questions about the launch plan.",scout:"Researches competitors on the web."};
const option=(who,chosen)=>{const P="mention-option-agent-default";const[n,ini]=PEOPLE[who];
return OR(n,P,{[P+"-name"]:{content:n},[P+"-avatar/avatar-person-initials"]:{content:ini},[P+"-detail"]:{enabled:true,content:AGENT_DETAIL[who]},[P+"-check"]:{enabled:chosen}},{width:"fill_container"})};
const addAgent=(state,cfg)=>{
const P="dialog-form-medium-"+state;
const primary=P+"-primary/button-default"+(state==="submitting"?"-loading":"")+"-label";
const d={[P+"-title"]:{content:"Add agent"},[P+"-description"]:{content:"Add agents of the workspace to launch-plan."},[primary]:{content:cfg.primary}};
if(cfg.note)d[P+"-note"]={content:cfg.note};
const dlg=dialog(screen,P,d);
// With nothing chosen, the primary action is off.
if(cfg.off)Update(dlg+"/"+A+P+"-primary",{opacity:0.5});
const listed=cfg.agents.length?cfg.agents.map(([who,chosen])=>option(who,!!chosen)):[OT("Empty",cfg.empty,14,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})];
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[
OF("Field",{width:"fill_container",layout:"vertical",gap:S(2)},[
OT("Label","Search",13,"400","foreground"),
OF("Input",{width:"fill_container",padding:S(3),cornerRadius:R("md"),fill:C("background"),stroke:C(cfg.query?"ring":"input"),strokeWidth:cfg.query?2:1},[OT("Value",cfg.query||"Search agents by name",14,"400",cfg.query?"foreground":"muted-foreground")]),
OT("Hint","Only admins can add agents. An agent acts only when someone in the Room mentions it.",12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]),
OF("Agents",{width:"fill_container",layout:"vertical",gap:S(2)},[OT("Heading","AGENTS IN THE WORKSPACE",12,"500","muted-foreground"),...listed])]))};
`;
const THREE = [["atlas"], ["nova"], ["scout"]];
const CHOSEN = [["atlas", 1], ["nova"], ["scout", 1]];
const addScreens = [
  ["Room / Add agent / Default", `addAgent("default",{agents:${JSON.stringify(THREE)},primary:"Add agents",off:1})`],
  ["Room / Add agent / Two chosen", `addAgent("default",{agents:${JSON.stringify(CHOSEN)},primary:"Add 2 agents"})`],
  ["Room / Add agent / Adding", `addAgent("submitting",{agents:${JSON.stringify(CHOSEN)},primary:"Adding…"})`],
  [
    "Room / Add agent / Add failed",
    `addAgent("submit-error",{agents:${JSON.stringify([["nova"], ["scout", 1]])},primary:"Add 1 agent",note:"Could not reach the API."})`,
  ],
  [
    "Room / Add agent / No match",
    `addAgent("default",{agents:[],query:"zeta",empty:"No agent matches the search.",primary:"Add agents",off:1})`,
  ],
  [
    "Room / Add agent / Every agent is in the Room",
    `addAgent("default",{agents:[],empty:"Every active agent of the workspace is already in this Room.",primary:"Add agents",off:1})`,
  ],
].map(([name, body]) => [name, `room(screen,${asAdmin()});scrim(screen);${body}`]);

// Mentions: the list over the composer, the mention in the draft and in the conversation, and the "@" in the list.
const withoutPanel = (room) => JSON.stringify({ me: "ana", log: LOG, ...room });
const MENTIONED = [
  ["line", "agent-added", "Ana Souza added Atlas"],
  ["message", "bruno", ["Atlas, the budget numbers changed this morning."]],
  ["message", "carla", [["person", "ana"], "can you confirm the dates with", ["agent", "atlas"], "?"], 1],
  ["message", "ana", [["agent", "atlas"], "sum up what changed for", ["person", "carla"]]],
];
const mentionScreens = [
  [
    "Room / Mentions / Mention list",
    `const r=room(screen,${withoutPanel({ draft: ["Can you check this, @a"] })});mentionList(screen,r.comp,"default")`,
  ],
  [
    "Room / Mentions / No agents in the Room",
    `const r=room(screen,${withoutPanel({ draft: ["@"] })});mentionList(screen,r.comp,"no-agents")`,
  ],
  [
    "Room / Mentions / Mention in the draft",
    `room(screen,${withoutPanel({ draft: [["agent", "atlas"], " sum up the plan"] })})`,
  ],
  [
    "Room / Mentions / Mention not available",
    `room(screen,${withoutPanel({ draft: [["agent", "atlas"], " sum up the plan"], refusal: "Atlas is no longer available in this Room. Remove the mention to send." })})`,
  ],
  ["Room / Mentions / Mentions in the conversation", `room(screen,${withoutPanel({ log: MENTIONED })})`],
  [
    "Work / Rooms / Mentioned",
    `room(screen,${withoutPanel({ log: MENTIONED, mentioned: ["research", "budget-review"] })})`,
  ],
];

const FILES = {
  "members-agents": { prelude: ROOM, screens: membersScreens },
  "add-agent": { prelude: ROOM + ADD, screens: addScreens },
  mentions: { prelude: ROOM, screens: mentionScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screens } = FILES[file];
  const pen = join(here, `${file}.pen`);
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

// The library components this issue added, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS =
  /^Agents \/ (Agent badge|Mention option)|^Room \/ Agent row|^Conversation \/ (Mention|Mention list) \/|^Room \/ Composer \/ State=With mention button|^Navigation \/ Room item|Event=Agent|State=Mentions you/;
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
