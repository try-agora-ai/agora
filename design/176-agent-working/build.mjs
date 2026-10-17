// #176: draws the agent working design approved in Figma (#103 round 3, #111) and what it left undrawn, with the
// pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md).
// Usage: node design/176-agent-working/build.mjs [agent-working|sets|proposals|components]...
// Each run draws the file from scratch, so node ids change; the PNGs go to png/<screen>.png.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { movePngs } from "../move-pngs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The size of the approved Figma screens, so each PNG sits beside its capture in figma/.
const WIDTH = 1440;
const HEIGHT = 960;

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
const W=${WIDTH}, H=${HEIGHT};
`;

// The Room as the app lays it out (apps/web/src/components/agora/room-view.tsx), as in design/members-panel: the Work
// sidebar, the Room with its header, conversation and composer, and a side panel when one is open. The approved Figma
// screens also show Metis, Chats, the workspace switcher and the Context panel, which the app does not have yet.
const ROOM = `
const PEOPLE={alex:["Alex Rivera","AR"],gabriel:["Gabriel","GM"],maya:["Maya Chen","MC"],bruno:["Bruno Lima","BL"]};
const AGENTS={atlas:["Atlas","AT","Summarizes threads and drafts from the Library"],nova:["Nova","NV","Prepares agendas and meeting notes"]};
const ROOMS=["Product launch","General","Design team"];
const sidebar=(p,cfg)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of ROOMS){const on=n===ROOMS[0],busy=(cfg.working||[]).includes(n),at=(cfg.mentioned||[]).includes(n);
// #176 proposal: the sidebar Room as a library component, with the working dots and, beside them, an unread mention.
if(cfg.working){const id="room-item-"+(on?"selected":"default")+"-"+([at&&"mentioned",busy&&"working"].filter(Boolean).join("-")||"plain");ref(g,"Room item / "+n,id,{[id+"-name"]:{content:n}},{width:"fill_container"});continue}
const it=fr(g,"Room item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-accent")}:{})});
ic(it,"hash",18,"sidebar-foreground");tx(it,"Name",n,13,on?"500":"400","sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,PEOPLE.maya[0],"avatar-person",{"avatar-person-initials":{content:"MC"}});
tx(f,"Name",PEOPLE.maya[0],13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
const message=(p,who,text)=>{const own=who==="maya",v=own?"message-end-default":"message-start-default";
const d={[v+"-text"]:{content:text},[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
return ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"})};
// The answer enters whole at the end; the quote of the request sits on top of it, over the bubble. The bubble is drawn
// at its 540 px maximum (#111); a short answer hugs its text, as in the approved screens.
const HUG={"message-agent-default-bubble":{width:"fit_content"}};
const answer=(p,quote,text)=>{const a=fr(p,"Answer / Atlas",{width:"fill_container",layout:"vertical",gap:S(2)});
const q=fr(a,"Quote",{padding:[0,0,0,S(10)]});ref(q,"Reply quote","reply-quote",{"reply-quote-author":{content:quote[0]},"reply-quote-excerpt":{content:quote[1]}});
ref(a,"Message / Atlas","message-agent-default",{...HUG,"message-agent-default-text":{content:text,textGrowth:"auto",width:"fit_content"}});return a};
// The working line lines up with the bubbles, after the avatar column.
const line=(p,id,d)=>{const w=fr(p,"Working line",{width:"fill_container",padding:[0,0,0,S(10)]});return ref(w,"Working line",id,d)};
const day=(p,label)=>{const w=fr(p,"Day / "+label,{width:"fill_container",justifyContent:"center"});tx(w,"Label",label,12,"400","muted-foreground")};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const h=fr(main,"Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","Product launch",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
ref(h,"Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users",fill:C("foreground")}},cfg.panel?{fill:C("secondary")}:{});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),clip:true});
for(const item of cfg.log){const[kind,...a]=item;
if(kind==="day")day(log,a[0]);else if(kind==="answer")answer(log,a[0],a[1]);else if(kind==="line")line(log,a[0],a[1]);else message(log,kind,a[0])}
if(cfg.pinned){const w=fr(main,"Pinned",{width:"fill_container",justifyContent:"center"});ref(w,"Working line",cfg.pinned[0],cfg.pinned[1])}
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message Product launch…"}},{width:"fill_container"});
if(!cfg.panel)return;
fr(pg,"Separator",{width:1,height:"fill_container",fill:C("border")});
// The Activity panel is as wide as in Figma (384); the Members panel keeps the width of design/members-panel.
const wide=cfg.panel.name==="Activity panel";
const pn=fr(pg,cfg.panel.name,{width:wide?384:344,height:"fill_container",layout:"vertical",gap:S(4),padding:wide?S(5):S(4)});
cfg.panel.draw(pn)};
`;

// Who asked and what, as in the approved screens; Maya Chen, an admin of the Room, is the one looking.
const BRIEF = ["alex", "The launch brief is ready. Can we check the remaining risks before our review?"];
const ASK = ["gabriel", "@Atlas summarize the launch risks"];
const PRICING = ["maya", "I'll add the pricing notes to the brief in the meantime."];
const RUNBOOK = ["alex", "Support still has no runbook for the new plan. Flagging it here."];
const NOVA = ["alex", "@Nova draft the review agenda"];
const FAQ = ["maya", "@Atlas when you're done, draft the support FAQ from the brief"];
const COMPARE = ["alex", "@Atlas then compare pricing with the last launch"];
const ANSWER = [
  "answer",
  ["Gabriel", "summarize the launch risks"],
  "Three risks remain before the review:\n1. Onboarding drop-off at step 3 is still above target.\n2. Pricing page copy is not approved yet.\n3. Support has no runbook for the new plan.",
];
const TODAY = ["day", "Today"];
const lineOf = (id, overrides = {}) => [
  "line",
  id,
  Object.fromEntries(Object.entries(overrides).map(([part, content]) => [`${id}-${part}`, { content }])),
];
const activity = (queue, overrides) =>
  `{name:"Activity panel",draw:pn=>{ref(pn,"Side panel header","side-panel-header-activity");tx(pn,"Caption","Room queue · today",12,"400","muted-foreground");ref(pn,"Activity queue",${JSON.stringify(queue)},${JSON.stringify(overrides ?? {})},{width:"fill_container"})}}`;
const screen = (cfg) => {
  const { panel, ...rest } = cfg;
  return `room(screen,{...${JSON.stringify(rest)}${panel ? `,panel:${panel}` : ""}})`;
};

const agentWorkingScreens = [
  [
    "Room / Agent working / Right after the request",
    screen({ log: [TODAY, BRIEF, ASK, lineOf("working-line-one-inline")] }),
  ],
  [
    "Room / Agent working / Other messages arrived",
    screen({ log: [TODAY, BRIEF, ASK, PRICING, RUNBOOK, lineOf("working-line-one-inline", { time: "· 0:24" })] }),
  ],
  [
    "Room / Agent working / Scrolled up, line pinned",
    screen({
      log: [
        ["day", "Yesterday"],
        ["alex", "Legal asked for the final pricing table by Thursday."],
        ["maya", "Noted. I will send it after the review."],
        ["alex", "Pricing page copy goes to legal tomorrow morning."],
        ["maya", "Great, I'll keep the brief in sync with it."],
        ["gabriel", "Onboarding numbers for step 3 are in the shared folder."],
        TODAY,
        BRIEF,
        ASK,
      ],
      pinned: ["working-line-one-pinned", { "working-line-one-pinned-time": { content: "· 0:31" } }],
    }),
  ],
  [
    "Room / Agent working / Two agents working",
    screen({ log: [TODAY, BRIEF, ASK, NOVA, PRICING, lineOf("working-line-several-inline")] }),
  ],
  [
    "Room / Agent working / Activity, epic 1",
    screen({
      log: [TODAY, BRIEF, ASK, PRICING, NOVA, lineOf("working-line-several-inline", { action: "Hide" })],
      panel: activity("activity-queue-epic-1"),
    }),
  ],
  [
    "Room / Agent working / Activity with a queue, epic 4",
    screen({
      log: [TODAY, BRIEF, ASK, FAQ, COMPARE, lineOf("working-line-with-queue-inline", { action: "Hide" })],
      // The viewer reads their own request as "You".
      panel: activity("activity-queue-epic-4", {
        "activity-queue-epic-4-queued-item-1/activity-item-queued-quote/reply-quote-author": { content: "You" },
      }),
    }),
  ],
  ["Room / Agent working / Answer arrived", screen({ log: [TODAY, BRIEF, ASK, PRICING, RUNBOOK, ANSWER] })],
  [
    "Room / Agent working / Answer arrived, queue moves on",
    screen({
      log: [
        TODAY,
        BRIEF,
        ASK,
        FAQ,
        COMPARE,
        ANSWER,
        lineOf("working-line-with-queue-inline", { activity: "is working · 1 waiting" }),
      ],
    }),
  ],
  [
    "Room / Agent working / Stopped at the step limit",
    screen({
      log: [TODAY, BRIEF, ASK, PRICING, RUNBOOK, lineOf("working-line-stopped-inline")],
      panel: activity("activity-queue-stopped"),
    }),
  ],
  [
    "Room / Agent working / Failed",
    screen({
      log: [TODAY, BRIEF, ASK, PRICING, RUNBOOK, lineOf("working-line-failed-inline")],
      panel: activity("activity-queue-failed"),
    }),
  ],
];

// Each migrated set laid out as in Figma, so its PNG sits beside the capture in figma/.
const SETS = `
const set=(screen,layout,gap,pad)=>{const f=fr(screen,"Set",{x:0,y:0,layout,gap,padding:pad,fill:C("muted")});return f};
const all=(p,ids)=>ids.forEach(id=>ref(p,id,id));
const rows=(screen,ids,perRow,gap)=>{const f=set(screen,"vertical",gap,S(4));for(let i=0;i<ids.length;i+=perRow){const r=fr(f,"Row",{layout:"horizontal",gap});all(r,ids.slice(i,i+perRow))}};
`;
const LONG_ANSWER =
  "Three risks remain before the review: onboarding drop-off at step 3 is still above target, the pricing page copy is not approved yet, and support has no runbook for the new plan. I would start with the runbook, because the other two already have an owner and a date, and the support team needs at least two days to rehearse it before Thursday.";
const STATES = ["one", "several", "with-queue", "stopped", "failed"];
const ITEMS = ["working", "working-expanded", "queued", "done", "stopped", "failed"];
const setScreens = [
  [
    "Set / Conversation / Working line",
    `const f=set(screen,"vertical",S(4),S(4));all(f,${JSON.stringify([...STATES.map((s) => `working-line-${s}-inline`), ...STATES.map((s) => `working-line-${s}-pinned`)])})`,
  ],
  ["Set / Work / Activity queue item", `rows(screen,${JSON.stringify(ITEMS.map((s) => `activity-item-${s}`))},3,S(6))`],
  [
    "Set / Work / Activity queue",
    `rows(screen,${JSON.stringify(["epic-1", "epic-4", "stopped", "failed"].map((q) => `activity-queue-${q}`))},4,S(8))`,
  ],
  [
    "Set / Conversation / Run step",
    `const f=set(screen,"vertical",S(3),S(3));all(f,["run-step-done","run-step-current"])`,
  ],
  ["Set / Conversation / Reply quote", `const f=set(screen,"vertical",0,0);all(f,["reply-quote"])`],
  [
    "Set / Conversation / Message bubble · Actor=Agent",
    `const f=set(screen,"vertical",0,0);ref(f,"message-agent-default","message-agent-default",{"message-agent-default-bubble":{width:"fit_content"},"message-agent-default-text":{textGrowth:"auto",width:"fit_content"}})`,
  ],
  // #111: the agent bubble stops at 540 px and wraps, even in a column wider than that.
  [
    "Set / Conversation / Message bubble · Actor=Agent, long answer in an 800 px column",
    `const f=set(screen,"vertical",0,S(4));const c=fr(f,"Column",{width:800,layout:"vertical",fill:C("background")});ref(c,"Message / Atlas","message-agent-default",{"message-agent-default-text":{content:${JSON.stringify(LONG_ANSWER)}}})`,
  ],
  [
    "Set / Work / Side panel header · Active=Activity",
    `const f=set(screen,"vertical",0,0);all(f,["side-panel-header-activity"])`,
  ],
];

// #176 proposals, founder's acceptance pending: the working dots in the sidebar list, the "n people · n agents"
// summary and the Agents section of the Members panel (#17), with the "Agent" badge of #16. The summary leaves the
// agents archived in Library out (the orchestrator's default answer on #182, open to the founder's acceptance).
const members = (agents) => {
  const people = [
    ["gabriel", "Admin"],
    ["maya", "Admin"],
    ["alex", "Member"],
  ];
  const active = agents.filter(([, archived]) => !archived).length;
  return `{name:"Members panel",draw:pn=>{
ref(pn,"Side panel header","side-panel-header-members");
tx(pn,"Summary",${JSON.stringify(`${people.length} people · ${active} ${active === 1 ? "agent" : "agents"}`)},12,"400","muted-foreground");
btn(pn,"outline","Add people",{icon:"user-plus"});
const ps=fr(pn,"People",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(ps,"Label","People",12,"500","foreground");
for(const[who,role]of ${JSON.stringify(people)}){const P="member-row-default";
ref(ps,PEOPLE[who][0],P,{[P+"-name"]:{content:PEOPLE[who][0]+(who==="maya"?" (you)":"")},[P+"-role"]:{content:role},[P+"-avatar/avatar-person-initials"]:{content:PEOPLE[who][1]}},{width:"fill_container"})}
const as=fr(pn,"Agents",{width:"fill_container",layout:"vertical",gap:S(1)});
const head=fr(as,"Header",{width:"fill_container",alignItems:"center"});
tx(head,"Label","Agents",12,"500","foreground",{textGrowth:"fixed-width",width:"fill_container"});
btn(head,"ghost","Add agent",{icon:"bot",height:32});
const agents=${JSON.stringify(agents)};
if(agents.length===0)tx(as,"Empty","No agents yet. Add one to make it available to mention.",13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5});
for(const[who,archived]of agents){const P="agent-row-default-description";
ref(as,AGENTS[who][0],P,{[P+"-name"]:{content:AGENTS[who][0]},[P+"-description"]:{content:AGENTS[who][2]},[P+"-archived"]:{enabled:!!archived},[P+"-avatar/avatar-agent-initials"]:{content:AGENTS[who][1]}},{width:"fill_container"})}
}}`;
};
const PENDING = " · pending founder approval";
const proposalScreens = [
  [
    `Room / Sidebar / Agent working${PENDING}`,
    screen({
      working: ["Product launch", "Design team"],
      mentioned: ["General", "Design team"],
      log: [TODAY, BRIEF, ASK, lineOf("working-line-one-inline")],
    }),
  ],
  [
    `Room / Members / People and agents${PENDING}`,
    screen({
      log: [TODAY, BRIEF, ASK, PRICING, RUNBOOK, ANSWER],
      panel: members([
        ["atlas", false],
        ["nova", true],
      ]),
    }),
  ],
  [`Room / Members / No agents yet${PENDING}`, screen({ log: [TODAY, BRIEF, PRICING, RUNBOOK], panel: members([]) })],
];

const FILES = {
  "agent-working": { prelude: ROOM, screens: agentWorkingScreens },
  sets: { prelude: SETS, screens: setScreens, fit: true },
  proposals: { prelude: ROOM, screens: proposalScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function build(file) {
  const { prelude, screens, fit } = FILES[file];
  const pen = join(here, `${file}.pen`);
  writeFileSync(
    pen,
    `${JSON.stringify({ version: "2.21", imports: { agora: "../spike-pen/agora.lib.pen" }, children: [] })}\n`,
  );
  const exportDir = mkdtempSync(join(tmpdir(), `pen-${file}-`));
  const gap = 160;
  const commands = screens.map(([name, body], i) => {
    const position = { x: (i % 4) * (WIDTH + gap), y: Math.floor(i / 4) * (HEIGHT + gap) };
    // A set hugs its components, like the Figma set it is compared with; a screen has the Figma screen size.
    const frame = fit
      ? { type: "frame", name, ...position, layout: "vertical" }
      : { type: "frame", name, ...position, width: WIDTH, height: HEIGHT, layout: "none", clip: true };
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
  const dir = join(here, fit ? "png/sets" : "png");
  movePngs(
    exportDir,
    dir,
    screens.map(([name]) => [`${ids.get(name)}.png`, `${slug(name)}.png`]),
  );
  const problems = output.split("\n").filter((l) => l.includes("problem "));
  process.stdout.write(`${file}.pen: ${screens.length} screens${problems.length ? `\n${problems.join("\n")}` : ""}\n`);
}

// The library components this issue added, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS =
  /^(avatar-agent|working-dots|step-pulse|run-step-|reply-quote|badge-agent|message-agent-|working-line-|activity-item-|activity-queue-|side-panel-header-activity|room-item-.*-working|agent-row-.*-description)/;
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => NEW_COMPONENTS.test(n.id))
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
