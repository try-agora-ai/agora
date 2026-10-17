// #138: draws the Members panel of a Room, its menus and confirmations, the member changes in the conversation,
// presence and who is typing, with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen
// instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/members-panel/build.mjs [members-panel|conversation|components]...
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
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...(icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{})},rest)};
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
const W=${WIDTH}, H=${HEIGHT};
`;

// The Room as the app lays it out (apps/web/src/components/agora/room-view.tsx): the Work sidebar, the Room with
// its header, conversation and composer, and the Members panel beside it when it is open.
const ROOM = `
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],carla:["Carla Dias","CD"],diego:["Diego Rocha","DR"],elisa:["Elisa Prado","EP"]};
const face=(p,who,online,o)=>{const[n,ini]=PEOPLE[who];return online?ref(p,n,"avatar-person-online",{"avatar-person-online-initials":{content:ini}},o):ref(p,n,"avatar-person",{"avatar-person-initials":{content:ini}},o)};
const sidebar=(p,me)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of["general","launch-plan","research"]){const on=n==="launch-plan";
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
const typing=(p,count,words)=>ref(p,"Typing line","typing-line-"+count,Object.fromEntries(words.map((w,i)=>["typing-line-"+count+"-word-"+(i+1),{content:w}])));
// The panel lists every member; a row's menu holds only what the viewer may do to that person (#14).
const panel=(p,cfg)=>{
const pn=fr(p,"Members panel",{width:344,height:"fill_container",layout:"vertical",gap:S(4),padding:S(4)});
ref(pn,"Side panel header","side-panel-header-members");
if(cfg.admin)btn(pn,"outline","Add people",{icon:"user-plus"});
if(cfg.error)ref(pn,"Error","notice-error",{"notice-error-text":{content:cfg.error}},{width:"fill_container"});
const list=fr(pn,"Members",{width:"fill_container",layout:"vertical",gap:S(1)});
const rows={};
for(const m of cfg.members){const P="member-row-"+(m.key===cfg.active?"active":"default");const[n,ini]=PEOPLE[m.key];
const d={[P+"-name"]:{content:n+(m.key===cfg.me?" (you)":"")},[P+"-role"]:{content:m.role},[P+"-menu"]:{enabled:!!m.menu}};
if(m.online)d[P+"-avatar"]={type:"ref",ref:A+"avatar-person-online",name:"Avatar",descendants:{[A+"avatar-person-online-initials"]:{content:ini}}};
else d[P+"-avatar/avatar-person-initials"]={content:ini};
rows[m.key]=ref(list,n,P,d,{width:"fill_container"})}
return rows};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","launch-plan",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
// Who else has the Room open, before the Members button; an agent never shows here (#15).
const on=fr(h,"Online",{gap:S(1),alignItems:"center"});
for(const who of cfg.online.filter(w=>w!==cfg.me))face(on,who,true);
ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users",fill:C("foreground")}},cfg.panel?{fill:C("secondary")}:{});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end"});
for(const item of cfg.log)item[0]==="line"?line(log,item[1],item[2]):message(log,item[1],cfg.me,item[2]);
if(cfg.typing)typing(main,...cfg.typing);
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"});
if(!cfg.panel)return {};
fr(pg,"Separator",{width:1,height:"fill_container",fill:C("border")});
return panel(pg,{...cfg.panel,me:cfg.me})};
const menu=(p,anchor,items)=>{const a=abs(p,anchor);
const m=fr(p,"Menu",{x:a.x+a.w-12-280,y:a.y+a.h-8,width:280,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){if(it==="-"){fr(m,"Separator",{width:"fill_container",height:1,fill:C("border")});continue}
const P="menu-item-"+(it.danger?"destructive":"default")+"-"+(it.hint?"disabled":"default");
ref(m,it.label,P,{[P+"-icon"]:{icon:it.icon,name:"Icon / Lucide / "+it.icon},[P+"-label"]:{content:it.label},[P+"-hint"]:{content:it.hint||""}},{width:"fill_container"})}
return m};
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d)=>ref(p,"Dialog",id,d,{x:(W-440)/2,y:300});
`;

const ONLINE = ["ana", "bruno", "carla"];
const LOG = [
  ["line", "added", "Ana Souza added Carla Dias"],
  ["message", "bruno", "The draft of the launch plan is in the doc. Can someone check the dates before Friday?"],
  ["message", "ana", "On it. Carla, can you take the budget part?"],
  ["line", "promoted", "Bruno Lima is now an admin"],
  ["message", "carla", "Sure, I'll have it by tomorrow."],
];
// Ana is an admin and sees a menu on every row; Diego is a member and only has one on his own row.
const MEMBERS = [
  { key: "ana", role: "Admin", online: 1 },
  { key: "bruno", role: "Admin", online: 1 },
  { key: "carla", role: "Member", online: 1 },
  { key: "diego", role: "Member" },
  { key: "elisa", role: "Member" },
];
const asAdmin = (cfg = {}) =>
  JSON.stringify({
    me: "ana",
    online: ONLINE,
    log: LOG,
    typing: ["one", ["Carla Dias", "is typing…"]],
    panel: { admin: 1, members: MEMBERS.map((m) => ({ ...m, menu: 1 })), ...cfg.panel },
    ...cfg.room,
  });
const asMember = (cfg = {}) =>
  JSON.stringify({
    me: "diego",
    online: [...ONLINE, "diego"],
    log: LOG,
    panel: { members: MEMBERS.map((m) => ({ ...m, online: m.online || m.key === "diego", menu: m.key === "diego" })) },
    ...cfg.room,
    ...(cfg.panel && { panel: { ...cfg.panel } }),
  });
const withActive = (active) => ({ panel: { admin: 1, members: MEMBERS.map((m) => ({ ...m, menu: 1 })), active } });
const LAST_ADMIN = MEMBERS.map((m) => ({ ...m, role: m.key === "ana" ? "Admin" : "Member", menu: 1 }));
const NEEDS_ADMIN = "launch-plan needs at least one admin. Make someone else an admin first.";

const alert = (state, title, description, primary, note) => {
  const P = `dialog-alert-small-${state}`;
  const label = `${P}-primary/button-destructive${state === "submitting" ? "-loading" : ""}-label`;
  return `scrim(screen);dialog(screen,${JSON.stringify(P)},${JSON.stringify({
    [`${P}-title`]: { content: title },
    [`${P}-description`]: { content: description },
    [label]: { content: primary },
    ...(note && { [`${P}-note`]: { content: note } }),
  })})`;
};
const REMOVE = [
  "Remove Diego Rocha from launch-plan?",
  "Diego loses access to launch-plan and its conversation right away. An admin can add Diego again later.",
];
const LEAVE = [
  "Leave launch-plan?",
  "You stop seeing launch-plan and its conversation right away. An admin can add you again later.",
];

const panelScreens = [
  ["Room / Members / Admin view", `room(screen,${asAdmin()})`],
  [
    "Room / Members / Menu of a member",
    `rows=room(screen,${asAdmin(withActive("diego"))});menu(screen,rows.diego,[{label:"Make admin",icon:"shield-plus"},"-",{label:"Remove from Room",icon:"user-minus",danger:1}])`,
  ],
  [
    "Room / Members / Menu of an admin",
    `rows=room(screen,${asAdmin(withActive("bruno"))});menu(screen,rows.bruno,[{label:"Remove admin role",icon:"shield-minus"},"-",{label:"Remove from Room",icon:"user-minus",danger:1}])`,
  ],
  [
    "Room / Members / Own menu of an admin",
    `rows=room(screen,${asAdmin(withActive("ana"))});menu(screen,rows.ana,[{label:"Remove admin role",icon:"shield-minus"},"-",{label:"Leave Room",icon:"log-out",danger:1}])`,
  ],
  [
    "Room / Members / Last admin",
    `rows=room(screen,${asAdmin({ panel: { admin: 1, members: LAST_ADMIN, active: "ana" } })});menu(screen,rows.ana,[{label:"Remove admin role",icon:"shield-minus",hint:${JSON.stringify(NEEDS_ADMIN)}},"-",{label:"Leave Room",icon:"log-out",danger:1,hint:"You're the only admin of launch-plan."}])`,
  ],
  ["Room / Members / Member view", `room(screen,${asMember()})`],
  [
    "Room / Members / Own menu of a member",
    `rows=room(screen,${asMember({ panel: { members: MEMBERS.map((m) => ({ ...m, online: m.online || m.key === "diego", menu: m.key === "diego" })), active: "diego" } })});menu(screen,rows.diego,[{label:"Leave Room",icon:"log-out",danger:1}])`,
  ],
  ["Room / Members / Remove from Room", `room(screen,${asAdmin()});${alert("default", ...REMOVE, "Remove")}`],
  [
    "Room / Members / Removing",
    `room(screen,${asAdmin()});${alert("submitting", ...REMOVE, "Removing…", "Removing Diego Rocha…")}`,
  ],
  ["Room / Members / Leave Room", `room(screen,${asMember()});${alert("default", ...LEAVE, "Leave")}`],
  [
    "Room / Members / Leave refused",
    `room(screen,${asAdmin({ panel: { admin: 1, members: LAST_ADMIN } })});${alert("submit-error", ...LEAVE, "Leave", "You're the only admin of launch-plan. Make someone else an admin before you leave.")}`,
  ],
  [
    "Room / Members / Role change failed",
    `room(screen,${asAdmin({ panel: { admin: 1, members: MEMBERS.map((m) => ({ ...m, menu: 1 })), error: "Couldn't make Diego Rocha an admin. Check your connection and try again." } })})`,
  ],
];

// The conversation with the panel closed: every kind of member change, and who is typing.
const closed = (cfg) => JSON.stringify({ me: "ana", online: ONLINE, ...cfg });
const CHANGES = [
  ["line", "added", "Ana Souza added Diego Rocha"],
  ["message", "diego", "Thanks! Catching up on the plan now."],
  ["line", "promoted", "Bruno Lima is now an admin"],
  ["line", "demoted", "Carla Dias is no longer an admin"],
  ["message", "bruno", "I'll keep an eye on the dates while Carla is away."],
  ["line", "left", "Elisa Prado left the Room"],
  ["line", "removed", "Ana Souza removed Diego Rocha"],
];
const conversationScreens = [
  ["Room / Conversation / Member changes", `room(screen,${closed({ log: CHANGES })})`],
  [
    "Room / Conversation / One person typing",
    `room(screen,${closed({ log: LOG, typing: ["one", ["Carla Dias", "is typing…"]] })})`,
  ],
  [
    "Room / Conversation / Two people typing",
    `room(screen,${closed({ log: LOG, typing: ["two", ["Bruno Lima", "and", "Carla Dias", "are typing…"]] })})`,
  ],
  [
    "Room / Conversation / Three or more people typing",
    `room(screen,${closed({ log: LOG, online: [...ONLINE, "diego", "elisa"], typing: ["many", ["Bruno Lima,", "Carla Dias", "and", "2 others", "are typing…"]] })})`,
  ],
];

const FILES = {
  "members-panel": { prelude: ROOM, screens: panelScreens },
  conversation: { prelude: ROOM, screens: conversationScreens },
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
  /^Room \/ Member row|^Work \/ Side panel header|^Conversation \/ (System|Typing) line|Presence=Online/;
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
