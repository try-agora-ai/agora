import { ROOM } from "./room.mjs";

// The Collections of a Room after #3: the panel and the dialog of design/242-room-collections say that only who has
// access to every Collection of the Room can be in it, instead of the leak accepted until then (D14), and adding a
// Collection some members can't read is refused with who they are (E3: members_without_access).
const DIALOGS = `
const add=cfg=>{const P="dialog-form-medium-default";
scrim(screen);const dlg=dialog(screen,P,{[P+"-title"]:{content:"Add Collections to launch-plan"},[P+"-description"]:{content:"Agents in launch-plan will search what you add. Everyone in the Room needs access to it."},[P+"-primary/button-default-label"]:{content:"Add 1 Collection"}},560,cfg.y);
const options=cfg.options.map(([state,name,meta])=>{const O="collection-option-"+state;return OR(name,O,{[O+"-name"]:{content:name},[O+"-meta"]:{content:meta}},{width:"fill_container"})});
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(1)},options))};
// people: the first five members without access, by name; more: how many others. No Add: there is nothing to retry
// until an Owner gives them access or they leave the Room.
const refused=cfg=>{const P="dialog-form-medium-default";
scrim(screen);const dlg=dialog(screen,P,{[P+"-title"]:{content:"Can't add "+cfg.collection},[P+"-description"]:{content:cfg.description},[P+"-primary"]:{enabled:false},[P+"-cancel/button-outline-label"]:{content:"Close"}},560,cfg.y);
const person=key=>{const[n,ini]=PEOPLE[key];return OF(n,{width:"fill_container",gap:S(3),padding:[S(1.5),S(2)],alignItems:"center"},[OR("Avatar","avatar-person",{"avatar-person-initials":{content:ini}}),OT("Name",n,14,"500","foreground",{lineHeight:1.5})])};
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(3)},[
OF("Without access",{width:"fill_container",layout:"vertical",gap:S(0.5)},[...cfg.people.map(person),
OF("More",{width:"fill_container",padding:[S(1.5),S(2)]},[OT("Count","+"+cfg.more+" more",13,"400","muted-foreground",{lineHeight:20/13})])]),
OT("Next",cfg.next,13,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})]))};
`;

const PRODUCT_DOCS = ["Product docs", "Notion, Google Drive and Files · Added by Carla Dias"];
const room = (cfg) =>
  JSON.stringify({
    me: "carla",
    rooms: [
      ["general", false],
      ["launch-plan", false],
      ["research", false],
    ],
    room: "launch-plan",
    admin: true,
    log: [
      ["message", "bruno", "The pricing notes are in Sales playbook now. Can Atlas use them for the review?"],
      ["message", "carla", "Let me check who in here can read it."],
    ],
    panel: { collections: [PRODUCT_DOCS] },
    ...cfg,
  });

const screens = [
  ["Room / Collections / Admin view", `room(screen,${room()})`],
  [
    "Room / Collections / Member view",
    `room(screen,${room({ me: "diego", admin: false, panel: { collections: [PRODUCT_DOCS] } })})`,
  ],
  [
    "Room / Collections / Add",
    `room(screen,${room()});add(${JSON.stringify({
      y: 250,
      options: [
        ["unchecked", "Onboarding", "From Notion · 2 pages"],
        ["linked", "Product docs", "From Notion, Google Drive and Files · 5 items"],
        ["checked", "Sales playbook", "From Google Drive and Files · 3 items"],
      ],
    })})`,
  ],
  [
    "Room / Collections / Add refused",
    `room(screen,${room()});refused(${JSON.stringify({
      y: 150,
      collection: "Sales playbook",
      description:
        "Everyone in launch-plan needs access to a Collection before agents here can search it. 7 members don't have access to Sales playbook.",
      people: ["bruno", "elisa", "fabio", "gabi", "hugo"],
      more: 2,
      next: "Ask an Owner to give them access in Library → Collections, then add Sales playbook again.",
    })})`,
  ],
];

export const collections = { prelude: ROOM + DIALOGS, screens };
