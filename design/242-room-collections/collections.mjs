import { ROOM } from "./room.mjs";

// The Collections of a Room: the panel an admin and a member see, adding the Collections the admin has access to,
// removing one, and the line everyone sees in the conversation (#248).
const DIALOGS = `
// options: [state, name, meta]; none: the admin has access to no Collection.
const add=cfg=>{const P="dialog-form-medium-default";
const d={[P+"-title"]:{content:"Add Collections to launch-plan"},[P+"-description"]:{content:cfg.description},[P+"-primary/button-default-label"]:{content:cfg.primary}};
if(cfg.none)Object.assign(d,{[P+"-primary"]:{enabled:false},[P+"-cancel/button-outline-label"]:{content:"Close"}});
scrim(screen);const dlg=dialog(screen,P,d,560,cfg.y);
const empty=[OF("Empty",{width:"fill_container",layout:"vertical",gap:S(3),padding:[S(6),0],alignItems:"center"},[
OF("Icon",{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")},[OI("layers",20,"muted-foreground")]),
OT("Title","You don't have access to any Collection",14,"600","foreground"),
OT("Body","Ask an Owner to give you access in Library → Collections.",13,"400","muted-foreground",{lineHeight:20/13})])];
const options=(cfg.options||[]).map(([state,name,meta])=>{const O="collection-option-"+state;return OR(name,O,{[O+"-name"]:{content:name},[O+"-meta"]:{content:meta}},{width:"fill_container"})});
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(1)},cfg.none?empty:options))};
const remove=cfg=>{const P="dialog-alert-small-default";
scrim(screen);dialog(screen,P,{[P+"-title"]:{content:cfg.title},[P+"-description"]:{content:cfg.description},[P+"-primary/button-destructive-label"]:{content:"Remove"}},440,330)};
`;

const PRODUCT_DOCS = ["Product docs", "Notion, Google Drive and Files · Added by Carla Dias"];
const SALES_PLAYBOOK = ["Sales playbook", "Google Drive and Files · Added by Carla Dias"];
// The conversation once Carla added Sales playbook and removed Onboarding; Product docs was added before.
const LOG = [
  ["message", "bruno", "The pricing notes are in Sales playbook now. Can Atlas use them for the review?"],
  ["line", "collection-added", "Carla Dias added the Collection Sales playbook"],
  ["message", "carla", "Added it. Onboarding was out of date, so I took it out."],
  ["line", "collection-removed", "Carla Dias removed the Collection Onboarding"],
  ["message", "diego", "Thanks. I'll ask Atlas for the pricing summary after lunch."],
];
const BEFORE = [
  ["message", "bruno", "The pricing notes are in Sales playbook now. Can Atlas use them for the review?"],
  ["message", "carla", "Sure, I'll add it to the Room."],
];
const room = (cfg) =>
  `room(screen,${JSON.stringify({ me: "carla", admin: true, log: LOG, panel: [PRODUCT_DOCS, SALES_PLAYBOOK], ...cfg })})`;

const screens = [
  ["Room / Collections / Admin view", room()],
  ["Room / Collections / No collections", room({ log: BEFORE, panel: [] })],
  [
    "Room / Collections / Add",
    `${room({ log: BEFORE, panel: [PRODUCT_DOCS] })};add(${JSON.stringify({
      description:
        "Agents in launch-plan will search what you add. Everyone in the Room reads their answers, even people without access to the Collection.",
      primary: "Add 1 Collection",
      y: 250,
      options: [
        ["unchecked", "Onboarding", "From Notion · 2 pages"],
        ["linked", "Product docs", "From Notion, Google Drive and Files · 5 items"],
        ["checked", "Sales playbook", "From Google Drive and Files · 3 items"],
      ],
    })})`,
  ],
  [
    "Room / Collections / Add · No access",
    `${room({ log: BEFORE, panel: [] })};add(${JSON.stringify({
      description: "You can add the Collections an Owner gave you access to.",
      primary: "Add Collections",
      none: true,
      y: 280,
    })})`,
  ],
  [
    "Room / Collections / Remove",
    `${room()};remove(${JSON.stringify({
      title: "Remove Sales playbook?",
      description:
        "Agents in launch-plan stop searching it. Answers already in the conversation keep their citations, and the Collection stays in the Library.",
    })})`,
  ],
  ["Room / Collections / Added and removed", room({ panel: null })],
  ["Room / Collections / Member view", room({ me: "diego", admin: false })],
  ["Room / Collections / Member view · None", room({ me: "diego", admin: false, log: BEFORE, panel: [] })],
];

export const collections = { prelude: ROOM + DIALOGS, screens };
