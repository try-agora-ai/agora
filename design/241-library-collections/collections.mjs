import { PAGE } from "./page.mjs";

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
  ["Product docs", "From Notion, Google Drive and Files · 5 items", "4 people have access", "In 2 Rooms"],
  ["Sales playbook", "From Google Drive and Files · 3 items", "2 people have access", "In 1 Room"],
  ["Onboarding", "From Notion · 2 pages", "12 people have access", "In 3 Rooms"],
  ["Board materials", "From Google Drive · 1 folder", "Only Owners have access", null],
];
const MEMBER_ITEMS = [
  ["Product docs", "From Notion, Google Drive and Files · 5 items", "Access given by Ana Lima on Oct 5, 2026"],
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

const screens = [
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

export const collections = { prelude: PAGE + LIST + REMOVE, screens };
