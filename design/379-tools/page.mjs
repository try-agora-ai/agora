import { OPERATIONS } from "./add.mjs";
import { LIST_PRELUDE } from "./tools.mjs";

// The page of one Tool, opened by Manage: who connected it and with which account, the address, the token only as
// "saved" (never its value), the audience, and the operations with "Update list". Replacing the token and removing
// the Tool start here.
const DETAIL = `
const fact=(label,children)=>OF(label,{width:"fill_container",gap:S(6),alignItems:"center"},[OT("Label",label,14,"400","muted-foreground",{textGrowth:"fixed-width",width:120}),...children]);
// cfg: reconnect (the token was refused), notices, token (what the Token row says), ops, count, read, updated.
const toolPage=(main,cfg)=>{
back(main,"Tools");
const t=fr(main,"Title",{width:"fill_container",gap:S(4),alignItems:"center"});ref(t,"Mark","provider-mark-linear",{});
const tt=fr(t,"Texts",{width:"fill_container",layout:"vertical",gap:S(0.5)});
const nm=fr(tt,"Name",{gap:S(2),alignItems:"center"});tx(nm,"Text","Linear",18,"600","foreground",{lineHeight:1.5});
const B=cfg.reconnect?"badge-destructive":"badge-secondary";
ref(nm,"State",B,{[B+"-label"]:{content:cfg.reconnect?"Needs reconnecting":"Active"},...(cfg.reconnect?{[B+"-icon"]:{enabled:true,icon:"unplug",name:"Icon / Lucide / unplug"}}:{})});
para(tt,"Meta","Connected by Ana Lima on Oct 25, 2026 · agora-bot@acme.com",13,"muted-foreground");
button(t,cfg.reconnect?"default":"outline","Replace token","key-round");button(t,"outline","Remove tool","trash-2");
for(const n of cfg.notices||[])notice(main,n[0],n[1]);
const P="select-default";
const f=box(main,"Settings",{padding:[S(4),S(5)],gap:S(3)});
Insert(f,fact("Address",[OT("Value","https://mcp.linear.app/mcp",14,"400","foreground")]));
Insert(f,fact("Token",[OI(cfg.reconnect?"circle-alert":"lock",16,cfg.reconnect?"destructive":"muted-foreground"),OT("Value",cfg.token,14,"400",cfg.reconnect?"destructive":"foreground")]));
Insert(f,fact("Audience",[OR("Audience select",P,{[P+"-label"]:{content:"Product docs"}},{width:240}),OT("Hint","Agents can use Linear only in the Rooms that have Product docs.",13,"400","muted-foreground")]));
const s=fr(main,"Operations",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(2)});
const hd=fr(s,"Head",{width:"fill_container",gap:S(3),alignItems:"center"});
const ht=fr(hd,"Texts",{width:"fill_container",layout:"vertical",gap:S(0.5)});
tx(ht,"Title","Operations · "+cfg.count,14,"600","foreground",{lineHeight:1.5});
para(ht,"Description","Each one not marked Read waits for someone in the Room to approve the call. What Linear starts to offer reaches agents only after Update list, and as Needs approval.",13,"muted-foreground");
tx(hd,"Updated",cfg.updated,12,"400","muted-foreground");
button(hd,"outline","Update list","refresh-cw");
const l=box(s,"List",{height:"fill_container",clip:true});for(const o of cfg.ops)Insert(l,operation(o));
return main};
`;

// Linear as the Owner left it: the four the server hints as read-only, and list_comments, marked Read.
const read = ([name, description, , hint]) => [name, description, "Read", hint];
const MARKED = [
  ...OPERATIONS.slice(0, 4).map(read),
  read(["list_comments", "List the comments of an issue."]),
  ...OPERATIONS.slice(4),
];
// After "Update list": what the server added comes first, marked New and Needs approval, its hint only a suggestion.
const UPDATED = [
  ["list_cycles", "List the cycles of a team and their dates.", "Needs approval", 1, 1],
  ["archive_issue", "Archive an issue.", "Needs approval", 0, 1],
  ...MARKED,
];
const SAVED = "Saved on Oct 25, 2026. Agora never shows it again.";
const linear = (cfg) =>
  `toolPage(page(screen),${JSON.stringify({ token: SAVED, ops: MARKED, count: 12, updated: "Updated Oct 25, 10:14", ...cfg })})`;
const REFUSED = {
  reconnect: 1,
  token: "Refused by Linear on Oct 24, 2026",
  notices: [
    [
      "error",
      "Linear refused the API key of agora-bot@acme.com on Oct 24. Agents can't use Linear in any Room until an Owner replaces the token.",
    ],
  ],
};

// Replacing the token: Overlay / Dialog, Kind=Form, Size=Small. Agora checks the new token with the server and reads
// its operations again (epic #4, E3); the old token stays until the new one works.
const TOKEN = `
const replace=(cfg)=>{const P="dialog-form-small-default";
const d={[P+"-title"]:{content:"Replace token"},[P+"-description"]:{content:"Paste a new API key of the dedicated account. Agora checks it with Linear and reads its operations again; the old key stays until the new one works."},[P+"-primary/button-default-label"]:{content:"Replace token"}};
scrim(screen);const dlg=dialog(screen,P,d,440,cfg.y);
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[
field("API key",null,cfg.error||"Agora keeps it in its vault and never shows it again.",{placeholder:"Paste the API key",error:!!cfg.error,focused:!cfg.error}),
field("Account","agora-bot@acme.com","Change it if the new key is of another account.",{})]))};
// Removing: Overlay / Dialog, Kind=Alert. What agents already did in Linear stays there.
const remove=()=>{const P="dialog-alert-small-default";
scrim(screen);dialog(screen,P,{[P+"-title"]:{content:"Remove Linear?"},[P+"-description"]:{content:"Agents stop using it in every Room right away, and approvals waiting for it won't run. Its token is deleted, and what agents already did in Linear stays there. This can't be undone."},[P+"-primary/button-destructive-label"]:{content:"Remove tool"}},440,300)};
`;

const screens = [
  ["Library / Tools / Linear", linear({})],
  [
    "Library / Tools / Linear · List updated",
    linear({
      ops: UPDATED,
      count: 13,
      updated: "Updated just now",
      notices: [
        [
          "info",
          "Linear offers 2 new operations, list_cycles and archive_issue. They need approval until you mark them Read. delete_label isn't offered anymore, so agents can't use it.",
        ],
      ],
    }),
  ],
  ["Library / Tools / Linear · Needs reconnecting", linear(REFUSED)],
  ["Library / Tools / Replace token", `${linear(REFUSED)};replace({y:260})`],
  [
    "Library / Tools / Replace token · Token refused",
    `${linear(REFUSED)};replace({y:250,error:"Linear refused this API key too, so the old one stays. Check that you copied all of it."})`,
  ],
  ["Library / Tools / Remove tool", `${linear({})};remove()`],
];

export const page = { prelude: LIST_PRELUDE + DETAIL + TOKEN, screens };
