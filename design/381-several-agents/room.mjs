// The Room as the app lays it out (apps/web/src/components/agora/room-view.tsx), as in design/17-agents: the Work
// sidebar, the header, the conversation and, below it, the composer or, for the Owner who only reads, the read-only bar.
// Ana Souza, Bruno Lima and Carla Dias are members of launch-plan; Diego Rocha is an Owner who reads it without being a
// member. Analista, Redator, Atlas and Scribe are agents of the Room (the demonstration of epic #4, steps 4 to 6).
export const ROOM = `
const PEOPLE={ana:["Ana Souza","AS"],bruno:["Bruno Lima","BL"],carla:["Carla Dias","CD"],diego:["Diego Rocha","DR"],atlas:["Atlas","AT"],analista:["Analista","AN"],redator:["Redator","RE"],scribe:["Scribe","SC"]};
const ROOMS=["general","launch-plan","research","budget-review"];
const btn=(p,v,label,o)=>ref(p,label,"button-"+v,{["button-"+v+"-label"]:{content:label}},o);
const sidebar=(p,me,working)=>{
const s=fr(p,"Sidebar",{width:272,height:"fill_container",fill:C("sidebar"),layout:"vertical",gap:S(4),padding:S(4)});
tx(s,"Wordmark","Agora",38,"400","sidebar-foreground",{fontFamily:"Instrument Serif"});
const g=fr(s,"Rooms",{width:"fill_container",layout:"vertical",gap:S(1)});
tx(g,"Label","Rooms",12,"400","sidebar-foreground",{opacity:0.64});
for(const n of ROOMS){const on=n==="launch-plan";const P="room-item-"+(on?"selected":"default")+"-"+(on&&working?"working":"plain");
ref(g,"Room item / "+n,P,{[P+"-name"]:{content:n}},{width:"fill_container"})}
fr(s,"Spacer",{width:"fill_container",height:"fill_container"});
const f=fr(s,"Footer",{width:"fill_container",gap:S(2),alignItems:"center"});
ref(f,"Avatar","avatar-person",{"avatar-person-initials":{content:PEOPLE[me][1]}});
tx(f,"Name",PEOPLE[me][0],13,"500","sidebar-foreground",{textGrowth:"fixed-width",width:"fill_container"});
tx(f,"Sign out","Sign out",13,"500","sidebar-foreground")};
// A piece of a message: text, or a mention of an agent followed, while its run lasts, by the run's label (#381; epic
// #4, P11): ["agent", key] or ["agent", key, state, waitingFor]. The Owner who only reads gets the labels without the
// gestures (Viewer=Reader).
const piece=(part,viewer)=>{if(typeof part==="string")return [OT("Text",part,14,"400","foreground",{lineHeight:1.5})];
const out=[OR("Mention","mention-agent-message",{"mention-agent-message-name":{content:"@"+PEOPLE[part[1]][0]}})];
if(part[2]){const L="run-label-"+part[2]+"-"+viewer;const d={};if(part[3])d[L+"-label"]={content:"Waiting for @"+PEOPLE[part[3]][0]};
out.push(OR("Run label / "+PEOPLE[part[1]][0],L,d))}
return out};
// text: a string, or rows of pieces, each row a line of the bubble.
const message=(p,who,me,text,viewer)=>{const own=who===me,v=own?"message-end-default":"message-start-default";
const plain=typeof text==="string";
const d={[v+"-avatar-initials"]:{content:PEOPLE[who][1]}};if(plain)d[v+"-text"]={content:text};if(!own)d[v+"-author"]={content:PEOPLE[who][0]};
const m=ref(p,"Message / "+PEOPLE[who][0],v,d,{width:"fill_container"});
if(!plain)Replace(m+"/"+A+v+"-text",OF("Text",{width:"fill_container",layout:"vertical",gap:S(1)},text.map((row,i)=>OF("Line "+(i+1),{layout:"horizontal",gap:S(1),alignItems:"center"},row.flatMap(x=>piece(x,viewer))))));
return m};
const line=(p,event,o)=>ref(p,"System line / "+event,"system-line-"+event,o||{},{width:"fill_container"});
// The agent's answer at the end of the log, with the request it answers above it (Conversation / Reply quote).
const answer=(p,who,text,quote)=>{const a=fr(p,"Answer",{width:"fill_container",layout:"vertical",gap:S(1)});
const q=fr(a,"Quote",{width:"fill_container",padding:[0,0,0,S(10)]});
ref(q,"Reply quote","reply-quote-newer",{"reply-quote-newer-author":{content:quote[0]},"reply-quote-newer-excerpt":{content:quote[1]},"reply-quote-newer-count":{content:quote[2]}});
ref(a,"Message / "+PEOPLE[who][0],"message-agent-default",{"message-agent-default-author":{content:PEOPLE[who][0]},"message-agent-default-text":{content:text},"message-agent-default-avatar/avatar-agent-initials":{content:PEOPLE[who][1]}},{width:"fill_container"});
return a};
// The working line (#176, #349): [variant, agents, activity]. View opens the Activity panel, which the app doesn't have
// yet (#103), so it is off, as in working-line.tsx. Inline after the last message; Pinned above the composer.
const workingLine=(p,w,placement)=>{const P="working-line-"+w[0]+"-"+placement;
const d={[P+"-agent"]:{content:w[1]},[P+"-activity"]:{content:w[2]},[P+"-action"]:{enabled:false}};
if(w[0]==="one")d[P+"-time"]={enabled:false};
return ref(p,"Working line",P,d)};
// cfg: me, viewer ("member" or "reader"), log ([kind, ...]), working ([variant, agents, activity]), pinned, highlight
// (the index of the log item marked after a click on a reply quote), draft and refusal (the composer refused).
const room=(screen,cfg)=>{
const pg=fr(screen,"Page",{x:0,y:0,width:W,height:H,fill:C("background")});
sidebar(pg,cfg.me,!!cfg.working);
const main=fr(pg,"Room",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),padding:[S(4),S(7),S(5),S(7)]});
const P="work-header-room-rename-no-online-no";
ref(main,"Header",P,{[P+"-title"]:{content:"launch-plan"}},{width:"fill_container"});
const log=fr(main,"Conversation",{width:"fill_container",height:"fill_container",layout:"vertical",gap:S(5),justifyContent:"end"});
cfg.log.forEach((item,i)=>{const into=i===cfg.highlight?fr(log,"Highlight",{width:"fill_container",padding:S(2),cornerRadius:R("lg"),fill:C("accent")}):log;
if(item[0]==="day")ref(into,"Day separator","day-separator-today",{},{width:"fill_container"});
else if(item[0]==="line")line(into,item[1],item[2]);
else if(item[0]==="answer")answer(into,item[1],item[2],item[3]);
else message(into,item[1],cfg.me,item[2],cfg.viewer)});
if(cfg.working&&!cfg.pinned){const w=fr(log,"Working",{width:"fill_container",padding:[0,0,0,S(10)]});workingLine(w,cfg.working,"inline")}
if(cfg.working&&cfg.pinned){const w=fr(main,"Pinned",{width:"fill_container",justifyContent:"center"});workingLine(w,cfg.working,"pinned")}
if(cfg.viewer==="reader"){ref(main,"Read-only bar","read-only-bar-default",{},{width:"fill_container"});return}
// What to fix in the message, on the line above the composer, which turns red (composer.tsx, as in design/17-agents).
if(cfg.refusal)tx(main,"Note",cfg.refusal,12,"500","destructive");
const K="composer-with-mention-button";
const comp=ref(main,"Composer",K,{[K+"-placeholder"]:{content:"Message launch-plan…"}},{width:"fill_container",...(cfg.refusal?{stroke:C("destructive")}:{})});
if(cfg.draft)Replace(comp+"/"+A+K+"-placeholder",OF("Draft",{layout:"horizontal",gap:S(1),alignItems:"center"},cfg.draft.map(x=>typeof x==="string"?OT("Text",x,14,"400","foreground",{lineHeight:1.5}):OR("Mention","mention-agent-composer",{"mention-agent-composer-name":{content:"@"+PEOPLE[x[1]][0]}}))));
};
const scrim=p=>fr(p,"Scrim",{x:0,y:0,width:W,height:H,fill:C("foreground"),opacity:0.5});
const dialog=(p,id,d)=>ref(p,"Dialog",id,d,{x:(W-440)/2,y:300});
`;
