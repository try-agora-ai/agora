import { PAGE } from "./page.mjs";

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

const WHOLE = "Whole Connection";
// [state, name, kind, glyph, {open, leaf, depth}]
const TREE_CLOSED = [
  ["unchecked", "Notion", WHOLE, "book-open", {}],
  ["unchecked", "Google Drive", WHOLE, "hard-drive", {}],
  ["unchecked", "Files", WHOLE, "files", {}],
];
const TREE_PICKED = [
  ["mixed", "Notion", WHOLE, "book-open", { open: 1 }],
  ["mixed", "Product wiki", "Page", "file-text", { open: 1, depth: 1 }],
  ["checked", "Roadmap", "Page", "file-text", { depth: 2 }],
  ["checked", "Specs", "Database", "database", { depth: 2, leaf: 1 }],
  ["unchecked", "Design reviews", "Page", "file-text", { depth: 2 }],
  ["checked", "Team handbook", "Page", "file-text", { depth: 1 }],
  ["unchecked", "Meeting notes", "Database", "database", { depth: 1, leaf: 1 }],
  ["mixed", "Google Drive", WHOLE, "hard-drive", { open: 1 }],
  ["checked", "Product specs", "Folder", "folder", { depth: 1 }],
  ["unchecked", "Board", "Folder", "folder", { depth: 1 }],
  ["unchecked", "Marketing", "Shared drive", "hard-drive", { depth: 1 }],
  ["checked", "Files", WHOLE, "files", {}],
];
// [state, name, path, glyph]
const PICKED = [
  ["default", "Roadmap", "Notion · Product wiki · Page", "file-text"],
  ["default", "Specs", "Notion · Product wiki · Database", "database"],
  ["default", "Team handbook", "Notion · Page", "file-text"],
  ["default", "Product specs", "Google Drive · Folder", "folder"],
  ["default", "Files", "Everything in this Connection", "files"],
];
const NAME_EMPTY = ["", "focused", "Shown in Library and in the Rooms it is linked to."];
const NAME = ["Product docs", "default", "Shown in Library and in the Rooms it is linked to."];
const editorScreen = (cfg) =>
  `editor(${JSON.stringify({ title: "New collection", primary: "Create collection", name: NAME, tree: TREE_PICKED, items: PICKED, ...cfg })})`;

const screens = [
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
      items: [...PICKED, ["missing", "Pricing 2025", "Notion · Product wiki · Page", "file-text"]],
    }),
  ],
];

export const editor = { prelude: PAGE + EDITOR, screens };
