// #95: draws the start of an empty Room with Room / People group, new in agora.lib.pen, with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/95-people-group/build.mjs [empty-room|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
// The PNGs are copied out of the temporary export folder, not renamed: /tmp may be another filesystem (#216).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "../spike-pen/agora.lib.pen");
// A 1280 px window: the Room column is the 952 of Work / Header (#90).
const WIDTH = 1280;
const HEIGHT = 800;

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
const btn=(p,v,label)=>ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label}});
const W=${WIDTH}, H=${HEIGHT};
`;

// The Room as in design/21-owner-rooms/build.mjs, with Work / Header (#90) and the start of an empty Room
// (work-empty-state.tsx in room-conversation.tsx): the Room / People group sits between the text and the actions.
const ROOM = `
const sidebar=p=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of["general","launch-plan","research"]){const on=n==="launch-plan";
const it=fr(g,"Room item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-accent")}:{})});
ic(it,"hash",18,"sidebar-foreground");tx(it,"Name",n,13,on?"500":"400","sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Ana Souza","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const hd="work-header-room-rename-"+(cfg.admin?"yes":"no")+"-online-"+(cfg.online?"yes":"no");
const hdd={[hd+"-title"]:{content:"launch-plan"}};
if(cfg.online){cfg.online.faces.forEach((ini,i)=>{hdd[hd+"-face-"+(i+1)+"/avatar-person-online-initials"]={content:ini}});hdd[hd+"-more"]={enabled:!!cfg.online.more};if(cfg.online.more)hdd[hd+"-more-count"]={content:cfg.online.more}}
ref(main,"Work / Header",hd,hdd,{width:"fill_container"});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",justifyContent:"center",alignItems:"center"});
const e=fr(log,"Work / Empty state",{width:400,layout:"vertical",gap:S(4),alignItems:"center"});
const t=fr(e,"Header",{width:"fill_container",layout:"vertical",gap:S(3),alignItems:"center"});
const m=fr(t,"Media",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});
ic(m,"hash",24,"muted-foreground");
tx(t,"Title","This is the start of launch-plan",16,"600","foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5,textAlign:"center"});
tx(t,"Description","Add people and agents to work together here. Everyone in the Room sees the whole conversation.",14,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5,textAlign:"center"});
const gp="people-group-room-more-"+(cfg.group.more?"yes":"no");
const gd={};
// Each face is replaced by the Kind it shows, so a Room without agents has no agent face.
cfg.group.faces.forEach(([kind,ini],i)=>{gd[gp+"-face-"+(i+1)]={type:"ref",ref:A+"avatar-"+kind,name:"Avatar",descendants:{[A+"avatar-"+kind+"-initials"]:{content:ini}}}});
for(let i=cfg.group.faces.length;i<(cfg.group.more?5:4);i++)gd[gp+"-face-"+(i+1)]={enabled:false};
if(cfg.group.more)gd[gp+"-more-count"]={content:cfg.group.more};
// The group is a button: focused, it shows the shadcn ring (ring-ring/50, 3 px) as Controls / Button does.
ref(e,"Room / People group",gp,gd,cfg.focus?{stroke:C("ring-50"),strokeWidth:3}:{});
if(cfg.admin){const a=fr(e,"Actions",{gap:S(2),justifyContent:"center"});btn(a,"outline","Add people");btn(a,"outline","Add agent")}
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"})};
`;

// The faces the group shows, agents first (Room / People group, Who=Room).
const screens = [
  ["Room / Empty / Just you", { admin: 1, group: { faces: [["person", "AS"]] } }],
  [
    "Room / Empty / People and an agent",
    {
      admin: 1,
      group: {
        faces: [
          ["agent", "AT"],
          ["person", "AS"],
          ["person", "BL"],
          ["person", "CD"],
        ],
      },
    },
  ],
  [
    "Room / Empty / Over the limit",
    {
      admin: 1,
      online: { faces: ["BL", "CD", "DR"], more: "+1" },
      group: {
        faces: [
          ["agent", "AT"],
          ["person", "AS"],
          ["person", "BL"],
          ["person", "CD"],
          ["person", "DR"],
        ],
        more: "+4",
      },
    },
  ],
  [
    "Room / Empty / Group focused",
    {
      admin: 1,
      focus: 1,
      group: {
        faces: [
          ["agent", "AT"],
          ["person", "AS"],
          ["person", "BL"],
          ["person", "CD"],
          ["person", "DR"],
        ],
        more: "+4",
      },
    },
  ],
  [
    "Room / Empty / Crowded, as a member",
    {
      online: { faces: ["BL", "CD", "DR"], more: "+38" },
      group: {
        faces: [
          ["agent", "AT"],
          ["person", "AS"],
          ["person", "BL"],
          ["person", "CD"],
          ["person", "DR"],
        ],
        more: "+100",
      },
    },
  ],
];

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function copyOut(from, to, names) {
  for (const png of readdirSync(from)) copyFileSync(join(from, png), join(to, `${slug(names.get(png))}.png`));
  rmSync(from, { recursive: true, force: true });
}

function emptyRoom() {
  const pen = join(here, "empty-room.pen");
  mkdirSync(join(here, "png"), { recursive: true });
  mkdirSync(join(here, "logs"), { recursive: true });
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), "pen-empty-room-"));
  const gap = 160;
  const commands = screens.map(([name, cfg], i) => {
    const position = { x: (i % 3) * (WIDTH + gap), y: Math.floor(i / 3) * (HEIGHT + gap) };
    const frame = { type: "frame", name, ...position, width: WIDTH, height: HEIGHT, layout: "none", clip: true };
    const input = `${PRELUDE}${ROOM}screen=Insert(document,${JSON.stringify({ ...frame, fill: "$agora:color/background" })});\nroom(screen,${JSON.stringify(cfg)})`;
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
  writeFileSync(join(here, "logs", "empty-room.txt"), stripVTControlCharacters(output));
  if (run.status !== 0 || /Failure during operation execution|\[ERROR\]/.test(output)) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error("empty-room: pen failed, see logs/empty-room.txt");
  }
  const doc = JSON.parse(readFileSync(pen, "utf8"));
  copyOut(exportDir, join(here, "png"), new Map(doc.children.map((n) => [`${n.id}.png`, n.name])));
  const problems = output.split("\n").filter((l) => l.includes("problem "));
  process.stdout.write(
    `empty-room.pen: ${screens.length} screens${problems.length ? `\n${problems.join("\n")}` : ""}\n`,
  );
}

// Each variant of the new library component, at scale 2, named after its variant.
function components() {
  const nodes = JSON.parse(readFileSync(lib, "utf8")).children.filter(
    (n) => n.metadata?.component === "Room / People group",
  );
  const dir = join(here, "png/components");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exportDir = mkdtempSync(join(tmpdir(), "pen-people-group-"));
  const copy = mkdtempSync(join(tmpdir(), "pen-lib-"));
  const ids = nodes.map((n) => n.id);
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:2})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", join(copy, "lib.pen")], { input, encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  if (run.status !== 0 || readdirSync(exportDir).length !== ids.length) {
    rmSync(exportDir, { recursive: true, force: true });
    throw new Error(`components: export failed\n${run.stdout}`);
  }
  copyOut(exportDir, dir, new Map(nodes.map((n) => [`${n.id}.png`, n.name])));
  process.stdout.write(`components: ${ids.length} PNGs\n`);
}

const targets = process.argv.length > 2 ? process.argv.slice(2) : ["empty-room", "components"];
for (const target of targets) {
  if (target === "components") components();
  else emptyRoom();
}
