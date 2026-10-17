// #178: draws Library → Agents (the catalog with its Workspace and Archived tabs, search and the empty states, the
// agent profile, the archive confirmation with the Rooms it affects, and the agent form) with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/178-agents-library/build.mjs [catalog|profile|form|components]...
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
const lead=(v,icon)=>icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{};
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...lead(v,icon)},rest)};
const word=(p,size,color)=>tx(p,"Wordmark","Agora",size,"400",color,{fontFamily:"Instrument Serif"});
const OT=(name,content,size,weight,color,o)=>({type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const OF=(name,o,children)=>({type:"frame",name,...o,children});
const OR=(name,id,d,o)=>({type:"ref",name,ref:A+id,descendants:desc(d),...o});
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
const W=${WIDTH}, H=${HEIGHT};
`;

// The catalog as the Work layout draws it (Work.tsx, work-sidebar.tsx, agent-catalog.tsx): the sidebar with Library
// open and the Rooms beside it, the header with "New agent", the tabs and the search, then the list or why it is empty.
const CATALOG = `
const AGENTS=${JSON.stringify({
  atlas: ["Atlas", "AT", "Summarizes the Room and keeps track of the decisions", "GPT-5", 3, "Ana Souza", "Bruno Lima"],
  analise: [
    "Análise de Mercado",
    "AD",
    "Reads the market and compares the competitors",
    "GPT-5",
    1,
    "Carla Dias",
    "Carla Dias",
  ],
  editor: ["Editor", "ED", "Reviews drafts for tone and clarity", "GPT-5 mini", 2, "Ana Souza", "Ana Souza"],
  scout: ["Scout", "SC", "Finds the sources behind a claim", "GPT-5 mini", 1, "Bruno Lima", "Bruno Lima"],
  tradutor: ["Tradutor", "TR", "Translates between Portuguese and English", "GPT-5", 4, "Carla Dias", "Ana Souza"],
  first: ["Atlas", "AT", "The first Atlas, before the new instructions", "GPT-5", 5, "Ana Souza", "Ana Souza"],
  briefing: ["Briefing", "BR", "Wrote the weekly briefing", "GPT-5 mini", 2, "Bruno Lima", "Bruno Lima"],
})};
const sidebar=p=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
word(s,38,"sidebar-foreground");
const nav=fr(s,"Areas",{gap:S(1)});
for(const[n,i]of[["Work","panels-top-left"],["Library","library"],["Manage","settings-2"]]){const on=n==="Library";
const b=fr(nav,n,on?{height:40,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("lg"),fill:C("secondary")}:{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("lg")});
ic(b,i,20,on?"foreground":"sidebar-foreground");if(on)tx(b,"Label",n,13,"500","foreground")}
const ws=fr(s,"Workspace",{width:"fill_container",height:44,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),fill:C("sidebar-accent"),stroke:C("sidebar-border"),strokeWidth:1});
const m=fr(ws,"Mark",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("secondary")});
tx(m,"Initials","AC",11,"500","foreground");tx(ws,"Name","Acme",13,"500","sidebar-foreground");
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of["general","launch-plan","research"]){const it=fr(g,"Room item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg")});
ic(it,"hash",18,"sidebar-foreground");tx(it,"Name",n,13,"400","sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:"AS"}});
tx(f,"Name","Ana Souza",13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const empty=(main,icon,title,body,action)=>{const c=fr(main,"Empty",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
const t=fr(c,"Texts",{width:400,layout:"vertical",gap:S(3),alignItems:"center"});
tx(t,"Title",title,16,"600","foreground");para(t,"Body",body,14,"muted-foreground",{textAlign:"center"});
if(action)btn(c,"outline",action);return c};
// cfg: tab ("workspace"|"archived"), items (keys of AGENTS), manage (may create and manage agents), query, active.
const catalog=(p,cfg)=>{
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg);
const main=fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Work / Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","Agents",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
if(cfg.manage)btn(h,"default","New agent",{icon:"plus"});
const bar=fr(main,"Toolbar",{width:"fill_container",gap:S(3),alignItems:"center"});
const t=fr(bar,"Tabs",{padding:S(1),cornerRadius:R("lg"),fill:C("muted")});
for(const n of["Workspace","Archived"]){const P="tab-"+(n.toLowerCase()===cfg.tab?"active":"default");ref(t,n,P,{[P+"-label"]:{content:n}})}
fr(bar,"Spacer",{width:"fill_container",height:1});
const q=fr(bar,"Search agents",{width:256,height:36,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("md"),fill:C("background"),stroke:C(cfg.query?"ring":"input"),strokeWidth:cfg.query?2:1});
ic(q,"search",16,"muted-foreground");
tx(q,"Value",cfg.query||"Search agents",14,"400",cfg.query?"foreground":"muted-foreground",{textGrowth:"fixed-width",width:"fill_container"});
const rows={};
if(!cfg.items.length){
if(cfg.query)empty(main,"search","No matching agents","No agent's name or description has \\u201c"+cfg.query+"\\u201d.","Clear search");
else if(cfg.tab==="archived")empty(main,"archive","No archived agents","Archived agents show here, and can be restored.");
else empty(main,"bot","No agents yet",cfg.manage?"Agents work with people in Rooms when someone mentions them. Create the first one with New agent.":"Agents work with people in Rooms when someone mentions them. Ask an Owner to create one.");
return rows}
const l=fr(main,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const k of cfg.items){const[n,ini,d,m]=AGENTS[k];const kind=cfg.tab==="archived"?"archived":"workspace";
const P="agent-catalog-row-"+kind+"-"+(k===cfg.active?"active":"default");
const dd={[P+"-avatar/avatar-person-initials"]:{content:ini},[P+"-name"]:{content:n},[P+"-description"]:{content:d},[P+"-model-text"]:{content:m}};
if(!cfg.manage)dd[P+(kind==="archived"?"-restore":"-menu")]={enabled:false};
rows[k]=ref(l,n,P,dd,{width:"fill_container"})}
return rows};
const menu=(p,anchor,items)=>{const a=abs(p,anchor);
const m=fr(p,"Menu",{x:a.x+a.w-12-280,y:a.y+a.h-8,width:280,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){if(it==="-"){fr(m,"Separator",{width:"fill_container",height:1,fill:C("border")});continue}
const P="menu-item-"+(it.danger?"destructive":"default")+"-default";
ref(m,it.label,P,{[P+"-icon"]:{icon:it.icon,name:"Icon / Lucide / "+it.icon},[P+"-label"]:{content:it.label}},{width:"fill_container"})}
return m};
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y)=>ref(p,"Dialog",id,d,{x:(W-w)/2,y});
// The profile slides in from the right, over the catalog (docs/DESIGN.md: a Sheet, 400 wide).
const profile=(p,k,cfg)=>{const[n,ini,d,m,v,by,ed]=AGENTS[k];const P="agent-profile-"+(cfg.archived?"archived":"workspace");
const dd={[P+"-avatar/avatar-person-initials"]:{content:ini},[P+"-name"]:{content:n},[P+"-description"]:{content:d},[P+"-model-value"]:{content:m},[P+"-version-value"]:{content:"Version "+v},[P+"-created-value"]:{content:by},[P+"-edited-value"]:{content:ed}};
if(!cfg.manage)dd[P+"-footer"]={enabled:false};
return ref(p,"Agent profile",P,dd,{x:W-400,y:0,height:H})};
`;

const WORKSPACE = ["analise", "atlas", "editor", "scout", "tradutor"];
const ARCHIVED = ["first", "briefing"];
const list = (cfg) => JSON.stringify({ tab: "workspace", items: WORKSPACE, manage: 1, ...cfg });
const ROW_MENU = `[{label:"Edit",icon:"pencil"},"-",{label:"Archive",icon:"archive",danger:1}]`;

const catalogScreens = [
  ["Library / Agents / Workspace", `catalog(screen,${list()})`],
  [
    "Library / Agents / Row menu",
    `rows=catalog(screen,${list({ active: "atlas" })});menu(screen,rows.atlas,${ROW_MENU})`,
  ],
  ["Library / Agents / Member view", `catalog(screen,${list({ manage: 0 })})`],
  ["Library / Agents / Archived", `catalog(screen,${list({ tab: "archived", items: ARCHIVED })})`],
  ["Library / Agents / Search", `catalog(screen,${list({ query: "sources", items: ["scout"] })})`],
  ["Library / Agents / No matching agents", `catalog(screen,${list({ query: "budget", items: [] })})`],
  ["Library / Agents / No agents yet", `catalog(screen,${list({ items: [] })})`],
  ["Library / Agents / No agents yet · Member view", `catalog(screen,${list({ items: [], manage: 0 })})`],
  ["Library / Agents / No archived agents", `catalog(screen,${list({ tab: "archived", items: [] })})`],
];

// The archive confirmation: Overlay / Dialog, Kind=Alert, names the Rooms the agent is in that the person sees and
// counts the others (#17), as apps/web says it.
const KEEPS = "It stays in those Rooms, marked Archived, and restoring it brings it back in the same Rooms.";
const archive = (state, cfg) => {
  const P = `dialog-alert-small-${state}`;
  const primary = `${P}-primary/button-destructive${state === "submitting" ? "-loading" : ""}-label`;
  const d = {
    [`${P}-title`]: { content: "Archive Atlas?" },
    [`${P}-description`]: { content: cfg.description },
    [primary]: { content: state === "submitting" ? "Archiving…" : "Archive" },
  };
  if (cfg.note) d[`${P}-note`] = { content: cfg.note };
  return `catalog(screen,${list()});scrim(screen);dialog(screen,${JSON.stringify(P)},${JSON.stringify(d)},440,300)`;
};
const IN_ROOMS = `It stops answering mentions in launch-plan, research and 2 other Rooms you're not in. ${KEEPS}`;

const profileScreens = [
  ["Library / Agents / Profile", `catalog(screen,${list()});scrim(screen);profile(screen,"atlas",{manage:1})`],
  [
    "Library / Agents / Profile · Member view",
    `catalog(screen,${list({ manage: 0 })});scrim(screen);profile(screen,"atlas",{})`,
  ],
  [
    "Library / Agents / Profile · Archived",
    `catalog(screen,${list({ tab: "archived", items: ARCHIVED })});scrim(screen);profile(screen,"first",{manage:1,archived:1})`,
  ],
  ["Library / Agents / Archive · In Rooms", archive("default", { description: IN_ROOMS })],
  [
    "Library / Agents / Archive · In no Room",
    archive("default", {
      description: "It isn't in any Room. Restoring it brings it back to the catalog as it was.",
    }),
  ],
  [
    "Library / Agents / Archive · Archiving",
    archive("submitting", { description: IN_ROOMS, note: "Archiving Atlas…" }),
  ],
  [
    "Library / Agents / Archive · Failed",
    archive("submit-error", { description: IN_ROOMS, note: "Could not reach the API." }),
  ],
];

// The form: Overlay / Dialog, Kind=Form, Size=Medium, with the four fields in the body. Agents belong to the
// workspace (founder's answer to question 5 of docs/research/prototype-gap.md): there is no "Only me".
const FORM = `
const field=(label,value,message,o)=>{o=o||{};const P="form-field-"+(o.error?"error":o.focused?"focused":"default");
const d={[P+"-label"]:{content:label},[P+"-value"]:{content:value||o.placeholder,fill:C(value?"foreground":"muted-foreground"),...(o.tall?{lineHeight:1.5}:{})},[P+"-message"]:{content:message}};
if(o.tall)d[P+"-input"]={height:144,alignItems:"start",padding:[S(2),S(3)]};
return OR(label,P,d,{width:"fill_container"})};
const model=(value,message,error)=>{const P="select-default";
return OF("Model",{width:"fill_container",layout:"vertical",gap:S(1.5)},[OT("Label","Model",13,"500","foreground"),
OR("Select",P,{[P+"-label"]:{content:value||"Choose a model",fill:C(value?"foreground":"muted-foreground"),fontSize:14}},{width:"fill_container",height:40,...(error?{stroke:C("destructive")}:{})}),
OT("Message",message,12,"400",error?"destructive":"muted-foreground",{textGrowth:"fixed-width",width:"fill_container"})])};
// cfg: edit, values {name,description,instructions,model}, errors {field: message}, focused, primary, note.
const agentForm=(state,cfg)=>{const P="dialog-form-medium-"+state;const v=cfg.values||{},e=cfg.errors||{};
const primary=P+"-primary/button-default"+(state==="submitting"?"-loading":"")+"-label";
const d={[P+"-title"]:{content:cfg.edit?"Edit agent":"New agent"},[P+"-description"]:{content:cfg.edit?"Saving creates a new version of this agent.":"An agent works with people in the Rooms it is added to, when someone mentions it."},[primary]:{content:cfg.primary}};
if(cfg.note)d[P+"-note"]={content:cfg.note};
const dlg=dialog(screen,P,d,560,cfg.y||64);
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[
field("Name",v.name,e.name||(cfg.edit?"Renaming updates how this agent appears in past messages.":"People will mention this agent with @name."),{placeholder:"e.g. Atlas",error:!!e.name,focused:cfg.focused==="name"}),
field("Description",v.description,"Up to 160 characters.",{placeholder:"What it is for"}),
field("Instructions",v.instructions,e.instructions||"The agent follows these in every Room it is in.",{placeholder:"How the agent should work and answer",error:!!e.instructions,tall:1}),
model(v.model,e.model||"The model that writes the agent's answers.",!!e.model)]));
return dlg};
`;

const ATLAS = {
  name: "Atlas",
  description: "Summarizes the Room and keeps track of the decisions",
  instructions:
    "Summarize the conversation when someone asks. Keep a list of the decisions, who made them and when. Answer in the language of the question.",
  model: "GPT-5",
};
const behind = `catalog(screen,${list()});scrim(screen);`;
const form = (state, cfg) => `${behind}agentForm(${JSON.stringify(state)},${JSON.stringify(cfg)})`;
const NEW = { primary: "Create agent", focused: "name" };

const formScreens = [
  ["Library / Agents / New agent", form("default", NEW)],
  [
    "Library / Agents / New agent · Missing fields",
    form("default", {
      ...NEW,
      focused: null,
      errors: {
        name: "Enter a name for the agent.",
        instructions: "Enter the instructions.",
        model: "Choose a model.",
      },
    }),
  ],
  [
    "Library / Agents / New agent · Name taken",
    form("default", {
      ...NEW,
      focused: null,
      values: ATLAS,
      errors: { name: "Another agent in this workspace has this name." },
    }),
  ],
  [
    "Library / Agents / New agent · Creating",
    form("submitting", { ...NEW, focused: null, values: ATLAS, primary: "Create agent", note: "Creating…" }),
  ],
  [
    "Library / Agents / New agent · Not created",
    form("submit-error", { ...NEW, focused: null, values: ATLAS, note: "Could not reach the API." }),
  ],
  ["Library / Agents / Edit agent", form("default", { edit: 1, values: ATLAS, primary: "Save" })],
  [
    "Library / Agents / Edit agent · Discard changes",
    `${form("default", { edit: 1, values: { ...ATLAS, instructions: "Answer in one sentence." }, primary: "Save" }).replace(/;$/, "")};scrim(screen);dialog(screen,"dialog-alert-small-default",${JSON.stringify(
      {
        "dialog-alert-small-default-title": { content: "Discard changes?" },
        "dialog-alert-small-default-description": { content: "What you changed in this agent will be lost." },
        "dialog-alert-small-default-primary/button-destructive-label": { content: "Discard" },
      },
    )},440,320)`,
  ],
  [
    "Library / Agents / Restore · Choose a new name",
    `catalog(screen,${list({ tab: "archived", items: ARCHIVED })});scrim(screen);dlg=dialog(screen,"dialog-form-small-default",${JSON.stringify(
      {
        "dialog-form-small-default-title": { content: "Choose a new name" },
        "dialog-form-small-default-description": {
          content: 'Another agent took the name "Atlas" while this one was archived.',
        },
        "dialog-form-small-default-primary/button-default-label": { content: "Restore" },
      },
    )},440,300);Replace(dlg+"/"+A+"dialog-form-small-default-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[field("Name","Atlas Classic","People will mention this agent with @name.",{focused:1})]))`,
  ],
];

const FILES = {
  catalog: { prelude: CATALOG, screens: catalogScreens },
  profile: { prelude: CATALOG, screens: profileScreens },
  form: { prelude: CATALOG + FORM, screens: formScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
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
const NEW_COMPONENTS = /^Agents \/ (Agent catalog row|Agent profile) \//;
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
