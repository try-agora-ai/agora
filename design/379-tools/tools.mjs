import { DOCS, LINEAR, PAGE, SUPPORT } from "./shared.mjs";

// The list: an Owner sees every Tool of the workspace, with who connected it and with which account (never the token),
// its audience and its state. A member has no Tools in the sidebar.
const LIST = `
// items: {mark, state, name, meta, icon, audience, detail}.
const tools=(main,cfg)=>{
const h=fr(main,"Header",{width:"fill_container",gap:S(4),alignItems:"center"});
const t=fr(h,"Texts",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(t,"Title","Tools",18,"600","foreground",{lineHeight:1.5});
para(t,"Description","Let agents read and act in other apps through an MCP server and a shared account. A tool works only in the Rooms its audience allows, and every operation not marked Read waits for someone in the Room to approve it.",14,"muted-foreground");
if(cfg.items.length)button(h,"default","Add tool","plus");
if(!cfg.items.length)return empty(main,"wrench","No tools yet","Connect Linear or another MCP server with a shared account. Then choose who can use it, and which of its operations only read.",["default","Add tool","plus"]);
const l=box(main,"List");
for(const it of cfg.items){const st=it.state||"Active",P="tool-row-"+slug(st);
const d={[P+"-name"]:{content:it.name},[P+"-meta"]:{content:it.meta},[P+"-audience-icon"]:{icon:it.icon,name:"Icon / Lucide / "+it.icon},[P+"-audience-text"]:{content:it.audience}};
if(st==="Active")d[P+"-detail"]={content:it.detail};
if(it.mark!=="linear")d[P+"-mark"]=swap(it.mark);
ref(l,it.name,P,d,{width:"fill_container"})}
return l};
`;

export const list = (items) => `tools(page(screen),${JSON.stringify({ items })})`;
export const ITEMS = [LINEAR, SUPPORT, DOCS];

const screens = [
  ["Library / Tools / No tools", list([])],
  ["Library / Tools / Tools", list(ITEMS)],
  ["Library / Tools / Needs reconnecting", list([{ ...LINEAR, state: "Needs reconnecting" }, SUPPORT, DOCS])],
  // The address of a Tool, opened by a member, answers as if it did not exist (AGENTS.md: 404 for who can't see it).
  [
    "Library / Tools / Member view · Direct link",
    `empty(page(screen,{member:1,page:"none"}),"file-question","Page not found","Check the address, or go back to Library.",["outline","Go to Agents"])`,
  ],
];

export const LIST_PRELUDE = PAGE + LIST;
export const tools = { prelude: LIST_PRELUDE, screens };
