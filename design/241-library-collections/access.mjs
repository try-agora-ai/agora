import { PAGE } from "./page.mjs";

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
const PRODUCT_DOCS = { name: "Product docs", meta: "From Notion, Google Drive and Files · 5 items · In 2 Rooms" };
const accessPage = (cfg = {}) =>
  `const m=page(screen);header(m,${JSON.stringify({ ...PRODUCT_DOCS, actions: OWNER_ACTIONS, ...cfg })});tabs(m,[["Access · ${(cfg.people ?? PEOPLE).length}",1],["Content · ${cfg.content ?? 5}",0]]);access(m,${JSON.stringify({ ...PRODUCT_DOCS, people: PEOPLE, ...cfg })})`;
const CONTENT = [
  ["Roadmap", "Notion · Product wiki · Page", "file-text"],
  ["Specs", "Notion · Product wiki · Database", "database"],
  ["Team handbook", "Notion · Page", "file-text"],
  ["Product specs", "Google Drive · Folder", "folder"],
  ["Files", "Everything in this Connection", "files"],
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

const screens = [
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
    `const m=page(screen,{member:1});header(m,${JSON.stringify({ name: "Product docs", meta: "From Notion, Google Drive and Files · 5 items · Access given by Ana Lima on Oct 5, 2026" })});content(m,${JSON.stringify(CONTENT)})`,
  ],
  [
    "Library / Collections / Member view · Direct link",
    `empty(page(screen,{member:1}),"file-question","Page not found","Check the address, or go back to Library.",["outline","Go to Collections"])`,
  ],
];

export const access = { prelude: PAGE + DETAIL, screens };
