// The Library page as #240 draws it, with Collections in the pages of Library, as #240 foresaw: Agents, Collections
// and Connections for an Owner; Agents and Collections for a member, who has no Manage nor Connections.
export const PAGE = `
const SB="app-sidebar-library-some";
const nav=(name,glyph,on)=>{const P="nav-item-"+(on?"active":"default");return OR("Item / "+name,P,{[P+"-icon"]:{icon:glyph,name:"Icon / Lucide / "+glyph},[P+"-label"]:{content:name}},{width:"fill_container"})};
// cfg: member (a member of the workspace), page ("collections" by default).
const page=(p,cfg)=>{cfg=cfg||{};const on=cfg.page||"collections";
const pg=fr(p,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
const d=cfg.member?{[SB+"-area-manage"]:{enabled:false},[SB+"-profile/profile-button-default-avatar/avatar-person-initials"]:{content:"BC"},[SB+"-profile/profile-button-default-name"]:{content:"Bruno Costa"}}:{};
const sb=ref(pg,"Sidebar",SB,d,{height:"fill_container"});
const pages=[nav("Agents","bot",on==="agents"),nav("Collections","layers",on==="collections")];
if(!cfg.member)pages.push(nav("Connections","plug",on==="connections"));
const label=t=>OT("Label",t,12,"400","sidebar-foreground",{lineHeight:1.5,textGrowth:"fixed-width",width:"fill_container"});
Replace(sb+"/"+A+SB+"-content",OF("Content",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4)},[
OF("Library",{width:"fill_container",layout:"vertical",gap:S(1)},[OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Library")]),...pages]),
OF("Rooms",{width:"fill_container",layout:"vertical",gap:S(1)},[
OF("Head",{width:"fill_container",height:24,alignItems:"center"},[label("Rooms"),OF("New room",{width:24,height:24,justifyContent:"center",alignItems:"center",cornerRadius:R("md")},[OI("plus",24,"sidebar-foreground")])]),
...["Weekly sync","Launch plan","General"].map(n=>nav(n,"hash",false))])]));
return fr(pg,"Main",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]})};
const notice=(p,kind,content)=>ref(p,"Notice","notice-"+kind,{["notice-"+kind+"-text"]:{content}},{width:"fill_container"});
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y)=>ref(p,"Dialog",id,d,{x:(W-w)/2,y});
const button=(p,v,label,glyph)=>{const d={["button-"+v+"-label"]:{content:label}};if(glyph)d["button-"+v+"-leading"]={enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph};return ref(p,label,"button-"+v,d)};
const box=(p,name,o)=>fr(p,name,{width:"fill_container",layout:"vertical",padding:S(1),cornerRadius:R("lg"),stroke:C("border"),strokeWidth:1,...o});
const empty=(p,icon,title,body,action,o)=>{const c=fr(p,"Empty",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(4),justifyContent:"center",alignItems:"center"});
const b=fr(c,"Icon",{width:48,height:48,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,icon,24,"muted-foreground");
const t=fr(c,"Texts",{width:(o&&o.textWidth)||400,layout:"vertical",gap:S(3),alignItems:"center"});
tx(t,"Title",title,16,"600","foreground");para(t,"Body",body,14,"muted-foreground",{textAlign:"center"});
if(action)button(c,action[0],action[1],action[2]);return c};
const back=(main,label)=>{const b=fr(main,"Back",{gap:S(1),alignItems:"center"});ic(b,"chevron-left",16,"muted-foreground");tx(b,"Label",label,13,"500","muted-foreground",{lineHeight:1.5})};
`;
