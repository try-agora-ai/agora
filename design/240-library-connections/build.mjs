// #240: draws Library → Connections and Files (the list of Connections, connecting Notion and Google Drive by OAuth,
// choosing what to sync, the state of a Connection, reconnecting, the files an Owner uploads, and what a member sees)
// with the pen.dev headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval" (#2).
// Usage: node design/240-library-connections/build.mjs [connections|status|files|components]...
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
const OT=(name,content,size,weight,color,o)=>({type:"text",name,content,fontFamily:V("font/sans"),fontSize:size,fontWeight:weight,fill:C(color),...o});
const OF=(name,o,children)=>({type:"frame",name,...o,children});
const OR=(name,id,d,o)=>({type:"ref",name,ref:A+id,descendants:desc(d),...o});
const OI=(name,size,color,o)=>({type:"icon",name:"Icon / Lucide / "+name,library:"lucide",icon:name,width:size,height:size,fill:C(color),...o});
const W=${WIDTH}, H=${HEIGHT};
`;

// The Library page as the Work layout draws it: Navigation / AppSidebar with Library open, its content swapped for the
// pages of Library (Agents and Connections, only for an Owner) over the Rooms, and the main column beside it.
const PAGE = `
const SB="app-sidebar-library-some";
const nav=(name,glyph,on)=>{const P="nav-item-"+(on?"active":"default");return OR("Item / "+name,P,{[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph},[P+"-label"]:{content:name}},{width:"fill_container"})};
// cfg: member (a member of the workspace, who has no Manage nor Connections), page ("agents"|"connections").
const page=(p,cfg)=>{
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
const d=cfg.member?{[SB+"-area-manage"]:{enabled:false},[SB+"-profile/profile-button-default-avatar/avatar-person-initials"]:{content:"BC"},[SB+"-profile/profile-button-default-name"]:{content:"Bruno Costa"}}:{};
const sb=ref(pg,"Sidebar",SB,d,{height:"fill_container"});
const pages=[nav("Agents","bot",cfg.page==="agents")];
if(!cfg.member)pages.push(nav("Connections","plug",cfg.page==="connections"));
const label=t=>OT("Label",t,12,"400","sidebar-foreground",{lineHeight:1.5,textGrowth:"fixed-width",width:"fill_container"});
Replace(sb+"/"+A+SB+"-content",OF("Content",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4)},[
OF("Library",{width:"fill_container",layout:"vertical",gap:S(1)},[OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Library")]),...pages]),
OF("Rooms",{width:"fill_container",layout:"vertical",gap:S(1)},[
OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Rooms"),OF("New room",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md")},[OI("plus",24,"sidebar-foreground")])]),
...["Weekly sync","Launch plan","General"].map(n=>nav(n,"hash",false))])]));
return fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]})};
const notice=(p,kind,content)=>ref(p,"Notice","notice-"+kind,{["notice-"+kind+"-text"]:{content}},{width:"fill_container"});
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y)=>ref(p,"Dialog",id,d,{x:(W-w)/2,y});
const empty=(main,icon,title,body,action)=>{const c=fr(main,"Empty",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
const t=fr(c,"Texts",{width:400,layout:"vertical",gap:S(3),alignItems:"center"});
tx(t,"Title",title,16,"600","foreground");para(t,"Body",body,14,"muted-foreground",{textAlign:"center"});
if(action)ref(c,action,"button-outline",{"button-outline-label":{content:action}});return c};
`;

// The list of Connections: every provider has a row, connected or not, so the empty list is the three of them with
// Connect (as Dust lists its connections). A row opens the page of its Connection.
const PROVIDERS = {
  notion: {
    name: "Notion",
    mark: "provider-mark-notion",
    about: "Pages and databases, read with one account for the whole workspace.",
    by: "Connected by Ana Lima on Oct 3, 2026 · agora-admin@acme.com",
  },
  drive: {
    name: "Google Drive",
    mark: "provider-mark-google-drive",
    about: "Docs, Sheets, Slides and files in folders and shared drives, read-only, with one account.",
    by: "Connected by Carla Dias on Oct 14, 2026 · agora-admin@acme.com",
  },
  files: {
    name: "Files",
    mark: "provider-mark-files",
    about: "PDF, DOCX, PPTX, TXT, MD and CSV files that Owners upload, up to 50 MB each.",
    by: "Connected by Ana Lima on Oct 3, 2026",
    action: ["Upload files", "upload"],
  },
};

const CONNECTIONS = `
const PROVIDERS=${JSON.stringify(PROVIDERS)};
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,"-");
const BADGE={"Connecting":"accent","Syncing":"accent","Synced":"secondary","Sync error":"destructive","Needs reconnecting":"destructive"};
const ACTION={"Not connected":"outline","Connecting":"default-loading","Syncing":"outline","Synced":"outline","Sync error":"outline","Needs reconnecting":"default"};
// items: [provider key, state, {meta, detail}].
const connections=(main,cfg)=>{
const h=fr(main,"Header",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(h,"Title","Connections",18,"600","foreground",{lineHeight:1.5});
para(h,"Description","Connect where your team keeps documents and choose what Agora syncs. Collections decide which Rooms can search it.",14,"muted-foreground");
for(const n of cfg.notices||[])notice(main,n[0],n[1]);
const l=fr(main,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const[k,state,o]of cfg.items){const pr=PROVIDERS[k],P="connection-row-"+slug(state),o2=o||{};
const d={[P+"-name"]:{content:pr.name},[P+"-meta"]:{content:o2.meta||(state==="Not connected"?pr.about:state==="Connecting"?"Back from "+pr.name+". Finishing the connection…":pr.by)}};
if(o2.detail)d[P+"-detail"]={content:o2.detail};
const B=BADGE[state];if(B&&o2.badge)d[P+"-badge/badge-"+B+"-label"]={content:o2.badge};
const act=ACTION[state];if(state==="Not connected"&&pr.action){d[P+"-action/button-"+act+"-label"]={content:pr.action[0]};d[P+"-action/button-"+act+"-leading"]={enabled:true,icon:pr.action[1],name:"Icon / Lucide / "+pr.action[1]}}
const r=ref(l,pr.name,P,d,{width:"fill_container"});
if(k!=="notion")Replace(r+"/"+A+P+"-mark",OR("Mark",pr.mark,{}))}
return l};
`;

const NONE = [
  ["notion", "Not connected"],
  ["drive", "Not connected"],
  ["files", "Not connected"],
];
const CONNECTED = [
  ["notion", "Synced"],
  ["drive", "Syncing", { detail: "312 documents so far" }],
  ["files", "Synced", { detail: "18 files · 1 failed" }],
];
const list = (items, notices) => `connections(page(screen,{page:"connections"}),${JSON.stringify({ items, notices })})`;

// Connect: Overlay / Dialog, Kind=Form, Size=Small, before leaving for the provider. It recommends a dedicated account,
// because the credential serves the whole workspace and the Connection reads what that account can read (#2).
const DEDICATED =
  "Use a dedicated account, like agora-admin@acme.com, not your own. Agora reads only what that account can see, and the Connection keeps working when people leave.";
const connect = (behind, provider, cfg) => {
  const P = "dialog-form-small-default";
  const d = {
    [`${P}-title`]: { content: cfg.title },
    [`${P}-description`]: { content: cfg.description },
    [`${P}-primary/button-default-label`]: { content: `Continue to ${provider}` },
    [`${P}-primary/button-default-leading`]: {
      enabled: true,
      icon: "external-link",
      name: "Icon / Lucide / external-link",
    },
  };
  return `${behind};scrim(screen);const dlg=dialog(screen,${JSON.stringify(P)},${JSON.stringify(d)},440,240);Replace(dlg+"/"+A+${JSON.stringify(`${P}-body`)},OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[OR("Dedicated account","notice-info",{"notice-info-text":{content:${JSON.stringify(cfg.notice)}}},{width:"fill_container"}),OT("Next",${JSON.stringify(cfg.next)},13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]))`;
};

// Choose what to sync: Overlay / Dialog, Kind=Form, Size=Medium (a list with search, docs/DESIGN.md). Choosing a root
// syncs everything under it, also what is created there later: the selection is never frozen (#2).
const CHOOSE = `
const option=(state,name,kind,glyph,o)=>{o=o||{};const P="sync-option-"+state;
const d={[P+"-name"]:{content:name},[P+"-kind"]:{content:kind},[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph}};
if(o.open)d[P+"-chevron"]={icon:"chevron-down",name:"Icon / Lucide / chevron-down"};
if(o.leaf)d[P+"-chevron"]={opacity:0};
return OR(name,P,d,{width:"fill_container",...(o.child?{padding:[0,S(2),0,S(8)]}:{})})};
const choose=(cfg)=>{const P="dialog-form-medium-default";
const dlg=dialog(screen,P,{[P+"-title"]:{content:cfg.title},[P+"-description"]:{content:cfg.description},[P+"-primary/button-default-label"]:{content:"Start syncing"}},560,96);
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(3)},[
OF("Search",{width:"fill_container",height:36,gap:S(2),padding:[0,S(3)],alignItems:"center",cornerRadius:R("md"),fill:C("background"),stroke:C("input"),strokeWidth:1},[OI("search",16,"muted-foreground"),OT("Value",cfg.search,14,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container"})]),
OF("Tree",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1},cfg.options.map(a=>option(...a))),
OT("Selected",cfg.selected,13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]))};
`;

const NOTION_OPTIONS = [
  ["mixed", "Product wiki", "Page", "file-text", { open: 1 }],
  ["checked", "Roadmap", "Page", "file-text", { child: 1 }],
  ["unchecked", "Design reviews", "Page", "file-text", { child: 1 }],
  ["checked", "Specs", "Database", "database", { child: 1, leaf: 1 }],
  ["checked", "Meeting notes", "Database", "database", { leaf: 1 }],
  ["unchecked", "Customers", "Database", "database", { leaf: 1 }],
  ["checked", "Team handbook", "Page", "file-text", {}],
  ["unchecked", "Ana's notes", "Page", "file-text", {}],
];
const DRIVE_OPTIONS = [
  ["mixed", "My Drive", "Drive", "hard-drive", { open: 1 }],
  ["checked", "Board", "Folder", "folder", { child: 1 }],
  ["unchecked", "Drafts", "Folder", "folder", { child: 1 }],
  ["checked", "Marketing", "Shared drive", "hard-drive", {}],
  ["unchecked", "Sales", "Shared drive", "hard-drive", {}],
  ["unchecked", "Finance", "Shared drive", "hard-drive", {}],
];

const connectionsScreens = [
  ["Library / Connections / No connections", list(NONE)],
  ["Library / Connections / Connected", list(CONNECTED)],
  [
    "Library / Connections / Connect Notion",
    connect(list(NONE), "Notion", {
      title: "Connect Notion",
      description: "Agora reads Notion with the access of the account you sign in with, for the whole workspace.",
      notice: DEDICATED,
      next: "Notion asks which pages Agora may read. Back here, you choose what to sync.",
    }),
  ],
  [
    "Library / Connections / Connect Google Drive",
    connect(list(NONE), "Google", {
      title: "Connect Google Drive",
      description:
        "Agora reads Google Drive, read-only, with the access of the account you sign in with, for the whole workspace.",
      notice: DEDICATED,
      next: "Google asks you to allow read-only access to Drive. Back here, you choose the folders and shared drives to sync.",
    }),
  ],
  ["Library / Connections / Back from Notion · Connecting", list([["notion", "Connecting"], ...NONE.slice(1)])],
  [
    "Library / Connections / Not authorized",
    list(NONE, [
      ["error", "Notion didn't give Agora access, so nothing was connected. Connect again and choose Allow access."],
    ]),
  ],
  [
    "Library / Connections / Expired",
    list(NONE, [
      [
        "error",
        "The connection to Notion expired before it finished, so nothing was connected. Connect again to start over.",
      ],
    ]),
  ],
  [
    "Library / Connections / Choose Notion pages",
    `${list([["notion", "Connecting"], ...NONE.slice(1)])};scrim(screen);choose(${JSON.stringify({
      title: "Choose what to sync from Notion",
      description:
        "Agora syncs what you choose with everything under it, and keeps up with changes, also with pages added there later.",
      search: "Search pages and databases",
      options: NOTION_OPTIONS,
      selected:
        "4 selected: 2 pages and 2 databases. Only what agora-admin@acme.com can see in Notion shows here; share more with it in Notion to add it.",
    })})`,
  ],
  [
    "Library / Connections / Choose Google Drive folders",
    `${list([NONE[0], ["drive", "Connecting", { meta: "Back from Google. Finishing the connection…" }], NONE[2]])};scrim(screen);choose(${JSON.stringify(
      {
        title: "Choose what to sync from Google Drive",
        description:
          "Agora syncs what you choose with everything under it, and keeps up with changes, also with files added there later.",
        search: "Search folders and shared drives",
        options: DRIVE_OPTIONS,
        selected:
          "2 selected: 1 folder and 1 shared drive. Docs, Sheets, Slides, PDF, DOCX, PPTX, TXT, MD and CSV are synced; other files are skipped.",
      },
    )})`,
  ],
  [
    "Library / Connections / Needs reconnecting",
    list([
      ["notion", "Needs reconnecting"],
      ["drive", "Sync error"],
      ["files", "Synced", { detail: "18 files · 1 failed" }],
    ]),
  ],
];

// A member opens Library on Agents and has no Connections in the sidebar. The address of a Connection answers as if it
// did not exist (AGENTS.md: who can't see a resource gets a 404).
const MEMBER = `
const memberAgents=main=>{
tx(fr(main,"Header",{width:"fill_container",height:52,alignItems:"center"}),"Title","Agents",18,"600","foreground");
const l=fr(main,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const[n,ini,d,m]of[["Atlas","AT","Summarizes the Room and keeps track of the decisions","GPT-5"],["Editor","ED","Reviews drafts for tone and clarity","GPT-5 mini"],["Scout","SC","Finds the documents behind a claim","GPT-5 mini"]]){const P="agent-catalog-row-workspace-default";
ref(l,n,P,{[P+"-avatar/avatar-agent-initials"]:{content:ini},[P+"-name"]:{content:n},[P+"-description"]:{content:d},[P+"-model-text"]:{content:m},[P+"-menu"]:{enabled:false}},{width:"fill_container"})}};
`;
const memberScreens = [
  ["Library / Connections / Member view", `memberAgents(page(screen,{member:1,page:"agents"}))`],
  [
    "Library / Connections / Member view · Direct link",
    `empty(page(screen,{member:1}),"file-question","Page not found","Check the address, or go back to Library.","Go to Agents")`,
  ],
];

// The page of one Connection: who connected it, its state with the counts, what it syncs and the documents cut at the
// text limit or skipped, each with why.
const DETAIL = `
const doc=(l,state,name,meta,glyph,detail)=>{const P="document-row-"+state;const d={[P+"-name"]:{content:name},[P+"-meta"]:{content:meta},[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph}};if(detail)d[P+"-detail"]={content:detail};return ref(l,name,P,d,{width:"fill_container"})};
const section=(main,title,docs,more)=>{const s=fr(main,title,{width:"fill_container",layout:"vertical",gap:S(2)});
const hd=fr(s,"Head",{width:"fill_container",alignItems:"center"});tx(hd,"Title",title,14,"600","foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5});
if(more)tx(hd,"Show all",more,13,"500","primary",{lineHeight:1.5});
const l=fr(s,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const a of docs)doc(l,...a);return s};
// cfg: provider key, meta, actions [[variant,label,icon]], notices, summary (state of Library / Sync summary), syncs.
const detail=(main,cfg)=>{const pr=PROVIDERS[cfg.provider];
const back=fr(main,"Back",{gap:S(1),alignItems:"center"});ic(back,"chevron-left",16,"muted-foreground");tx(back,"Label","Connections",13,"500","muted-foreground",{lineHeight:1.5});
const t=fr(main,"Title",{width:"fill_container",gap:S(4),alignItems:"center"});ref(t,"Mark",pr.mark,{});
const tt=fr(t,"Texts",{width:"fill_container",layout:"vertical",gap:S(0.5)});tx(tt,"Name",pr.name,18,"600","foreground",{lineHeight:1.5});
para(tt,"Meta",cfg.meta||pr.by,13,"muted-foreground");
for(const[v,label,glyph]of cfg.actions||[]){const d={["button-"+v+"-label"]:{content:label}};if(glyph)d["button-"+v+"-leading"]={enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph};ref(t,label,"button-"+v,d)}
for(const n of cfg.notices||[])notice(main,n[0],n[1]);
if(cfg.summary){const P="sync-summary-"+slug(cfg.summary);const d={};for(const[k,v]of Object.entries(cfg.counts||{}))d[P+"-"+k+"-value"]={content:v};ref(main,"Sync summary",P,d,{width:"fill_container"})}
if(cfg.syncs)para(main,"Syncs",cfg.syncs,14,"foreground");
return main};
`;

const NOTION_SYNCS =
  "Syncs 2 pages and 2 databases with everything under them: Roadmap, Specs, Meeting notes and Team handbook.";
const CUT = [
  [
    "cut",
    "All-hands transcripts 2025",
    "Page in Meeting notes",
    "file-text",
    "Over the text limit: only the first 2 MB of text is searchable.",
  ],
  ["cut", "Engineering handbook", "Page in Team handbook", "file-text"],
  ["cut", "API reference", "Page in Specs", "file-text"],
];
// The page lists the first two, so they are one skipped for its type and one for its size (#240).
const SKIPPED = [
  ["skipped", "Office floor plan.png", "File in Roadmap · 3.1 MB", "image", "Images aren't supported."],
  ["skipped", "Market study 2026.pdf", "File in Roadmap · 64 MB", "file-text", "Over 50 MB, the limit for a file."],
  ["skipped", "Q3 board recording.mp4", "File in Meeting notes · 1.2 GB", "video", "Video isn't supported."],
];
const EDIT = ["outline", "Edit selection", "list-checks"];
const notionPage = (cfg, cut = CUT, skipped = SKIPPED, counts = ["3", "12"]) =>
  `const m=detail(page(screen,{page:"connections"}),${JSON.stringify({ provider: "notion", syncs: NOTION_SYNCS, actions: [EDIT], ...cfg })});section(m,"Cut at the text limit · ${counts[0]}",${JSON.stringify(cut)});section(m,"Skipped · ${counts[1]}",${JSON.stringify(skipped.slice(0, 2))},"Show all ${counts[1]}")`;
const RECONNECT_NOTICE =
  "Notion stopped accepting the access of agora-admin@acme.com on Oct 16. What was synced stays searchable, but nothing new syncs until an Owner reconnects.";
const needsReconnecting = (notices) =>
  notionPage({
    summary: "Needs reconnecting",
    actions: [EDIT, ["default", "Reconnect", "refresh-cw"]],
    notices,
  });

const statusScreens = [
  [
    "Library / Connections / Notion · Syncing",
    notionPage({ summary: "Syncing" }, CUT.slice(0, 1), SKIPPED, ["1", "4"]),
  ],
  ["Library / Connections / Notion · Synced", notionPage({ summary: "Synced" })],
  [
    "Library / Connections / Notion · Sync error",
    notionPage({
      summary: "Sync error",
      notices: [
        [
          "error",
          "The last sync failed: Notion didn't answer in time. Agora tries again on its own, and what was synced stays searchable.",
        ],
      ],
    }),
  ],
  ["Library / Connections / Notion · Needs reconnecting", needsReconnecting([["error", RECONNECT_NOTICE]])],
  [
    "Library / Connections / Reconnect Notion",
    connect(needsReconnecting([["error", RECONNECT_NOTICE]]), "Notion", {
      title: "Reconnect Notion",
      description: "Sign in with an account of Acme HQ, the Notion workspace this Connection syncs.",
      notice:
        "agora-admin@acme.com connected it. Signing in with the same account keeps what Notion shares with Agora.",
      next: "An account of another Notion workspace is refused, and the Connection stays as it is.",
    }),
  ],
  [
    "Library / Connections / Reconnect refused",
    needsReconnecting([
      [
        "error",
        "agora-admin@globex.com is in the Notion workspace Globex, not Acme HQ, so the Connection wasn't changed. Reconnect with an account of Acme HQ.",
      ],
    ]),
  ],
];

// Files: the Connection of what Owners upload. Too big or of a type Agora doesn't read is refused before it is sent,
// and the notice names the file; the rest goes through the queue to indexed, cut at the text limit, or failed with why.
const FILES_UI = `
const files=(cfg)=>{const m=detail(page(screen,{page:"connections"}),{provider:"files",meta:cfg.meta,notices:cfg.notices});
ref(m,"Drop zone","drop-zone-"+(cfg.dragging?"dragging":"default"),{},{width:"fill_container"});
if(!cfg.docs.length){para(m,"No files","No files yet. What you upload is indexed for the Collections that include Files.",14,"muted-foreground",{textAlign:"center"});return m}
const l=fr(m,"List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1});
for(const a of cfg.docs)doc(l,...a);return m};
`;
const UP = (when) => `Uploaded by Ana Lima ${when}`;
const UPLOADED = [
  ["queued", "pricing-2026.csv", `220 KB · ${UP("just now")}`, "file-spreadsheet"],
  ["indexed", "sales-playbook.docx", `1.8 MB · ${UP("today")}`, "file-text"],
  ["cut", "support-tickets-2025.txt", `9.6 MB · ${UP("yesterday")}`, "file-text"],
  ["failed", "signed-contract-scan.pdf", `4.2 MB · ${UP("yesterday")}`, "file-text"],
];
const UPLOADING = [["uploading", "q3-board-deck.pptx", `18.4 MB · ${UP("just now")}`, "presentation"], ...UPLOADED];
const FILES_META = "Connected by Ana Lima on Oct 3, 2026 · 18 files";
const filesScreen = (cfg) => `files(${JSON.stringify({ meta: FILES_META, ...cfg })})`;

const filesScreens = [
  [
    "Library / Files / No files",
    filesScreen({ meta: "Upload the documents agents should know. Only Owners upload.", docs: [] }),
  ],
  ["Library / Files / Dragging", filesScreen({ dragging: 1, docs: UPLOADED })],
  ["Library / Files / Uploading", filesScreen({ docs: UPLOADING })],
  ["Library / Files / Uploaded", filesScreen({ docs: UPLOADED })],
  [
    "Library / Files / Over 50 MB",
    filesScreen({
      notices: [["error", "market-study-2026.pdf is 64 MB, so it wasn't uploaded. Files can be up to 50 MB."]],
      docs: UPLOADED,
    }),
  ],
  [
    "Library / Files / Unsupported type",
    filesScreen({
      notices: [
        [
          "error",
          "team-photo.png wasn't uploaded: images aren't supported. Upload PDF, DOCX, PPTX, TXT, MD or CSV files.",
        ],
      ],
      docs: UPLOADED,
    }),
  ],
];

const FILES = {
  connections: {
    prelude: PAGE + CONNECTIONS + CHOOSE + MEMBER,
    screens: [...connectionsScreens, ...memberScreens],
  },
  status: { prelude: PAGE + CONNECTIONS + DETAIL, screens: statusScreens },
  files: { prelude: PAGE + CONNECTIONS + DETAIL + FILES_UI, screens: filesScreens },
};

const slug = (name) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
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
  // A literal, not PENDING: emptying PENDING must fail here too. The founder's approval is pending (#2, review 1 of #263).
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

// The library components this issue added, one PNG each, so they can be reviewed on their own.
const NEW_COMPONENTS = /^Library \//;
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
