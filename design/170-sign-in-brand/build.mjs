// #170: draws the sign-in and first-access screens with the brand of the Branding file, with the pen.dev headless
// editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables (docs/research/pen-dev.md).
// Usage: node design/170-sign-in-brand/build.mjs [sign-in|first-access|components]...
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
const serif=(p,name,content,size,o)=>tx(p,name,content,size,"400","foreground",{fontFamily:V("font/serif"),lineHeight:1.1,textGrowth:"fixed-width",width:"fill_container",...o});
const ic=(p,name,size,color,o)=>Insert(p,{type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const ref=(p,name,id,d,o)=>Insert(p,{type:"ref",name,ref:A+id,descendants:desc(d),...o});
const lead=(v,icon)=>icon?{["button-"+v+"-leading"]:{enabled:true,icon,name:"Icon / Lucide / "+icon}}:{};
const btn=(p,v,label,o)=>{const{icon,...rest}=o||{};return ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label},...lead(v,icon)},rest)};
`;

// The auth page: the brand scene and the form column. Wide: the scene on the left half (Layout=Side). Narrow: the
// scene as a band above the form (Layout=Top). The column is 384 wide, as SignIn.tsx (max-w-96).
const PAGE = `
const page=()=>{
if(narrow){ref(screen,"Scene","scene-top",{},{width:"fill_container"});
const b=fr(screen,"Body",{width:"fill_container",height:"fill_container",layout:"vertical",padding:[S(8),S(6)]});
return fr(b,"Column",{width:"fill_container",layout:"vertical",gap:S(8)})}
ref(screen,"Scene","scene-side",{},{height:"fill_container"});
const m=fr(screen,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",justifyContent:"center",alignItems:"center",padding:S(12)});
return fr(m,"Column",{width:384,layout:"vertical",gap:S(8)})};
const head=(p,title,body)=>{const h=fr(p,"Header",{width:"fill_container",layout:"vertical",gap:S(2)});serif(h,"Title",title,40);if(body)para(h,"Description",body,14,"muted-foreground");return h};
const group=p=>fr(p,"Actions",{width:"fill_container",layout:"vertical",gap:S(3)});
const notice=(p,kind,content)=>ref(p,"Notice","notice-"+kind,{["notice-"+kind+"-text"]:{content}},{width:"fill_container"});
const field=(p,label,state,value,message,placeholder)=>{const P="form-field-"+state;return ref(p,label,P,{[P+"-label"]:{content:label},[P+"-value"]:{content:value||placeholder,fill:C(value?"foreground":"muted-foreground")},[P+"-message"]:message?{content:message}:{enabled:false}},{width:"fill_container"})};
const result=(p,icon,tone,title,body)=>{const r=fr(p,"Result",{width:"fill_container",layout:"vertical",gap:S(4)});
const b=fr(r,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("full"),fill:C(tone==="accent"?"accent":"muted")});ic(b,icon,24,tone==="accent"?"accent-foreground":"muted-foreground");
head(r,title,body);return r};
`;

const SIGN_IN = `
const signIn=(cfg)=>{const c=page();
head(c,"Welcome to Agora","Sign in to work with your team and its agents.");
if(cfg.notice)notice(c,cfg.notice[0],cfg.notice[1]);
const g=group(c);btn(g,"outline","Continue with Google",{width:"fill_container"});btn(g,"outline","Continue with Microsoft",{width:"fill_container"});
const dv=fr(c,"Divider",{width:"fill_container",gap:S(3),alignItems:"center"});fr(dv,"Line",{width:"fill_container",height:1,fill:C("border")});tx(dv,"Or","or",12,"400","muted-foreground");fr(dv,"Line",{width:"fill_container",height:1,fill:C("border")});
const e=group(c);field(e,"Email",cfg.field||"default",cfg.value,cfg.message,"name@company.com");
btn(e,cfg.sending?"default-loading":"default",cfg.sending?"Sending link…":"Email me a sign-in link",{width:"fill_container",icon:cfg.sending?undefined:"mail"})};
`;
const CHECK_EMAIL = `const c=page();result(c,"mail-check","accent","Check your email","We sent a sign-in link to joao@acme.com. It works once and expires in 10 minutes.");
const g=group(c);btn(g,"outline","Use a different email",{width:"fill_container"});
const r=fr(c,"Resend",narrow?{layout:"vertical",alignItems:"start"}:{gap:S(1),alignItems:"center"});tx(r,"Text","Didn't get it? Check your spam folder, or",13,"400","muted-foreground");btn(r,"ghost","resend the link")`;
const signInScreens = [
  ["Auth / Sign in / Default", `signIn({})`],
  [
    "Auth / Sign in / From an invite",
    `signIn({notice:["info","You've been invited to a workspace on Agora. Sign in with the email address the invite was sent to."]})`,
  ],
  [
    "Auth / Sign in / Provider error",
    `signIn({notice:["error","Sign-in was cancelled. Choose an account to continue."]})`,
  ],
  [
    "Auth / Sign in / Email not valid",
    `signIn({field:"error",value:"joao@acme",message:"Enter a full email address, like name@company.com."})`,
  ],
  ["Auth / Sign in / Sending link", `signIn({field:"default",value:"joao@acme.com",sending:1})`],
  ["Auth / Sign in / Check your email", CHECK_EMAIL],
  [
    "Auth / Sign in / Link expired",
    `const c=page();result(c,"hourglass","muted","This sign-in link has expired","Sign-in links work once and expire after 10 minutes. Get a new one to continue.");
const g=group(c);field(g,"Email","default","joao@acme.com");btn(g,"default","Email me a new link",{width:"fill_container",icon:"mail"});btn(g,"ghost","Back to sign in",{width:"fill_container"})`,
  ],
  ["Auth / Sign in / Default · 390", `signIn({})`, "narrow"],
  ["Auth / Sign in / Check your email · 390", CHECK_EMAIL, "narrow"],
];

// The first access: who creates the workspace names it; who comes by invite joins it. Both are then members of General (#115).
const FIRST = `
const create=(cfg)=>{const c=page();
head(c,"Create workspace","Welcome, Ana Souza. Your workspace brings together your team, its Rooms and its agents.");
const g=group(c);field(g,"Workspace name",cfg.field||"focused",cfg.value,cfg.message,"Acme");
btn(g,cfg.creating?"default-loading":"default","Create workspace",{width:"fill_container"});
para(c,"Next","Your workspace starts with General, a Room for everyone you invite.",13,"muted-foreground")};
const invited=(cfg)=>{const c=page();
const h=fr(c,"Invite",{width:"fill_container",layout:"vertical",gap:S(3)});
const m=fr(h,"Workspace mark",{width:56,height:56,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("secondary")});tx(m,"Initials","AC",20,"600","foreground");
tx(h,"Invited by","Ana Souza invited you to join",14,"400","muted-foreground");serif(h,"Workspace","Acme",40);
const d=fr(c,"Details",{width:"fill_container",layout:"vertical",gap:S(3),padding:S(4),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const[k,v]of[["You'll join as","Member"],["Signed in as","joao@acme.com"]]){const r=fr(d,k,{width:"fill_container",gap:S(4)});tx(r,"Key",k,13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container"});tx(r,"Value",v,13,"500","foreground")}
const g=group(c);btn(g,cfg.joining?"default-loading":"default",cfg.joining?"Joining…":"Join workspace",{width:"fill_container"});
para(g,"Note","You're not part of Acme until you join.",12,"muted-foreground",{textAlign:"center"});
const n=fr(c,"Not you",{gap:S(1),alignItems:"center"});tx(n,"Text","Not joao@acme.com?",13,"400","muted-foreground");btn(n,"ghost","Sign out")};
`;
const firstScreens = [
  ["Auth / Create workspace / Default", `create({})`],
  [
    "Auth / Create workspace / Name not valid",
    `create({field:"error",value:" ",message:"Enter a name for the workspace."})`,
  ],
  ["Auth / Create workspace / Creating", `create({field:"default",value:"Acme",creating:1})`],
  ["Auth / Accept invite / Default", `invited({})`],
  ["Auth / Accept invite / Joining", `invited({joining:1})`],
  [
    "Auth / Accept invite / Expired",
    `const c=page();result(c,"hourglass","muted","This invite has expired","Invites last 7 days. Ask Ana Souza to send you a new one.");const g=group(c);btn(g,"outline","Go to Agora",{width:"fill_container"})`,
  ],
  ["Auth / Create workspace / Default · 390", `create({})`, "narrow"],
];

const SCREEN = {
  wide: { width: 1280, height: 800, layout: "horizontal" },
  narrow: { width: 390, height: 844, layout: "vertical" },
};
const FILES = {
  "sign-in": { prelude: PAGE + SIGN_IN, screens: signInScreens },
  "first-access": { prelude: PAGE + FIRST, screens: firstScreens },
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
  let x = 0;
  const commands = screens.map(([name, body, size = "wide"], i) => {
    const screen = SCREEN[size];
    const position = { x, y: 0 };
    x += screen.width + gap;
    const frame = { type: "frame", name, ...position, clip: true, fill: "$agora:color/background", ...screen };
    const input = `${PRELUDE}${prelude}const narrow=${size === "narrow"};screen=Insert(document,${JSON.stringify(frame)});\n${body}`;
    return `execute(${JSON.stringify({ description: `${i + 1}. ${name}`, input })})`;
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

// The brand components of the library, one PNG each, so they can be reviewed on their own.
function components() {
  const lib = join(here, "../spike-pen/agora.lib.pen");
  const ids = JSON.parse(readFileSync(lib, "utf8"))
    .children.filter((n) => n.name.startsWith("Brand /"))
    .map((n) => n.id);
  const exportDir = mkdtempSync(join(tmpdir(), "pen-components-"));
  // The copy sits beside the library, so the scene's image path, relative to the library, still resolves.
  const copy = join(here, "../spike-pen/.lib-export.pen");
  const input = `execute(${JSON.stringify({ input: `Export(${JSON.stringify(ids)},"png",${JSON.stringify(exportDir)},{scale:1})` })})\nexit()\n`;
  const run = spawnSync("pen", ["interactive", "-i", lib, "-o", copy], { input, encoding: "utf8" });
  rmSync(copy, { force: true });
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
