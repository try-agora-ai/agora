// The Library page as #240 and #241 draw it, with Tools in the pages of Library, only for an Owner, as Connections:
// only an Owner creates, edits and removes Tools (epic #4, P5). The order is the code's (app-sidebar.tsx).
export const PAGE = `
const SB="app-sidebar-library-some";
const nav=(name,glyph,on)=>{const P="nav-item-"+(on?"active":"default");return OR("Item / "+name,P,{[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph},[P+"-label"]:{content:name}},{width:"fill_container"})};
// cfg: member (a member of the workspace), page ("tools" by default).
const page=(p,cfg)=>{cfg=cfg||{};const on=cfg.page||"tools";
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
const d=cfg.member?{[SB+"-area-manage"]:{enabled:false},[SB+"-profile/profile-button-default-avatar/avatar-person-initials"]:{content:"BC"},[SB+"-profile/profile-button-default-name"]:{content:"Bruno Costa"}}:{};
const sb=ref(pg,"Sidebar",SB,d,{height:"fill_container"});
const pages=[nav("Agents","bot",on==="agents")];
if(!cfg.member)pages.push(nav("Connections","plug",on==="connections"));
pages.push(nav("Collections","layers",on==="collections"));
if(!cfg.member)pages.push(nav("Tools","wrench",on==="tools"));
const label=t=>OT("Label",t,12,"400","sidebar-foreground",{lineHeight:1.5,textGrowth:"fixed-width",width:"fill_container"});
Replace(sb+"/"+A+SB+"-content",OF("Content",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4)},[
OF("Library",{width:"fill_container",layout:"vertical",gap:S(1)},[OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Library")]),...pages]),
OF("Rooms",{width:"fill_container",layout:"vertical",gap:S(1)},[
OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Rooms"),OF("New room",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md")},[OI("plus",24,"sidebar-foreground")])]),
...["Weekly sync","Launch plan","General"].map(n=>nav(n,"hash",false))])]));
return fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]})};
const notice=(p,kind,content)=>ref(p,"Notice","notice-"+kind,{["notice-"+kind+"-text"]:{content}},{width:"fill_container"});
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y,o)=>ref(p,"Dialog",id,d,{x:(W-w)/2,y,...o});
const button=(p,v,label,glyph)=>{const d={["button-"+v+"-label"]:{content:label}};if(glyph)d["button-"+v+"-leading"]={enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph};return ref(p,label,"button-"+v,d)};
const box=(p,name,o)=>fr(p,name,{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1,...o});
const empty=(p,icon,title,body,action,o)=>{const c=fr(p,"Empty",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
const t=fr(c,"Texts",{width:(o&&o.textWidth)||400,layout:"vertical",gap:S(3),alignItems:"center"});
tx(t,"Title",title,16,"600","foreground");para(t,"Body",body,14,"muted-foreground",{textAlign:"center"});
if(action)button(c,action[0],action[1],action[2]);return c};
const back=(main,label)=>{const b=fr(main,"Back",{gap:S(1),alignItems:"center"});ic(b,"chevron-left",16,"muted-foreground");tx(b,"Label",label,13,"500","muted-foreground",{lineHeight:1.5})};
// A field of a form (Controls / Form field), as #178 draws the agent's. o: placeholder, error, focused, tall, width.
const field=(label,value,message,o)=>{o=o||{};const P="form-field-"+(o.error?"error":o.focused?"focused":"default");
const d={[P+"-label"]:{content:label},[P+"-value"]:{content:value||o.placeholder,fill:C(value?"foreground":"muted-foreground"),...(o.tall?{lineHeight:1.5}:{})},[P+"-message"]:{content:message}};
if(o.tall)d[P+"-input"]={height:o.tall,alignItems:"start",padding:[S(2),S(3)]};
return OR(label,P,d,{width:o.width||"fill_container"})};
// A Select with its label and hint, as the agent's Model in #178.
const selectField=(label,value,message,o)=>{o=o||{};const P="select-"+(o.open?"open":"default");
return OF(label,{width:"fill_container",layout:"vertical",gap:S(1.5)},[OT("Label",label,13,"500","foreground"),
OR(label+" select",P,{[P+"-label"]:{content:value,fontSize:14}},{width:"fill_container",height:40}),
OT("Message",message,12,"400","muted-foreground",{textGrowth:"fixed-width",width:"fill_container",lineHeight:1.5})])};
// The open list of a Select: a popover of Overlay / Menu item under the trigger, the chosen one checked.
const options=(p,at,width,items,chosen)=>{
const m=fr(p,"Popover",{x:at[0],y:at[1],width,layout:"vertical",gap:S(0.5),padding:S(1),cornerRadius:R("lg"),fill:C("popover"),stroke:C("border"),strokeWidth:1});
for(const it of items){if(it==="-"){fr(m,"Separator",{width:"fill_container",height:1,fill:C("border")});continue}
const P="menu-item-default-default";
ref(m,it,P,{[P+"-icon"]:{icon:"check",name:"Icon / Lucide / check",opacity:it===chosen?1:0},[P+"-label"]:{content:it,fontWeight:"400"}},{width:"fill_container"})}};
// ops: [name, description, access ("Read"|"Needs approval"), hint (the server says read-only), new].
const operation=(o)=>{const[name,description,access,hint,isNew]=o;const P="operation-row-"+slug(access);
const d={[P+"-name"]:{content:name},[P+"-description"]:{content:description}};
if(hint)d[P+"-hint"]={enabled:true};if(isNew)d[P+"-new"]={enabled:true};
return OR(name,P,d,{width:"fill_container",padding:[S(2),S(3)]})};
const MARK={linear:"provider-mark-linear",mcp:"provider-mark-mcp-server"};
// The mark of an instance (\`<id>-mark\`, Linear's in the library), swapped for another server's in its descendants.
const swap=(m,o)=>({type:"ref",ref:A+MARK[m],name:"Mark",...o});
`;

// The Tools of Acme in the screens: Linear for the demonstration of epic #4 (an audience of one Collection), and two
// other MCP servers, one for the whole workspace.
export const LINEAR = {
  key: "linear",
  mark: "linear",
  name: "Linear",
  meta: "Connected by Ana Lima on Oct 25, 2026 · agora-bot@acme.com",
  icon: "layers",
  audience: "Product docs",
  detail: "12 operations · 5 Read",
};
export const SUPPORT = {
  key: "support",
  mark: "mcp",
  name: "Support desk",
  meta: "Connected by Carla Dias on Oct 20, 2026 · support-bot@acme.com",
  icon: "building-2",
  audience: "Workspace",
  detail: "4 operations · 3 Read",
};
export const DOCS = {
  key: "docs",
  mark: "mcp",
  name: "Docs search",
  meta: "Connected by Ana Lima on Oct 22, 2026 · docs-bot@acme.com",
  icon: "layers",
  audience: "Engineering",
  detail: "2 operations · 2 Read",
};
