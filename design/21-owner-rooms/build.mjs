// #21: draws a workspace Owner reading a Room they are not in (read-only, then joining), the notice every member
// sees in the Members panel, and Manage → All rooms with its Access log, with the pen.dev headless editor
// (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/21-owner-rooms/build.mjs [room-read-only|all-rooms|components]...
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
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],carla:["Carla Dias","CD"],diego:["Diego Rocha","DR"],elisa:["Elisa Prado","EP"]};
const NOTICE="Workspace Owners can read this conversation.";
`;

// The Room as in design/members-panel/build.mjs (apps/web/src/components/agora/room-view.tsx), with two changes:
// the Work sidebar lists only the viewer's Rooms (a Room read as Owner is not there, and nothing is selected),
// and a viewer who is not a member gets Room / Read-only bar in place of the composer.
const ROOM = `
const face=(p,who,online,o)=>{const[n,ini]=PEOPLE[who];return online?ref(p,n,"avatar-person-online",{"avatar-person-online-initials":{content:ini}},o):ref(p,n,"avatar-person",{"avatar-person-initials":{content:ini}},o)};
const sidebar=(p,me,rooms,current)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of rooms){const on=n===current;
const it=fr(g,"Room item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-accent")}:{})});
ic(it,"hash",18,"sidebar-foreground");tx(it,"Name",n,13,on?"500":"400","sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
face(f,me,false);tx(f,"Name",PEOPLE[me][0],13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const message=(p,who,me,text)=>{const own=who===me,v=own?"message-end-default":"message-start-default";
const d={[v+"-text"]:{content:text},[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
return ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"})};
const line=(p,event,text)=>ref(p,"System line / "+event,"system-line-"+event,{["system-line-"+event+"-text"]:{content:text}},{width:"fill_container"});
// Every member sees the notice at the top of the panel; it never says who opened the Room or when (#21).
const panel=(p,cfg)=>{
const pn=fr(p,"Members panel",{width:344,height:"fill_container",layout:"vertical",gap:S(4),padding:S(4)});
ref(pn,"Side panel header","side-panel-header-members");
ref(pn,"Owners can read","notice-info",{"notice-info-icon":{icon:"eye",name:"Icon / Lucide / eye"},"notice-info-text":{content:NOTICE}},{width:"fill_container"});
const list=fr(pn,"Members",{width:"fill_container",layout:"vertical",gap:S(1)});
for(const m of cfg.members){const P="member-row-default";const[n,ini]=PEOPLE[m.key];
const d={[P+"-name"]:{content:n+(m.key===cfg.me?" (you)":"")},[P+"-role"]:{content:m.role},[P+"-menu"]:{enabled:!!m.menu}};
if(m.online)d[P+"-avatar"]={type:"ref",ref:A+"avatar-person-online",name:"Avatar",descendants:{[A+"avatar-person-online-initials"]:{content:ini}}};
else d[P+"-avatar/avatar-person-initials"]={content:ini};
ref(list,n,P,d,{width:"fill_container"})}};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me,cfg.rooms,cfg.current);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","launch-plan",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
// Who else has the Room open; an Owner reading without being a member never shows here (#21).
const on=fr(h,"Online",{gap:S(1),alignItems:"center"});
for(const who of cfg.online.filter(w=>w!==cfg.me))face(on,who,true);
ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users",fill:C("foreground")}},cfg.panel?{fill:C("secondary")}:{});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end"});
for(const item of cfg.log)item[0]==="line"?line(log,item[1],item[2]):message(log,item[1],cfg.me,item[2]);
if(cfg.readOnly){const P="read-only-bar-"+cfg.readOnly;ref(main,"Read-only bar",P,{},{width:"fill_container"})}
else ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"});
if(!cfg.panel)return;
fr(pg,"Separator",{width:1,height:"fill_container",fill:C("border")});
panel(pg,{...cfg.panel,me:cfg.me})};
`;

// launch-plan without Ana: Bruno and Carla are its admins. Ana is an Owner of Acme and a member of general and
// research only, so those are the only Rooms in her sidebar.
const LOG = [
  ["line", "added", "Bruno Lima added Diego Rocha"],
  ["message", "bruno", "The draft of the launch plan is in the doc. Can someone check the dates before Friday?"],
  ["message", "diego", "On it. Carla, can you take the budget part?"],
  ["line", "promoted", "Carla Dias is now an admin"],
  ["message", "carla", "Sure, I'll have it by tomorrow."],
];
const MEMBERS = [
  { key: "bruno", role: "Admin", online: 1 },
  { key: "carla", role: "Admin", online: 1 },
  { key: "diego", role: "Member" },
  { key: "elisa", role: "Member" },
];
const ONLINE = ["bruno", "carla"];
const reading = (cfg = {}) =>
  JSON.stringify({ me: "ana", rooms: ["general", "research"], online: ONLINE, log: LOG, readOnly: "default", ...cfg });
// After joining: the Room is in her sidebar, selected; she is a Member (never "Owner" inside a Room) at the end of
// the list, with only her own menu, and the conversation records it.
const JOINED = JSON.stringify({
  me: "ana",
  rooms: ["general", "launch-plan", "research"],
  current: "launch-plan",
  online: ONLINE,
  log: [...LOG, ["line", "added", "Ana Souza joined"]],
  panel: { members: [...MEMBERS, { key: "ana", role: "Member", online: 1, menu: 1 }] },
});
const DIEGO = JSON.stringify({
  me: "diego",
  rooms: ["general", "launch-plan", "research"],
  current: "launch-plan",
  online: [...ONLINE, "diego"],
  log: LOG,
  panel: { members: MEMBERS.map((m) => (m.key === "diego" ? { ...m, online: 1, menu: 1 } : m)) },
});

const roomScreens = [
  ["Room / Read-only / Owner reading", `room(screen,${reading()})`],
  ["Room / Read-only / Joining", `room(screen,${reading({ readOnly: "joining" })})`],
  ["Room / Read-only / Join failed", `room(screen,${reading({ readOnly: "failed" })})`],
  ["Room / Read-only / Members panel", `room(screen,${reading({ panel: { members: MEMBERS } })})`],
  ["Room / Read-only / Joined", `room(screen,${JOINED})`],
  ["Room / Members / Owners can read", `room(screen,${DIEGO})`],
];

// Manage → All rooms: the Manage sidebar of design/123-members with a second item, and the page with two tabs.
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
for(const[n,i,on]of[["Members","users",0],["All rooms","messages-square",1]]){
const it=fr(g,"Item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-primary")}:{})});
const c=on?"sidebar-primary-foreground":"sidebar-foreground";ic(it,i,20,c);tx(it,"Name",n,13,on?"500":"400",c)}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const tabsOf=(p,active)=>{const t=fr(p,"Tabs",{gap:0,padding:S(1),cornerRadius:R("lg"),fill:C("muted")});
for(const n of["Rooms","Access log"]){const P="tab-"+(n===active?"active":"default");ref(t,n,P,{[P+"-label"]:{content:n}})}};
const table=(p,cols,widths)=>{const t=fr(p,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
const hr=fr(t,"Columns",{width:"fill_container",gap:S(4),padding:[S(2),S(3)]});
cols.forEach((c,i)=>c?tx(hr,c,c,12,"500","muted-foreground",{textGrowth:"fixed-width",width:widths[i]}):fr(hr,"Open",{width:widths[i],height:1}));
return t};
const page=(p,active)=>{
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg);
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(6),padding:[S(10),S(12)]});
const ht=fr(main,"Header",{width:"fill_container",layout:"vertical",gap:S(1.5)});
tx(ht,"Title","All rooms",24,"600","foreground");
para(ht,"Description","Every Room in Acme. Opening a Room you're not in is recorded in the Access log.",14,"muted-foreground");
tabsOf(main,active);
return main};
const rooms=(main,items)=>{
const sec=fr(main,"Rooms",{width:"fill_container",layout:"vertical",gap:S(3)});
const st=fr(sec,"Title",{gap:S(2),alignItems:"center"});
tx(st,"Label","Rooms",14,"600","foreground");tx(st,"Count",String(items.length),14,"400","muted-foreground");
const t=table(sec,["Room","Admins","Members",""],["fill_container",280,96,16]);
for(const it of items){const P="room-row-default";
ref(t,it.name,P,{[P+"-name"]:{content:it.name},[P+"-badge"]:{enabled:!!it.member},[P+"-admins-text"]:{content:it.admins},[P+"-members-text"]:{content:String(it.count)}},{width:"fill_container"})}};
const accessLog=(main,cfg)=>{
const sec=fr(main,"Access log",{width:"fill_container",layout:"vertical",gap:S(3)});
const f=fr(sec,"Filters",{gap:S(2),alignItems:"center"});
const sel={};
for(const[k,label]of[["room",cfg.room||"All rooms"],["owner","All Owners"]]){const P="select-"+(cfg.open===k?"open":"default");sel[k]=ref(f,k==="room"?"Room filter":"Owner filter",P,{[P+"-label"]:{content:label}})}
const t=table(sec,["Owner","Room","Opened"],["fill_container",240,200]);
if(!cfg.entries.length){const e=fr(t,"Empty",{width:"fill_container",height:160,layout:"vertical",gap:S(2),justifyContent:"center",alignItems:"center"});
ic(e,"eye",20,"muted-foreground");tx(e,"Text","No Owner has opened a Room they're not in yet.",14,"400","muted-foreground")}
for(const[who,room,when]of cfg.entries){const P="access-log-row-default";
ref(t,PEOPLE[who][0]+" · "+room,P,{[P+"-avatar/avatar-person-initials"]:{content:PEOPLE[who][1]},[P+"-name"]:{content:PEOPLE[who][0]},[P+"-room-name"]:{content:room},[P+"-opened"]:{content:when}},{width:"fill_container"})}
return sel};
// The open Room filter: a popover under the trigger, the chosen Room checked (shadcn Select).
const options=(p,anchor,items,chosen)=>{const a=abs(p,anchor);
const m=fr(p,"Popover",{x:a.x,y:a.y+a.h+4,width:a.w,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){const P="menu-item-default-default";
ref(m,it,P,{[P+"-icon"]:{icon:"check",name:"Icon / Lucide / check",opacity:it===chosen?1:0},[P+"-label"]:{content:it,fontWeight:"400"}},{width:"fill_container"})}};
`;

// Six Rooms; Ana (the Owner viewing) is a member of general and research only.
const ROOMS = [
  { name: "general", admins: "Ana Souza", count: 5, member: 1 },
  { name: "launch-plan", admins: "Bruno Lima, Carla Dias", count: 4 },
  { name: "research", admins: "Ana Souza, Elisa Prado", count: 3, member: 1 },
  { name: "design-review", admins: "Carla Dias", count: 3 },
  { name: "hiring", admins: "Diego Rocha", count: 2 },
  { name: "q4-budget", admins: "Bruno Lima", count: 3 },
];
// Ana and Bruno are the two Owners of Acme; each entry is a Room its Owner was not a member of when opened.
const ENTRIES = [
  ["ana", "launch-plan", "Oct 16, 2026 · 10:42"],
  ["bruno", "hiring", "Oct 15, 2026 · 17:08"],
  ["ana", "design-review", "Oct 14, 2026 · 09:15"],
  ["bruno", "research", "Oct 13, 2026 · 14:30"],
  ["ana", "launch-plan", "Oct 9, 2026 · 11:02"],
  ["ana", "hiring", "Oct 7, 2026 · 16:20"],
];
const ROOM_OPTIONS = ["All rooms", ...ROOMS.map((r) => r.name)];
const log = (cfg) => `accessLog(page(screen,"Access log"),${JSON.stringify(cfg)})`;

const manageScreens = [
  ["Manage / All rooms / Rooms", `rooms(page(screen,"Rooms"),${JSON.stringify(ROOMS)})`],
  ["Manage / All rooms / Access log", log({ entries: ENTRIES })],
  [
    "Manage / All rooms / Access log by Room",
    `sel=${log({ room: "launch-plan", open: "room", entries: ENTRIES.filter((e) => e[1] === "launch-plan") })};options(screen,sel.room,${JSON.stringify(ROOM_OPTIONS)},"launch-plan")`,
  ],
  ["Manage / All rooms / Access log empty", log({ entries: [] })],
];

const FILES = {
  "room-read-only": { prelude: ROOM, screens: roomScreens },
  "all-rooms": { prelude: MANAGE, screens: manageScreens },
};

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

// The library components this issue added, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS = /^Room \/ (Read-only bar|Room row|Access log row)|^Controls \/ (Tab|Select) \//;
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
