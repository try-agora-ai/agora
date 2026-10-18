// The Room as in design/21-owner-rooms (apps/web/src/components/agora/room-view.tsx), with Work / Header from the
// library (#90) and its Members button replaced by the two panel buttons, Collections and Members. Carla Dias is an
// admin of launch-plan; Diego Rocha is a member who is not an admin.
export const ROOM = `
const PEOPLE={carla:["Carla Dias","CD"],bruno:["Bruno Lima","BL"],diego:["Diego Rocha","DR"],ana:["Ana Souza","AS"]};
const ROOMS=["general","launch-plan","research"];
const btn=(p,v,label,glyph,o)=>{const d={["button-"+v+"-label"]:{content:label}};if(glyph)d["button-"+v+"-leading"]={enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph};return ref(p,label,"button-"+v,d,o)};
const OB=(name,v,label,glyph)=>OR(name,"button-"+v,{["button-"+v+"-label"]:{content:label},...(glyph?{["button-"+v+"-leading"]:{enabled:true,icon:glyph,name:"Icon / Lucide / "+glyph}}:{})});
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d,w,y)=>ref(p,"Dialog",id,d,{x:(W-w)/2,y});
const abs=(root,id)=>{let r;Get(root,(n,c)=>{if(n.id===id){let x=0,y=0,k=c;while(k&&k.node.id!==root){x+=k.bounds.x;y+=k.bounds.y;k=k.parentCtx}r={x,y,w:c.bounds.width,h:c.bounds.height}}});return r};
// The bounds of each named node of a copy drawn and deleted at once: pen.dev does not walk into an instance, so what
// an instance shows is measured on a copy of it (the citation card, below).
const measure=(p,node)=>{const id=Insert(p,{...node,x:0,y:0});const r={};Get(id,(n,c)=>{if(n.name)r[n.name]=c.bounds});Delete(id);return r};
const sidebar=(p,me)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of ROOMS){const on=n==="launch-plan";
const it=fr(g,"Room item / "+n,{width:"fill_container",height:36,gap:S(2),padding:S(2),alignItems:"center",cornerRadius:R("lg"),...(on?{fill:C("sidebar-accent")}:{})});
ic(it,"hash",18,"sidebar-foreground");tx(it,"Name",n,13,on?"500":"400","sidebar-foreground")}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:PEOPLE[me][1]}});
tx(f,"Name",PEOPLE[me][0],13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
// The Collections button sits before Members; the one of the open panel is filled, as Members is in design/176.
const panelButton=(name,glyph,open)=>OR(name,"button-ghost-icon",{"button-ghost-icon-glyph":{icon:glyph,name:"Icon / Lucide / "+glyph,fill:C("primary")}},{width:36,height:36,...(open?{fill:C("secondary")}:{})});
const header=(main,admin,open)=>{const P="work-header-room-rename-"+(admin?"yes":"no")+"-online-no";
const h=ref(main,"Header",P,{[P+"-title"]:{content:"launch-plan"}},{width:"fill_container"});
Replace(h+"/"+A+P+"-members",OF("Panels",{gap:S(3),alignItems:"center"},[panelButton("Collections","layers",open),panelButton("Members","users",false)]))};
const message=(p,who,me,text)=>{const own=who===me,v=own?"message-end-default":"message-start-default";
const d={[v+"-text"]:{content:text},[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
return ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"})};
const line=(p,event,text)=>ref(p,"System line / "+event,"system-line-"+event,{["system-line-"+event+"-text"]:{content:text}},{width:"fill_container"});
// The text of an answer, line by line, with the citations after the passage they back: [text, ...marks], each mark
// [source, state, number]. The numbers are the order of first appearance in the answer (#250).
const mark=(k,[source,state,number])=>{const P="citation-"+source+"-"+state;return OR("Citation "+k,P,{[P+"-number"]:{content:String(number)}})};
const textLine=l=>OF("Line",{layout:"horizontal",gap:S(1),alignItems:"center"},[OT("Text",l[0],14,"400","foreground",{lineHeight:1.5}),...l.slice(1).map((m,k)=>mark(k+1,m))]);
// Sources: each source cited once, in the order of the numbers: [source, state, number, title].
const sources=items=>OF("Sources",{width:"fill_container",layout:"vertical",gap:S(1)},[
OF("Separator",{width:"fill_container",height:1,fill:C("border")}),
OT("Label","Sources",12,"500","muted-foreground",{lineHeight:1.5}),
...items.map(([source,state,number,title])=>{const P="source-item-"+source+"-"+state;return OR(title,P,{[P+"-number"]:{content:String(number)},[P+"-title"]:{content:title}},{width:"fill_container"})})]);
const answer=(p,cfg)=>{const a=ref(p,"Message / Atlas","message-agent-default",{},{width:"fill_container"});
Replace(a+"/"+A+"message-agent-default-text",OF("Text",{width:"fill_container",layout:"vertical",gap:S(3)},[OF("Body",{width:"fill_container",layout:"vertical"},cfg.lines.map(textLine)),sources(cfg.sources)]));return a};
// The card of the citation being hovered or focused, under its line or, with above, over it: [line, mark] of the
// answer, then [source, state, title, passage]. The answer's text starts after the avatar and the gap (40) and the
// bubble's padding (20), under the author.
const card=(screen,a,cfg)=>{const at=abs(screen,a);
const head=measure(screen,OF("Author",{layout:"horizontal",gap:S(2),alignItems:"center"},[OT("Author name","Atlas",13,"500","foreground",{lineHeight:20/13}),OR("Agent badge","badge-agent")]));
const probe=measure(screen,textLine(cfg.lines[cfg.at[0]]));const m=probe["Citation "+(cfg.at[1]+1)];
const top=at.y+12+head.Author.height+8;
const[source,state,title,passage]=cfg.card,P="citation-card-"+source+"-"+state;
const d={[P+"-title"]:{content:title},[P+"-passage"]:{content:passage}};
const y=cfg.above?top+cfg.at[0]*probe.Line.height-measure(screen,OR("Card",P,d)).Card.height-6:top+(cfg.at[0]+1)*probe.Line.height+6;
ref(screen,"Citation card",P,d,{x:at.x+60+m.x-8,y})};
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
header(main,cfg.admin,!!cfg.panel);
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end"});
let a;
for(const item of cfg.log){if(item[0]==="line")line(log,item[1],item[2]);else if(item[0]==="answer")a=answer(log,item[1]);else message(log,item[1],cfg.me,item[2])}
ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #launch-plan…"}},{width:"fill_container"});
if(cfg.panel){fr(pg,"Separator",{width:1,height:"fill_container",fill:C("border")});collectionsPanel(pg,cfg.admin,cfg.panel)}
return a};
// The Collections panel, beside the conversation, as the Members panel (docs/DESIGN.md: a panel, not an overlay).
// items: [name, meta]; an admin adds and removes, a member only reads.
const collectionsPanel=(pg,admin,items)=>{
const pn=fr(pg,"Collections panel",{width:344,height:"fill_container",layout:"vertical",gap:S(4),padding:S(4)});
ref(pn,"Side panel header","side-panel-header-collections");
para(pn,"About","Agents in this Room search these Collections when they answer. Everyone in the Room reads those answers.",13,"muted-foreground");
if(admin&&items.length)btn(pn,"outline","Add collection","layers-plus");
if(items.length){const l=fr(pn,"Collections",{width:"fill_container",layout:"vertical",gap:S(1)});const P="linked-collection-"+(admin?"admin":"member");
for(const[name,meta]of items)ref(l,name,P,{[P+"-name"]:{content:name},[P+"-meta"]:{content:meta}},{width:"fill_container"})}
else{const e=fr(pn,"Empty",{width:"fill_container",layout:"vertical",gap:S(3),padding:[S(8),0],alignItems:"center"});
const b=fr(e,"Icon",{width:40,height:40,justifyContent:"center",alignItems:"center",cornerRadius:R("xl"),fill:C("muted")});ic(b,"layers",20,"muted-foreground");
tx(e,"Title",admin?"No Collections yet":"No Collections in this Room",14,"600","foreground");
para(e,"Body",admin?"Add one so agents in this Room can search it.":"Agents here answer without searching the Library.",13,"muted-foreground",{textAlign:"center"});
if(admin)btn(e,"outline","Add collection","layers-plus")}
if(!admin)para(pn,"Admins only","Only Room admins add and remove Collections.",12,"muted-foreground")};
`;
