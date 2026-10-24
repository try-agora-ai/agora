import { ROOM } from "./room.mjs";

// Add people, as in apps/web/src/components/agora/add-people-dialog.tsx, with the rule of #3 (P1): only who has access
// to every Collection of the Room can join it. Who lacks one is listed, dimmed, with what they lack and Request access,
// which emails the Owners (P6); the race where someone loses access after being chosen fails like any request.
const DIALOG = `
// cfg: state (default | submit-error), primary, note, notice, rows: [state, key, missing].
const addPeople=cfg=>{const P="dialog-form-medium-"+cfg.state;
const d={[P+"-title"]:{content:"Add people"},[P+"-description"]:{content:"Add members to launch-plan."},[P+"-primary/button-default-label"]:{content:cfg.primary}};
if(cfg.disabled)d[P+"-primary"]={opacity:0.5};
if(cfg.note)d[P+"-note"]={content:cfg.note};
scrim(screen);const dlg=dialog(screen,P,d,560,cfg.y);
const F="form-field-default";
const rows=cfg.rows.map(([state,key,missing])=>{const O="candidate-row-"+state;const[n,ini,email]=PEOPLE[key];
const o={[O+"-name"]:{content:n},[O+"-email"]:{content:email},[O+"-avatar/avatar-person-initials"]:{content:ini}};
if(missing)o[O+"-missing-text"]={content:missing};
return OR(n,O,o,{width:"fill_container"})});
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[
OR("Search",F,{[F+"-label"]:{content:"Search"},[F+"-value"]:{content:"Search people by name or email"},[F+"-message"]:{content:"Only admins can add members. Everyone added sees the whole conversation."}},{width:"fill_container"}),
...(cfg.notice?[OR("Notice","notice-info",{"notice-info-text":{content:cfg.notice}},{width:"fill_container"})]:[]),
OF("People",{width:"fill_container",layout:"vertical",gap:S(1)},[
OT("Label","PEOPLE IN ACME WORKSPACE",12,"500","muted-foreground",{lineHeight:1.5}),
OT("Requirement","launch-plan uses Product docs and Sales playbook. Only people with access to both can join.",12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5}),
...rows])]))};
`;

const room = JSON.stringify({
  me: "carla",
  rooms: [
    ["general", false],
    ["launch-plan", false],
    ["research", false],
  ],
  room: "launch-plan",
  admin: true,
  log: [
    ["message", "ana", "The launch review is on Thursday. Who else should be in here?"],
    ["message", "carla", "I'll add Diego and Bruno, they own the pricing part."],
  ],
  panel: {
    members: [
      ["carla", "Admin", { menu: 1 }],
      ["ana", "Member", { menu: 1 }],
    ],
  },
});
const BRUNO = "No access to Sales playbook";
const HUGO = "No access to Product docs and Sales playbook";

const screens = [
  [
    "Room / Add people / Missing access",
    `room(screen,${room});addPeople(${JSON.stringify({
      state: "default",
      primary: "Add 1 member",
      y: 110,
      rows: [
        ["checked", "diego"],
        ["unchecked", "elisa"],
        ["missing-access", "bruno", BRUNO],
        ["missing-access", "hugo", HUGO],
      ],
    })})`,
  ],
  [
    "Room / Add people / Access requested",
    `room(screen,${room});addPeople(${JSON.stringify({
      state: "default",
      primary: "Add 1 member",
      y: 80,
      notice: "We emailed the Owners. Bruno Lima can join once they have access to Sales playbook.",
      rows: [
        ["checked", "diego"],
        ["unchecked", "elisa"],
        ["requested", "bruno", BRUNO],
        ["missing-access", "hugo", HUGO],
      ],
    })})`,
  ],
  [
    "Room / Add people / Refused after choosing",
    `room(screen,${room});addPeople(${JSON.stringify({
      state: "submit-error",
      primary: "Add members",
      disabled: true,
      note: "Elisa Prado lost access to Sales playbook, so they weren't added.",
      y: 90,
      rows: [
        ["unchecked", "diego"],
        ["missing-access", "elisa", BRUNO],
        ["missing-access", "bruno", BRUNO],
        ["missing-access", "hugo", HUGO],
      ],
    })})`,
  ],
];

export const access = { prelude: ROOM + DIALOG, screens };
