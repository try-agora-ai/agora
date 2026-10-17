// #121: draws the connection banner in a Room, in Work without a Room, in Library and in Manage, with the pen.dev
// headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Usage: node design/121-reconnect/build.mjs [room|areas|states|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const para=(p,name,content,size,color,o)=>tx(p,name,content,size,"400",color,{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5,...o});
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const btn=(p,v,label,o)=>ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label}},o);
const word=(p,size,color)=>tx(p,"Wordmark","Agora",size,"400",color,{fontFamily:"Instrument Serif"});
`;

// The Work layout of apps/web (Work.tsx, work-sidebar.tsx, room-view.tsx): the sidebar, then a column with the
// header, the banner right under it, the content and, in a Room, the composer.
const PAGE = `
const ROOMS=["general","launch-plan","design-review"];
const sidebar=(p,area,room)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
word(s,38,"sidebar-foreground");
const nav=fr(s,"Areas",{gap:S(1)});
for(const[n,i]of[["Work","panels-top-left"],["Library","library"],["Manage","settings-2"]]){const on=n===area;
const b=fr(nav,n,on?{height:40,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("lg"),fill:C("secondary")}:{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("lg")});
ic(b,i,20,on?"foreground":"sidebar-foreground");if(on)tx(b,"Label",n,13,"500","foreground")}
const ws=fr(s,"Workspace",{width:"fill_container",height:44,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-accent"),stroke:C("sidebar-border"),strokeWidth:1});
const m=fr(ws,"Mark",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("secondary")});
tx(m,"Initials","AC",11,"500","foreground");tx(ws,"Name","Acme",13,"500","sidebar-foreground");
const g=fr(s,area==="Manage"?"Manage":"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label",area==="Manage"?"Manage":"Rooms",12,"400","sidebar-foreground",{opacity:0.64});
const items=area==="Manage"?[["Members","users"]]:area==="Library"?[]:ROOMS.map(r=>[r,"hash"]);
for(const[n,i]of items){const on=n===room;
const it=fr(g,"Item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-primary")}:{})});
ic(it,i,20,on?"sidebar-primary-foreground":"sidebar-foreground");tx(it,"Name",n,13,"500",on?"sidebar-primary-foreground":"sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
// The Members panel of #138 (design/members-panel), beside the Room column; the banner stays in the column.
const MEMBERS=[["Ana Souza (you)","AS","Admin"],["Bruno Lima","BL","Admin"],["Maya Costa","MC","Member"]];
const panel=p=>{fr(p,"Separator",{width:1,height:"fill_container",fill:C("border")});
const pn=fr(p,"Members panel",{width:344,height:"fill_container",layout:"vertical",gap:S(4),padding:S(4)});
ref(pn,"Side panel header","side-panel-header-members");
const list=fr(pn,"Members",{width:"fill_container",layout:"vertical",gap:S(1)});
for(const[n,i,r]of MEMBERS)ref(list,n,"member-row-default",{"member-row-default-name":{content:n},"member-row-default-role":{content:r},"member-row-default-avatar/avatar-person-initials":{content:i},"member-row-default-menu":{enabled:false}},{width:"fill_container"})};
// A band narrower than 720 px takes Layout=Stacked (see the component in build-lib.mjs).
const page=(p,cfg)=>{
const pg=fr(p,"Page",{x:0,y:0,width:cfg.width||1280,height:cfg.height||900,fill:C("background")});
const narrow=cfg.narrow;
if(!narrow)sidebar(pg,cfg.area,cfg.room);
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:narrow?S(4):S(5),padding:narrow?S(4):[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Work / Header",{width:"fill_container",height:narrow?40:52,gap:S(3),alignItems:"center"});
tx(h,"Title",cfg.title,18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
if(cfg.room)ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users"}},cfg.panel?{fill:C("secondary")}:{});
if(cfg.banner)ref(main,"Connection banner","connection-banner-"+cfg.banner+"-"+(cfg.layout||"inline"),{},{width:"fill_container"});
if(cfg.panel)panel(pg);
return main};
`;

// A Room: the messages sit at the bottom of the conversation, the composer stays enabled in every state (#13).
const ROOM = `
// In a narrow column the bubbles get narrower too, so they stay inside it.
const msg=(p,[kind,who,ini,content],bubble)=>{
const fit=P=>bubble?{[P+"-bubble"]:{width:bubble}}:{};
if(kind==="start")return ref(p,who,"message-start-default",{"message-start-default-author":{content:who},"message-start-default-text":{content},"message-start-default-avatar-initials":{content:ini},...fit("message-start-default")});
const P=kind==="sending"?"message-end-sending":"message-end-default";
return ref(p,"Ana Souza",P,{[P+"-text"]:{content},[P+"-avatar-initials"]:{content:"AS"},...fit(P)},{width:"fill_container"})};
const room=(cfg)=>{const main=page(screen,{area:"Work",room:"launch-plan",title:"launch-plan",...cfg});
const c=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end",clip:true});
for(const m of cfg.messages)msg(c,m,cfg.bubble);
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"})};
`;

const EARLIER = [
  ["start", "Maya Costa", "MC", "The landing page copy is in the doc. Can someone check the pricing section?"],
  ["end", "Ana Souza", "AS", "On it. I'll leave comments there before lunch."],
  ["start", "Bruno Lima", "BL", "I moved the launch to Thursday so design has one more day."],
];
const FIRST = "Sounds good. I'll update the checklist with the new date.";
const SECOND = "Maya, the pricing table still says 3 seats on the starter plan.";
const ARRIVED = "Good catch, it's 5 now. Fixing it.";
const roomScreen = (cfg) => `room(${JSON.stringify(cfg)})`;
const roomScreens = [
  ["Work / Room / Connected", roomScreen({ messages: [...EARLIER, ["end", "", "", FIRST]] })],
  ["Work / Room / Connecting", roomScreen({ banner: "connecting", messages: EARLIER })],
  [
    "Work / Room / Reconnecting",
    roomScreen({ banner: "reconnecting", messages: [...EARLIER, ["sending", "", "", FIRST]] }),
  ],
  [
    "Work / Room / Still reconnecting",
    roomScreen({
      banner: "still-reconnecting",
      messages: [...EARLIER, ["sending", "", "", FIRST], ["sending", "", "", SECOND]],
    }),
  ],
  [
    "Work / Room / Reconnected",
    roomScreen({
      messages: [
        ...EARLIER.slice(1),
        ["end", "", "", FIRST],
        ["end", "", "", SECOND],
        ["start", "Maya Costa", "MC", ARRIVED],
      ],
    }),
  ],
  ["Work / Room / Offline", roomScreen({ banner: "offline", messages: [...EARLIER, ["sending", "", "", FIRST]] })],
  // The band with the Members panel open (#138): 767 px at 1440 keeps Layout=Inline; 607 px at 1280 takes Stacked.
  [
    "Work / Room / Still reconnecting · Members open",
    roomScreen({
      width: 1440,
      panel: true,
      banner: "still-reconnecting",
      messages: [...EARLIER, ["sending", "", "", FIRST], ["sending", "", "", SECOND]],
    }),
    { width: 1440 },
  ],
  [
    "Work / Room / Still reconnecting · Members open, 1280",
    roomScreen({
      panel: true,
      banner: "still-reconnecting",
      layout: "stacked",
      messages: [...EARLIER, ["sending", "", "", FIRST], ["sending", "", "", SECOND]],
    }),
  ],
  // The narrowest column the band must fit: 320 px, without the sidebar (the app has no narrow layout yet).
  ...[
    ["Still reconnecting", "still-reconnecting"],
    ["Offline", "offline"],
  ].map(([state, banner]) => [
    `Work / Room / ${state} · 320`,
    roomScreen({
      width: 320,
      height: 720,
      narrow: true,
      bubble: 220,
      banner,
      layout: "stacked",
      messages: [EARLIER[2], ["sending", "", "", FIRST]],
    }),
    { width: 320, height: 720 },
  ]),
];

// The banner belongs to the whole platform (founder, #121): the same place under the header in every area.
const AREAS = `
const empty=(main,icon,title,body)=>{const c=fr(main,"Content",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(3),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("full"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
tx(c,"Title",title,18,"600","foreground");para(c,"Body",body,14,"muted-foreground",{width:420,textAlign:"center"});return c};
const people=[["Ana Souza (you)","AS","ana@acme.com","Owner"],["Bruno Lima","BL","bruno@acme.com","Owner"],["Maya Costa","MC","maya@acme.com","Member"]];
`;
const areaScreens = [
  [
    "Work / Home / Still reconnecting",
    `const main=page(screen,{area:"Work",title:"Work",banner:"still-reconnecting"});const c=empty(main,"panels-top-left","Pick a Room to keep working","Your Rooms are in the sidebar.");btn(c,"outline","New room")`,
  ],
  [
    "Library / Reconnecting",
    `const main=page(screen,{area:"Library",title:"Library",banner:"reconnecting"});empty(main,"library","Library","What the Library shows comes with its own issue; this screen only shows where the banner sits.")`,
  ],
  [
    "Manage / Members / Offline",
    `const main=page(screen,{area:"Manage",room:undefined,title:"Members",banner:"offline"});
const l=fr(main,"People",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const[n,i,e,r]of people)ref(l,n,"person-row-default",{"person-row-default-avatar/avatar-person-initials":{content:i},"person-row-default-name":{content:n},"person-row-default-detail":{content:e},"person-row-default-role-text":{content:r},"person-row-default-badge":{enabled:false}},{width:"fill_container"});
fr(main,"Spacer",{width:"fill_container",height:"fill_container"})`,
  ],
];

// One sheet with the four states side by side with when each one comes and goes, for the review and for #122.
const STATES = `
const rows=[
["connecting","Connecting","Appears 5 s after the page opens if the first connection is not ready yet.","Leaves when the connection opens."],
["reconnecting","Reconnecting","Appears 5 s after the connection drops, or right away when the browser says it is back online, or while Try now runs.","Leaves when the connection opens; turns into Still reconnecting 20 s after the drop."],
["still-reconnecting","Still reconnecting","Appears 20 s after the drop, or 20 s after the page opens without a connection. Try now opens a connection now and resets the wait between tries.","Leaves when the connection opens. No toast: the sent messages show it."],
["offline","Offline","Appears right away on the browser's offline event, whatever the timers say. Only a hint: the composer stays enabled.","Leaves on the online event, turning into Reconnecting until the connection opens."]];
for(const[id,state,comes,goes]of rows){const r=fr(screen,state,{width:"fill_container",layout:"vertical",gap:S(2)});
const t=fr(r,"Label",{width:"fill_container",gap:S(2),alignItems:"center"});tx(t,"State","State="+state,14,"600","foreground");
ref(r,"Layout=Inline","connection-banner-"+id+"-inline",{},{width:"fill_container"});
// The narrowest Inline (720 px), Stacked in a 320 px screen (288 px) and in the Room at 1280 with Members open
// (607 px): the detail wraps and the band grows, never running under Try now.
ref(r,"Layout=Inline · 720","connection-banner-"+id+"-inline",{},{width:720});
const w=fr(r,"Stacked",{width:"fill_container",gap:S(4),alignItems:"start"});
ref(w,"Layout=Stacked · 288","connection-banner-"+id+"-stacked",{},{width:288});
ref(w,"Layout=Stacked · 607","connection-banner-"+id+"-stacked",{},{width:607});
para(r,"Comes",comes,13,"muted-foreground");para(r,"Goes",goes,13,"muted-foreground")}
`;

const SCREEN = {
  page: { width: 1280, height: 900, layout: "none" },
  sheet: { width: 1040, layout: "vertical", gap: "$agora:spacing/8", padding: "$agora:spacing/10" },
};
const FILES = {
  room: { prelude: PAGE + ROOM, screen: SCREEN.page, screens: roomScreens },
  areas: { prelude: PAGE + AREAS, screen: SCREEN.page, screens: areaScreens },
  states: { prelude: STATES, screen: SCREEN.sheet, screens: [["Feedback / Connection banner · States", ""]] },
};

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screen, screens } = FILES[file];
  const pen = join(here, `${file}.pen`);
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), `pen-${file}-`));
  const gap = 160;
  // A screen may set its own size (the 1440 and 320 px Rooms); the grid keeps the slot of the widest.
  const commands = screens.map(([name, body, size], i) => {
    const position = {
      x: (i % 3) * (1440 + gap),
      y: Math.floor(i / 3) * ((screen.height ?? 1400) + gap),
    };
    const frame = { type: "frame", name, ...position, clip: true, fill: "$agora:color/background", ...screen, ...size };
    // The sheet's rows are the prelude itself: it needs `screen` before it runs.
    const input =
      file === "states"
        ? `${PRELUDE}screen=Insert(document,${JSON.stringify(frame)});\n${prelude}`
        : `${PRELUDE}${prelude}screen=Insert(document,${JSON.stringify(frame)});\n${body}`;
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

// The new library component, one PNG per state, so it can be reviewed on its own.
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => n.name.startsWith("Feedback / Connection banner /"))
    .map((n) => n.id);
  const exportDir = mkdtempSync(join(tmpdir(), "pen-components-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:1})` })})\nexit()\n`;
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
