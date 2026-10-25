import { LIST_PRELUDE, list } from "./tools.mjs";

// Adding a Tool: Overlay / Dialog, Kind=Form, Size=Medium, in two steps. First the server and the shared account:
// Agora checks the token and asks the server for its operations before it saves anything (epic #4, E3), so the
// refused address, the server that doesn't answer and the refused token all show here. Then the audience and the
// operations, every one Needs approval until the Owner marks it Read (P7).
const ADD = `
const server=(on,m,name,detail)=>{const P="server-option-"+(on?"selected":"default");
const d={[P+"-name"]:{content:name},[P+"-detail"]:{content:detail}};
if(m!=="linear")d[P+"-mark"]=swap(m);
return OR(name,P,d,{width:"fill_container"})};
// cfg: other (Other MCP server chosen), values {name,address,token,account}, errors {address,token}, state, note.
const step1=(cfg)=>{const st=cfg.state||"default",P="dialog-form-medium-"+st,v=cfg.values||{},e=cfg.errors||{};
const app=cfg.other?(v.name||"the app"):"Linear";
const primary=P+"-primary/button-default"+(st==="submitting"?"-loading":"")+"-label";
const d={[P+"-title"]:{content:"Add tool"},[P+"-description"]:{content:"Connect an MCP server with a shared account's token. Agora checks it with the server before it saves anything."},[primary]:{content:st==="submitting"?"Connecting…":"Connect"}};
if(cfg.note)d[P+"-note"]={content:cfg.note};
const dlg=dialog(screen,P,d,560,cfg.other?40:88);
const opts=[server(!cfg.other,"linear","Linear","https://mcp.linear.app/mcp"),server(!!cfg.other,"mcp","Other MCP server","Any remote MCP server, by its https address")];
const body=[OF("Server",{width:"fill_container",layout:"vertical",gap:S(1.5)},[OT("Label","Server",13,"500","foreground"),OF("Options",{width:"fill_container",layout:"vertical",gap:S(2)},opts)])];
if(cfg.other)body.push(OF("Server details",{width:"fill_container",gap:S(3)},[
field("Name",v.name,"What people see.",{placeholder:"e.g. Docs search",width:176}),
field("Address",v.address,e.address||"The address of its remote MCP server.",{placeholder:"https://",error:!!e.address})]));
body.push(field(cfg.other?"Token":"API key",v.token,e.token||(cfg.other?"Agora keeps it in its vault and never shows it again.":"Create it in Linear, signed in as the dedicated account. Agora keeps it in its vault and never shows it again."),{placeholder:cfg.other?"Paste the token":"Paste the API key",error:!!e.token,focused:cfg.focused==="token"}));
body.push(OR("Dedicated account","notice-info",{"notice-info-text":{content:"Use a dedicated account, like "+(v.account||"agora-bot@acme.com")+", not your own: agents act in "+app+" as that account, and the tool keeps working when people leave."}},{width:"fill_container"}));
body.push(field("Account",v.account,"Whose token it is. People see it, so they know who acts in "+app+".",{placeholder:"e.g. agora-bot@acme.com"}));
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},body));
return dlg};
const opsNote="Every operation needs approval: someone in the Room approves each call before it runs. Mark as Read only the ones that just read. \\u201cServer: read-only\\u201d is what the server says about itself, a hint and not a guarantee.";
// cfg: audience, open (the audience list open), ops, read (how many are marked Read).
const step2=(cfg)=>{const P="dialog-form-medium-default";
const d={[P+"-title"]:{content:"Set up Linear"},[P+"-description"]:{content:"Linear offers 12 operations. Choose where agents can use them and which ones only read."},[P+"-primary/button-default-label"]:{content:"Add tool"}};
const dlg=dialog(screen,P,d,560,40);
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",layout:"vertical",gap:S(4)},[
selectField("Audience",cfg.audience,cfg.audience==="Workspace"?"Agents can use Linear in every Room of Acme.":"Agents can use Linear only in the Rooms that have "+cfg.audience+".",{open:cfg.open}),
OF("Operations",{width:"fill_container",layout:"vertical",gap:S(2)},[
OF("Head",{width:"fill_container",alignItems:"center"},[OT("Label","Operations",13,"500","foreground",{textGrowth:"fixed-width",width:"fill_container"}),OT("Count",cfg.read+" of 12 marked Read",12,"400","muted-foreground")]),
OT("Note",opsNote,12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5}),
OF("List",{width:"fill_container",height:296,layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1,clip:true},cfg.ops.map(operation))])]));
// The trigger's place, measured on the PNG of the closed list: a node inside an instance's slot can't be looked up.
if(cfg.open)options(screen,[464,cfg.open],512,cfg.choices,cfg.audience);
return dlg};
`;

const DEDICATED = "agora-bot@acme.com";
const SECRET = "••••••••••••••••••••••••••••••••";
const LINEAR = { token: SECRET, account: DEDICATED };
const OTHER = {
  name: "Docs search",
  address: "https://mcp.docs.acme.com/mcp",
  token: SECRET,
  account: "docs-bot@acme.com",
};
const behind = `${list([])};scrim(screen);`;
const first = (cfg) => `${behind}step1(${JSON.stringify(cfg)})`;

// What Linear's MCP server answers, in its order; the first ones carry its read-only hint. Nothing is marked Read
// yet: the Owner decides (P7).
export const OPERATIONS = [
  ["list_issues", "List issues in the workspace, filtered by team, state or assignee.", "Needs approval", 1],
  ["get_issue", "Get an issue with its description, state and comments.", "Needs approval", 1],
  ["list_teams", "List the teams of the workspace.", "Needs approval", 1],
  ["list_projects", "List projects and their progress.", "Needs approval", 1],
  ["create_issue", "Create a new issue in a team.", "Needs approval"],
  ["update_issue", "Change an issue's title, state, assignee or labels.", "Needs approval"],
  ["create_comment", "Comment on an issue.", "Needs approval"],
];
const AUDIENCES = ["Workspace", "-", "Product docs", "Engineering", "Sales playbook", "Onboarding"];
const second = (cfg) => `${behind}step2(${JSON.stringify({ ops: OPERATIONS, read: 0, choices: AUDIENCES, ...cfg })})`;

const screens = [
  ["Library / Tools / Add tool · Linear", first({ values: LINEAR, focused: "token" })],
  ["Library / Tools / Add tool · Other MCP server", first({ other: 1, values: OTHER })],
  [
    "Library / Tools / Add tool · Connecting",
    first({ values: LINEAR, state: "submitting", note: "Checking the API key and asking Linear for its operations…" }),
  ],
  [
    "Library / Tools / Add tool · Address refused",
    first({
      other: 1,
      values: { ...OTHER, address: "http://10.0.4.12:8080/mcp" },
      errors: { address: "Agora connects only to https addresses on the public internet." },
    }),
  ],
  [
    "Library / Tools / Add tool · Server unreachable",
    first({
      other: 1,
      values: OTHER,
      state: "submit-error",
      note: "mcp.docs.acme.com didn't answer as an MCP server. Check the address, or try again.",
    }),
  ],
  // The refused key is cleared, not kept in the field: a token is never shown back.
  [
    "Library / Tools / Add tool · Token refused",
    first({
      values: { account: DEDICATED },
      errors: {
        token:
          "Linear refused this API key, so nothing was saved. Create a new one signed in as the dedicated account, and paste it here.",
      },
    }),
  ],
  ["Library / Tools / Add tool · Operations", second({ audience: "Product docs" })],
  ["Library / Tools / Add tool · Audience open", second({ audience: "Product docs", open: 222 })],
];

export const add = { prelude: LIST_PRELUDE + ADD, screens };
