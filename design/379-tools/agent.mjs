import { PAGE } from "./shared.mjs";

// The agent editor of #178 (Overlay / Dialog, Kind=Form, Size=Medium) with a Tools section under the model (epic #4,
// P8). With it the form is taller than the dialog may grow (85% of the viewport, docs/DESIGN.md), so the body
// scrolls, and the screens show it scrolled down to Tools. Picking a Tool gives the agent nothing by itself: a Room
// allows only the Tools whose audience is the workspace or one of its Collections.
const AGENT = `
const catalog=(main)=>{
const h=fr(main,"Header",{width:"fill_container",height:52,gap:S(3),alignItems:"center"});
tx(h,"Title","Agents",18,"600","foreground",{textGrowth:"fixed-width",width:"fill_container"});
button(h,"default","New agent","plus");
const l=box(main,"List");
for(const[n,ini,d,m]of[["Atlas","AT","Summarizes the Room and keeps track of the decisions","GPT-5"],["Editor","ED","Reviews drafts for tone and clarity","GPT-5 mini"],["Scout","SC","Finds the sources behind a claim","GPT-5 mini"]]){const P="agent-catalog-row-workspace-default";
ref(l,n,P,{[P+"-avatar/avatar-agent-initials"]:{content:ini},[P+"-name"]:{content:n},[P+"-description"]:{content:d},[P+"-model-text"]:{content:m}},{width:"fill_container"})}};
const model=()=>{const P="select-default";
return OF("Model",{width:"fill_container",layout:"vertical",gap:S(1.5)},[OT("Label","Model",13,"500","foreground"),
OR("Select",P,{[P+"-label"]:{content:"GPT-5",fill:C("foreground"),fontSize:14}},{width:"fill_container",height:40}),
OT("Message","The model that writes the agent's answers.",12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container"})])};
// tools: [checked, mark, name, meta], empty when the workspace has no Tools yet.
const toolsSection=(cfg)=>{
const head=[OT("Label","Tools",13,"500","foreground"),OT("Description","What this agent may use. Picking a tool doesn't put it in every Room: a Room allows it only when its audience is the workspace or one of the Room's Collections.",12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})];
const list=cfg.tools.length
?OF("List",{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1},cfg.tools.map(([on,m,name,meta])=>{const P="tool-option-"+(on?"checked":"unchecked");
const d={[P+"-name"]:{content:name},[P+"-meta"]:{content:meta}};if(m!=="linear")d[P+"-mark"]=swap(m,{width:32,height:32});
return OR(name,P,d,{width:"fill_container"})}))
:OF("Empty",{width:"fill_container",layout:"vertical",gap:S(2),padding:S(5),alignItems:"center",cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1},[OI("wrench",20,"muted-foreground"),OT("Text","No tools in Acme yet. Add one in Library \\u2192 Tools, then pick it here.",13,"400","muted-foreground",{textAlign:"center",lineHeight:1.5})]);
return OF("Tools",{width:"fill_container",layout:"vertical",gap:S(2)},[...head,list])};
// cfg.scrolled: how far the body is scrolled, so the Tools section ends at the footer; cfg.thumb: [y, height].
const editor=(cfg)=>{const P="dialog-form-medium-default";
const d={[P+"-title"]:{content:"Edit agent"},[P+"-description"]:{content:"Saving creates a new version of this agent."},[P+"-primary/button-default-label"]:{content:"Save"}};
scrim(screen);const dlg=dialog(screen,P,d,560,68,{height:764});
Replace(dlg+"/"+A+P+"-body",OF("Body",{width:"fill_container",height:"fill_container",layout:"none",clip:true},[
OF("Fields",{x:0,y:-cfg.scrolled,width:500,layout:"vertical",gap:S(4)},[
field("Name","Atlas","Renaming updates how this agent appears in past messages.",{}),
field("Description","Summarizes the Room and keeps track of the decisions","Up to 160 characters.",{}),
field("Instructions","Summarize the conversation when someone asks. Keep a list of the decisions, who made them and when. Answer in the language of the question.","The agent follows these in every Room it is in.",{tall:144}),
model(),toolsSection(cfg)]),
OF("Scrollbar",{x:508,y:cfg.thumb[0],width:4,height:cfg.thumb[1],cornerRadius:R("full"),fill:C("border")})]))};
`;

const behind = `catalog(page(screen,{page:"agents"}));`;
const TOOLS = [
  [1, "linear", "Linear", "Audience: Product docs"],
  [0, "mcp", "Support desk", "Audience: Workspace"],
  [1, "mcp", "Docs search", "Audience: Engineering"],
];

const screens = [
  [
    "Library / Agents / Edit agent · Tools",
    `${behind}editor(${JSON.stringify({ tools: TOOLS, scrolled: 208, thumb: [156, 430] })})`,
  ],
  [
    "Library / Agents / Edit agent · No tools",
    `${behind}editor(${JSON.stringify({ tools: [], scrolled: 120, thumb: [100, 488] })})`,
  ],
];

export const agent = { prelude: PAGE + AGENT, screens };
