// The Room as the app lays it out (apps/web/src/components/agora/room-view.tsx), with Navigation / AppSidebar in Work
// as design/240-library-connections draws it: its list of Rooms swapped for the screen's, each a Navigation / Item
// with its signals. Ana Souza asked Atlas for an issue in Linear; Bruno Lima, another member of launch-plan, is the one
// looking, and Carla Dias the Owner who reads the Room without being a member.
export const ROOM = `
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],carla:["Carla Dias","CD"],diego:["Diego Rocha","DR"]};
const SB="app-sidebar-work-some";
// rooms: [name, signals], signals a string with "a" for active, "m" mentioned, "p" a pending approval. The ids are the
// ones of Navigation / Item: nav-item-<state>[-mentioned][-approval]; the plain ones have no suffix.
const item=(name,signals)=>{const kind=[signals.includes("m")&&"mentioned",signals.includes("p")&&"approval"].filter(Boolean).join("-");
const P="nav-item-"+(signals.includes("a")?"active":"default")+(kind?"-"+kind:"");
return OR("Item / "+name,P,{[P+"-icon"]:{icon:"hash",name:"Icon / Lucide / hash"},[P+"-label"]:{content:name}},{width:"fill_container"})};
const sidebar=(p,me,owner,rooms)=>{
const d={[SB+"-profile/profile-button-default-avatar/avatar-person-initials"]:{content:PEOPLE[me][1]},[SB+"-profile/profile-button-default-name"]:{content:PEOPLE[me][0]}};
if(!owner)d[SB+"-area-manage"]={enabled:false};
const sb=ref(p,"Sidebar",SB,d,{height:"fill_container"});
Replace(sb+"/"+A+SB+"-rooms-list",OF("Rooms",{width:"fill_container",layout:"vertical",gap:S(1)},rooms.map(([n,s])=>item(n,s))))};
const header=(main,room)=>{const P="work-header-room-rename-no-online-no";
const h=ref(main,"Header",P,{[P+"-title"]:{content:room}},{width:"fill_container"});
Replace(h+"/"+A+P+"-members",OF("Panels",{gap:S(3),alignItems:"center"},[OR("Members","button-ghost-icon",{"button-ghost-icon-glyph":{icon:"users",name:"Icon / Lucide / users",fill:C("primary")}},{width:36,height:36})]))};
const message=(p,who,me,text)=>{const own=who===me,v=own?"message-end-default":"message-start-default";
const d={[v+"-text"]:{content:text},[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
return ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"})};
const answer=(p,text)=>ref(p,"Message / Atlas","message-agent-default",{"message-agent-default-text":{content:text}},{width:"fill_container"});
// The card sits where approval.requested entered the log, lined up with the bubbles after the avatar column. args:
// [state, name, value], each whole, exactly as the operation will run.
const card=(p,variant,args)=>{const w=fr(p,"Approval",{width:"fill_container",padding:[0,0,0,S(10)]});
const P="approval-card-"+variant;const c=ref(w,"Approval card",P,{});
Replace(c+"/"+A+P+"-argument-list",OF("Argument list",{width:"fill_container",layout:"vertical",gap:S(2)},args.map(([s,n,v])=>{const R="approval-argument-"+s;return OR("Argument / "+n,R,{[R+"-name"]:{content:n},[R+"-value"]:{content:v}},{width:"fill_container"})})));
return c};
// cfg: me, owner (reads without being a member: no composer, the read-only bar), rooms, room, log.
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me,cfg.owner,cfg.rooms);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
header(main,cfg.room);
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end",clip:true});
for(const it of cfg.log){if(it[0]==="card")card(log,it[1],it[2]);else if(it[0]==="answer")answer(log,it[1]);else message(log,it[0],cfg.me,it[1])}
if(cfg.owner)ref(main,"Read-only bar","read-only-bar-default",{},{width:"fill_container"});
else ref(main,"Composer","composer-empty",{"composer-empty-placeholder":{content:"Message #"+cfg.room+"…"}},{width:"fill_container"})};
`;
