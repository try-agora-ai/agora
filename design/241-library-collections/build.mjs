// #241: draws Library → Collections (the list an Owner and a member see, creating and editing a Collection with the
// tree of the Connections, giving and removing access person by person, and removing a Collection) with the pen.dev
// headless editor (`pen interactive -o`), only with agora.lib.pen instances and `$agora:` variables
// (docs/research/pen-dev.md). Every screen is a proposal: its name ends in "pending founder approval" (#2).
// Usage: node design/241-library-collections/build.mjs [collections|editor|access|components]...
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
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,"-");
`;

// The Library page as #240 draws it, with Collections in the pages of Library, as #240 foresaw: Agents, Collections
// and Connections for an Owner; Agents and Collections for a member, who has no Manage nor Connections.
const PAGE = `
const SB="app-sidebar-library-some";
const nav=(name,glyph,on)=>{const P="nav-item-"+(on?"active":"default");return OR("Item / "+name,P,{[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph},[P+"-label"]:{content:name}},{width:"fill_container"})};
// cfg: member (a member of the workspace), page ("collections" by default).
const page=(p,cfg)=>{cfg=cfg||{};const on=cfg.page||"collections";
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
const d=cfg.member?{[SB+"-area-manage"]:{enabled:false},[SB+"-profile/profile-button-default-avatar/avatar-person-initials"]:{content:"BC"},[SB+"-profile/profile-button-default-name"]:{content:"Bruno Costa"}}:{};
const sb=ref(pg,"Sidebar",SB,d,{height:"fill_container"});
const pages=[nav("Agents","bot",on==="agents"),nav("Collections","layers",on==="collections")];
if(!cfg.member)pages.push(nav("Connections","plug",on==="connections"));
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
const button=(p,v,label,glyph)=>{const d={["button-"+v+"-label"]:{content:label}};if(glyph)d["button-"+v+"-leading"]={enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph};return ref(p,label,"button-"+v,d)};
const box=(p,name,o)=>fr(p,name,{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1,...o});
const empty=(p,icon,title,body,action,o)=>{const c=fr(p,"Empty",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
const t=fr(c,"Texts",{width:(o&&o.textWidth)||400,layout:"vertical",gap:S(3),alignItems:"center"});
tx(t,"Title",title,16,"600","foreground");para(t,"Body",body,14,"muted-foreground",{textAlign:"center"});
if(action)button(c,action[0],action[1],action[2]);return c};
const back=(main,label)=>{const b=fr(main,"Back",{gap:S(1),alignItems:"center"});ic(b,"chevron-left",16,"muted-foreground");tx(b,"Label",label,13,"500","muted-foreground",{lineHeight:1.5})};
`;

// The list: an Owner sees every Collection of the workspace and creates them; a member sees the ones given to them.
const LIST = `
// items: [name, meta, access, rooms (null for none)].
const collections=(main,cfg)=>{const V=cfg.member?"member":"owner",P="collection-row-"+V;
const h=fr(main,"Header",{width:"fill_container",gap:S(4),alignItems:"center"});
const t=fr(h,"Texts",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(t,"Title","Collections",18,"600","foreground",{lineHeight:1.5});
para(t,"Description",cfg.member?"The Collections an Owner gave you access to. Link them to the Rooms you admin, so agents there can search them.":"Pick what agents can search from your Connections, give people access, and link it to Rooms.",14,"muted-foreground");
if(!cfg.member&&cfg.items.length)button(h,"default","New collection","plus");
if(!cfg.items.length)return empty(main,"layers",cfg.empty[0],cfg.empty[1],cfg.empty[2]);
const l=box(main,"List");
for(const[name,meta,access,rooms]of cfg.items){const d={[P+"-name"]:{content:name},[P+"-meta"]:{content:meta},[P+"-access-text"]:{content:access}};
if(!cfg.member)d[P+"-rooms-text"]=rooms?{content:rooms}:{content:"Not in any Room"};
ref(l,name,P,d,{width:"fill_container"})}
return l};
`;

const OWNER_ITEMS = [
  ["Product docs", "From Notion and Google Drive · 5 items", "4 people have access", "In 2 Rooms"],
  ["Sales playbook", "From Google Drive and Files · 3 items", "2 people have access", "In 1 Room"],
  ["Onboarding", "From Notion · 2 pages", "12 people have access", "In 3 Rooms"],
  ["Board materials", "From Google Drive · 1 folder", "Only Owners have access", null],
];
const MEMBER_ITEMS = [
  ["Product docs", "From Notion and Google Drive · 5 items", "Access given by Ana Lima on Oct 5, 2026"],
  ["Onboarding", "From Notion · 2 pages", "Access given by Carla Dias on Sep 28, 2026"],
];
const list = (cfg) => `collections(page(screen,${JSON.stringify({ member: cfg.member })}),${JSON.stringify(cfg)})`;

// Removing: Overlay / Dialog, Kind=Alert. A Collection still in a Room is refused, and the dialog names the Rooms it
// is in, so the Owner knows where to take it out first (#241).
const REMOVE = `
const remove=(cfg)=>{const P="dialog-alert-small-"+(cfg.refused?"submit-error":"default");
const d={[P+"-title"]:{content:cfg.title},[P+"-description"]:{content:cfg.description},[P+"-primary/button-destructive-label"]:{content:"Remove collection"}};
if(cfg.refused){Object.assign(d,{[P+"-note"]:{content:cfg.refused},[P+"-primary"]:{enabled:false},[P+"-cancel/button-outline-label"]:{content:"Close"},[P+"-body"]:{enabled:true}})}
scrim(screen);const dlg=dialog(screen,P,d,440,cfg.refused?220:300);
if(cfg.rooms)Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1},cfg.rooms.map(([n,a])=>OF(n,{width:"fill_container",height:40,gap:S(2),padding:[0,S(3)],alignItems:"center"},[OI("hash",16,"muted-foreground"),OT("Name",n,14,"500","foreground",{textGrowth:"fixed-width",width:"fill_container"}),OT("Admin",a,12,"400","muted-foreground")]))))};
`;

const collectionsScreens = [
  ["Library / Collections / Owner view", list({ items: OWNER_ITEMS })],
  [
    "Library / Collections / No collections",
    list({
      items: [],
      empty: [
        "No collections yet",
        "A Collection picks pages, folders and files from your Connections. Give people access, and they can link it to their Rooms.",
        ["default", "New collection", "plus"],
      ],
    }),
  ],
  ["Library / Collections / Member view", list({ member: 1, items: MEMBER_ITEMS })],
  [
    "Library / Collections / Member view · None shared",
    list({
      member: 1,
      items: [],
      empty: ["No collections shared with you", "When an Owner gives you access to a Collection, it shows here."],
    }),
  ],
  [
    "Library / Collections / Remove",
    `${list({ items: OWNER_ITEMS })};remove(${JSON.stringify({
      title: "Remove Board materials?",
      description:
        "Nobody can use it anymore, and its access list is cleared. What it picked stays in the Connections. This can't be undone.",
    })})`,
  ],
  [
    "Library / Collections / Remove refused",
    `${list({ items: OWNER_ITEMS })};remove(${JSON.stringify({
      title: "Remove Product docs?",
      description: "Nobody can use it anymore, and its access list is cleared. This can't be undone.",
      refused: "Product docs is in 2 Rooms, so it wasn't removed. Take it out of these Rooms first, then try again.",
      rooms: [
        ["Weekly sync", "Admin: Carla Dias"],
        ["Launch plan", "Admin: Bruno Costa"],
      ],
    })})`,
  ],
];

// Creating and editing: the name, the tree of every Connection of the workspace (a whole Connection, and in it pages
// and databases of Notion, folders and shared drives of Google Drive, uploaded files) and what is selected. Picking
// something picks everything under it, also what is added there later: the selection is never frozen (#2).
const EDITOR = `
// Library / Sync option from #240; depth 0 is a whole Connection.
const option=(state,name,kind,glyph,o)=>{o=o||{};const P="sync-option-"+state;
const d={[P+"-name"]:{content:name},[P+"-kind"]:{content:kind},[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph}};
if(o.open)d[P+"-chevron"]={icon:"chevron-down",name:"Icon / Lucide / chevron-down"};
if(o.leaf)d[P+"-chevron"]={opacity:0};
if(!o.depth)d[P+"-name"].fontWeight="600";
return OR(name,P,d,{width:"fill_container",...(o.depth?{padding:[0,S(2),0,S(o.depth===1?6:10)]}:{})})};
const item=(state,name,path,glyph)=>{const P="selected-item-"+state;return OR(name,P,{[P+"-name"]:{content:name},[P+"-path"]:{content:path},[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph}},{width:"fill_container"})};
// cfg: title, name ([value, state, message]), notices, tree (options), items ([state,name,path,glyph]), none, primary.
const editor=(cfg)=>{const main=page(screen);back(main,"Collections");
const h=fr(main,"Header",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(h,"Title",cfg.title,18,"600","foreground",{lineHeight:1.5});
para(h,"Description","Agora searches what you pick and everything under it, also what is added there later.",14,"muted-foreground");
const[value,state,message]=cfg.name,F="form-field-"+state;
ref(main,"Name",F,{[F+"-label"]:{content:"Name"},[F+"-value"]:{content:value||"Product docs",fill:C(value?"foreground":"muted-foreground")},[F+"-message"]:{content:message}},{width:480});
for(const n of cfg.notices||[])notice(main,n[0],n[1]);
const body=fr(main,"Content",{width:"fill_container",height:"fill_container",gap:S(5)});
const left=fr(body,"Choose",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(2)});
tx(left,"Title","Content",14,"600","foreground",{lineHeight:1.5});
const tree=box(left,"Tree",{height:"fill_container"});
if(cfg.none)empty(tree,"plug","No connections yet","Connect Notion or Google Drive, or upload files, in Connections. Then pick here what this Collection includes.",["outline","Go to Connections","plug"]);
else for(const a of cfg.tree)Insert(tree,option(...a));
const right=fr(body,"Selected",{width:400,height:"fill_container",layout:"vertical",gap:S(2)});
tx(right,"Title","Selected · "+cfg.items.length,14,"600","foreground",{lineHeight:1.5});
if(cfg.items.length){const l=box(right,"List");for(const a of cfg.items)Insert(l,item(...a))}
else{const l=box(right,"List",{height:"fill_container"});empty(l,"list-checks","Nothing selected","Pick a whole Connection, or pages, folders and files in it.",null,{textWidth:320})}
const f=fr(main,"Footer",{width:"fill_container",gap:S(2),justifyContent:"end",alignItems:"center"});
button(f,"outline","Cancel");button(f,"default",cfg.primary);
};
`;

const NOTION = "Whole Connection";
// [state, name, kind, glyph, {open, leaf, depth}]
const TREE_CLOSED = [
  ["unchecked", "Notion", NOTION, "book-open", {}],
  ["unchecked", "Google Drive", NOTION, "hard-drive", {}],
  ["unchecked", "Files", NOTION, "files", {}],
];
const TREE_PICKED = [
  ["mixed", "Notion", NOTION, "book-open", { open: 1 }],
  ["mixed", "Product wiki", "Page", "file-text", { open: 1, depth: 1 }],
  ["checked", "Roadmap", "Page", "file-text", { depth: 2 }],
  ["checked", "Specs", "Database", "database", { depth: 2, leaf: 1 }],
  ["unchecked", "Design reviews", "Page", "file-text", { depth: 2 }],
  ["checked", "Team handbook", "Page", "file-text", { depth: 1 }],
  ["unchecked", "Meeting notes", "Database", "database", { depth: 1, leaf: 1 }],
  ["checked", "Google Drive", NOTION, "hard-drive", {}],
  ["mixed", "Files", NOTION, "files", { open: 1 }],
  ["checked", "sales-playbook.docx", "File", "file-text", { depth: 1, leaf: 1 }],
  ["unchecked", "pricing-2026.csv", "File", "file-spreadsheet", { depth: 1, leaf: 1 }],
];
// [state, name, path, glyph]
const PICKED = [
  ["default", "Roadmap", "Notion · Product wiki · Page", "file-text"],
  ["default", "Specs", "Notion · Product wiki · Database", "database"],
  ["default", "Team handbook", "Notion · Page", "file-text"],
  ["default", "Google Drive", "Everything in this Connection", "hard-drive"],
  ["default", "sales-playbook.docx", "Files", "file-text"],
];
const NAME_EMPTY = ["", "focused", "Shown in Library and in the Rooms it is linked to."];
const NAME = ["Product docs", "default", "Shown in Library and in the Rooms it is linked to."];
const editorScreen = (cfg) =>
  `editor(${JSON.stringify({ title: "New collection", primary: "Create collection", name: NAME, tree: TREE_PICKED, items: PICKED, ...cfg })})`;

const editorScreens = [
  ["Library / Collections / New collection", editorScreen({ name: NAME_EMPTY, tree: TREE_CLOSED, items: [] })],
  ["Library / Collections / New collection · Picking", editorScreen({})],
  [
    "Library / Collections / New collection · Name missing",
    editorScreen({ name: ["", "error", "Enter a name for the Collection."] }),
  ],
  [
    "Library / Collections / New collection · No connections",
    editorScreen({ name: NAME_EMPTY, none: 1, tree: [], items: [] }),
  ],
  [
    "Library / Collections / Edit collection · Deleted at the source",
    editorScreen({
      title: "Edit Product docs",
      primary: "Save changes",
      notices: [
        [
          "error",
          "Pricing 2025 was deleted in Notion, so agents no longer find it. Remove it from the Collection, or pick what replaced it.",
        ],
      ],
      items: [...PICKED.slice(0, 4), ["missing", "Pricing 2025", "Notion · Product wiki · Page", "file-text"]],
    }),
  ],
];

// The page of a Collection: what it picks and who has access. Access is given person by person, to people who
// joined the workspace (#2); Owners always have access, so the list shows them without Remove.
const DETAIL = `
const header=(main,cfg)=>{back(main,"Collections");
const t=fr(main,"Title",{width:"fill_container",gap:S(4),alignItems:"center"});
const b=fr(t,"Icon",{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("md"),fill:C("muted")});ic(b,"layers",20,"muted-foreground");
const tt=fr(t,"Texts",{width:"fill_container",layout:"vertical",gap:S(0.5)});tx(tt,"Name",cfg.name,18,"600","foreground",{lineHeight:1.5});
para(tt,"Meta",cfg.meta,13,"muted-foreground");
for(const a of cfg.actions||[])button(t,...a);return t};
const tabs=(main,items)=>{const l=fr(main,"Tabs",{gap:0,padding:S(1),cornerRadius:R("lg"),fill:C("muted")});
for(const[label,on]of items){const P="tab-"+(on?"active":"default");ref(l,label,P,{[P+"-label"]:{content:label}})}};
const access=(main,cfg)=>{const s=fr(main,"Access",{width:"fill_container",layout:"vertical",gap:S(3)});
const hd=fr(s,"Head",{width:"fill_container",gap:S(4),alignItems:"center"});
para(hd,"About","People with access can use "+cfg.name+" and link it to the Rooms they admin. Owners always have access.",14,"muted-foreground");
button(hd,"default","Give access","user-plus");
const l=box(s,"List");
for(const[kind,ini,name,email,detail]of cfg.people){const P="access-row-"+kind;const d={[P+"-avatar-initials"]:{content:ini},[P+"-name"]:{content:name},[P+"-meta"]:{content:email}};if(detail)d[P+"-detail"]={content:detail};ref(l,name,P,d,{width:"fill_container"})}
if(cfg.none)para(s,"Nobody else","Only Owners have access to "+cfg.name+". Give access to people of the workspace so they can use it in their Rooms.",14,"muted-foreground",{textAlign:"center"});
return s};
const content=(main,items)=>{const l=box(main,"Content");for(const[name,path,glyph]of items){const P="selected-item-default";ref(l,name,P,{[P+"-name"]:{content:name},[P+"-path"]:{content:path},[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph},[P+"-remove"]:{enabled:false}},{width:"fill_container"})}return l};
// The people of the workspace in Give access; Has access is already in the list.
const person=(state,ini,name,email)=>{const P="person-option-"+slug(state);return OR(name,P,{[P+"-avatar-initials"]:{content:ini},[P+"-name"]:{content:name},[P+"-meta"]:{content:email}},{width:"fill_container"})};
`;

const OWNERS = [
  ["owner", "AL", "Ana Lima", "ana@acme.com"],
  ["owner", "CD", "Carla Dias", "carla@acme.com"],
];
const PEOPLE = [
  ...OWNERS,
  ["person", "BC", "Bruno Costa", "bruno@acme.com", "Given by Ana Lima on Oct 5, 2026"],
  ["person", "DA", "Diego Alves", "diego@acme.com", "Given by Ana Lima on Oct 5, 2026"],
  ["person", "ER", "Elisa Rocha", "elisa@acme.com", "Given by Carla Dias on Oct 12, 2026"],
  ["person", "FN", "Felipe Nunes", "felipe@acme.com", "Given by Carla Dias on Oct 12, 2026"],
];
const OWNER_ACTIONS = [
  ["outline", "Edit", "pencil"],
  ["outline", "Remove", "trash-2"],
];
const PRODUCT_DOCS = { name: "Product docs", meta: "From Notion and Google Drive · 5 items · In 2 Rooms" };
const accessPage = (cfg = {}) =>
  `const m=page(screen);header(m,${JSON.stringify({ ...PRODUCT_DOCS, actions: OWNER_ACTIONS, ...cfg })});tabs(m,[["Access · ${(cfg.people ?? PEOPLE).length}",1],["Content · ${cfg.content ?? 5}",0]]);access(m,${JSON.stringify({ ...PRODUCT_DOCS, people: PEOPLE, ...cfg })})`;
const CONTENT = [
  ["Roadmap", "Notion · Product wiki · Page", "file-text"],
  ["Specs", "Notion · Product wiki · Database", "database"],
  ["Team handbook", "Notion · Page", "file-text"],
  ["Google Drive", "Everything in this Connection", "hard-drive"],
  ["sales-playbook.docx", "Files", "file-text"],
];

const giveAccess = (behind) => {
  const P = "dialog-form-medium-default";
  const d = {
    [`${P}-title`]: { content: "Give access to Product docs" },
    [`${P}-description`]: {
      content: "Pick people of the workspace. They can use Product docs and link it to the Rooms they admin.",
    },
    [`${P}-primary/button-default-label`]: { content: "Give access" },
  };
  const people = [
    ["has access", "BC", "Bruno Costa", "bruno@acme.com"],
    ["has access", "DA", "Diego Alves", "diego@acme.com"],
    ["has access", "ER", "Elisa Rocha", "elisa@acme.com"],
    ["has access", "FN", "Felipe Nunes", "felipe@acme.com"],
    ["checked", "GM", "Gabriela Melo", "gabriela@acme.com"],
    ["checked", "HP", "Hugo Pires", "hugo@acme.com"],
    ["unchecked", "IS", "Isabel Santos", "isabel@acme.com"],
  ];
  return `${behind};scrim(screen);const dlg=dialog(screen,${JSON.stringify(P)},${JSON.stringify(d)},560,120);Replace(dlg+"/"+A+${JSON.stringify(`${P}-body`)},OF("Body",{width:"fill_container",layout:"vertical",gap:S(3)},[OF("People",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1},${JSON.stringify(people)}.map(a=>person(...a))),OT("Selected","2 selected. Owners always have access, so they aren't listed, and neither are pending invites.",13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]))`;
};

const removeAccess = (behind) => {
  const P = "dialog-alert-small-default";
  const d = {
    [`${P}-title`]: { content: "Remove Bruno Costa's access?" },
    [`${P}-description`]: {
      content: "Bruno Costa can't use Product docs or link it to Rooms anymore. You can give access again later.",
    },
    [`${P}-primary/button-destructive-label`]: { content: "Remove access" },
  };
  return `${behind};scrim(screen);dialog(screen,${JSON.stringify(P)},${JSON.stringify(d)},440,300)`;
};

const accessScreens = [
  ["Library / Collections / Product docs · Access", accessPage()],
  ["Library / Collections / Give access", giveAccess(accessPage())],
  ["Library / Collections / Remove access", removeAccess(accessPage())],
  [
    "Library / Collections / Board materials · Only Owners",
    accessPage({
      name: "Board materials",
      meta: "From Google Drive · 1 folder · Not in any Room",
      people: OWNERS,
      content: 1,
      none: 1,
    }),
  ],
  [
    "Library / Collections / Member view · Product docs",
    `const m=page(screen,{member:1});header(m,${JSON.stringify({ name: "Product docs", meta: "From Notion and Google Drive · 5 items · Access given by Ana Lima on Oct 5, 2026" })});content(m,${JSON.stringify(CONTENT)})`,
  ],
  [
    "Library / Collections / Member view · Direct link",
    `empty(page(screen,{member:1}),"file-question","Page not found","Check the address, or go back to Library.",["outline","Go to Collections"])`,
  ],
];

const FILES = {
  collections: { prelude: PAGE + LIST + REMOVE, screens: collectionsScreens },
  editor: { prelude: PAGE + EDITOR, screens: editorScreens },
  access: { prelude: PAGE + DETAIL, screens: accessScreens },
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
const NEW_COMPONENTS = /^Collections \//;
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
